'use strict';
// A `count` on a budget list entry is dropped without a word, and a 1:4096 design verdicts ok at 1:64.
//
// The budget walks each list once along one ODN path, so "there are two of these" can only be written
// as two entries. `count` (or `qty`/`quantity`) on one entry was not read: it is not a near miss, so
// `assertKnownFields` had nothing to suggest against, and it is not a `SPLITTER_ENTRY_SETTINGS` key,
// so nothing refused it. `count` is the word `design.connectors` already uses for "how many" in the
// same document, so it is an everyday spelling - and it is exactly the failure mode the guard family
// gh#772 / #780 / #785 / #858 exists for. gh#943.
//
// The rule is the one an agreeing `ratio` on a splitter entry already keeps: a value that says what
// the entry already is (`count: 1` - one element of the path) is accepted, and anything else is
// refused by entry, key and value. Bookkeeping a copied plant span carries (`bundles`, `strands`) and
// a caller's own `reference` are still ignored: they are not a claim about how many elements there are.
//
// Measured on main at ead9e5a, GPON C+ at 1490 nm, 20 km of g652d-loose-96 (20 x 0.22 = 4.40 dB),
// 10 fusion splices (10 x 0.10 = 1.00 dB), plc-1x64-sca at 20.50 dB.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const link = engine.link;

/** The 20 km C+ path: one span, ten splices, and whatever splitters the case supplies. */
function cPlus(splitters) {
  return {
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-96', lengthM: 20000 }],
    splices: 10,
    splitters: splitters
  };
}

/** A short B+ path for the span / splice figures, which need no splitter. */
function bPlus(extra) {
  return Object.assign({
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 500 }]
  }, extra || {});
}

test('a count on a splitter entry is refused, and the loss and cascade it would have dropped', function () {
  // One 1:64: 4.40 fibre + 1.00 splices + 20.50 splitter = 25.90 dB, cascade 64.
  const one = budget.opticalBudget(cPlus([{ model: 'plc-1x64-sca' }]), registry);
  close(one.odnLossDb, 25.90, 0.001, 'one 1:64 splitter');
  assert.strictEqual(one.cascadeRatio, 64, 'cascade is the one splitter');

  // Two entries: the second 20.50 dB and the second x64 - 46.40 dB and 1:4096, a link that cannot close.
  const two = budget.opticalBudget(cPlus([
    { model: 'plc-1x64-sca' }, { model: 'plc-1x64-sca' }
  ]), registry);
  close(two.odnLossDb, 46.40, 0.001, 'two 1:64 splitters');
  assert.strictEqual(two.cascadeRatio, 4096, '1:64 x 1:64 is 1:4096');
  assert.strictEqual(two.verdict, 'fail', 'and the verdict says so');

  // The entry that claimed two answered the one-splitter design - 25.90 and 1:64 - with `count: 2`
  // in the request and nothing in the answer. That is the defect.
  const err = throws(function () {
    budget.opticalBudget(cPlus([{ model: 'plc-1x64-sca', count: 2 }]), registry);
  }, 'design.splitters[0]', 'a count on a splitter entry');
  assert.ok(err instanceof TypeError, 'a caller-caused refusal is a TypeError, got ' + err.name);
  assert.ok(String(err.message).indexOf('"count": 2') !== -1,
    'the refusal names the key and the value: ' + err.message);
  assert.ok(String(err.message).indexOf('one element') !== -1,
    'and says a list entry is one element of the path: ' + err.message);
});

test('count: 1 is accepted, the rule an agreeing ratio keeps', function () {
  const bare = budget.opticalBudget(cPlus([{ model: 'plc-1x64-sca' }]), registry);
  const stated = budget.opticalBudget(cPlus([{ model: 'plc-1x64-sca', count: 1 }]), registry);
  close(stated.odnLossDb, bare.odnLossDb, 0.0001, 'one entry counted once prices the same glass');
  assert.strictEqual(stated.cascadeRatio, bare.cascadeRatio, 'and the same cascade');
  assert.strictEqual(stated.verdict, bare.verdict, 'and the same verdict');
});

test('a count on a span is refused, and two entries are how two runs are written', function () {
  // 500 m of g652d-loose-12 at 1490 nm: 0.5 x 0.22 = 0.11 dB. Two runs: 0.22 dB.
  const one = budget.opticalBudget(bPlus(), registry);
  close(one.odnLossDb, 0.11, 0.001, 'one 500 m run');
  const two = budget.opticalBudget(bPlus({
    spans: [{ cable: 'g652d-loose-12', lengthM: 500 }, { cable: 'g652d-loose-12', lengthM: 500 }]
  }), registry);
  close(two.odnLossDb, 0.22, 0.001, 'two 500 m runs');

  const err = throws(function () {
    budget.opticalBudget(bPlus({
      spans: [{ cable: 'g652d-loose-12', lengthM: 500, count: 2 }]
    }), registry);
  }, 'design.spans[0]', 'a count on a span');
  assert.ok(String(err.message).indexOf('"count": 2') !== -1,
    'the refusal names the key and the value: ' + err.message);
});

test('a count on a splice entry is refused, and the joints it named', function () {
  // mechanical is 0.30 dB a joint: 0.11 fibre + 0.30 = 0.41 dB; two joints 0.11 + 0.60 = 0.71 dB.
  const one = budget.opticalBudget(bPlus({ splices: [{ model: 'mechanical' }] }), registry);
  close(one.odnLossDb, 0.41, 0.001, 'one mechanical joint');
  const two = budget.opticalBudget(bPlus({
    splices: [{ model: 'mechanical' }, { model: 'mechanical' }]
  }), registry);
  close(two.odnLossDb, 0.71, 0.001, 'two mechanical joints');

  const err = throws(function () {
    budget.opticalBudget(bPlus({ splices: [{ model: 'mechanical', count: 2 }] }), registry);
  }, 'design.splices[0]', 'a count on a splice entry');
  assert.ok(String(err.message).indexOf('"count": 2') !== -1,
    'the refusal names the key and the value: ' + err.message);
});

test('a count on a leased segment is refused, and the lease it under-priced', function () {
  // 2 km at 3 dB stated: one lease 3.11 dB with the 500 m span, two leases 6.11 dB.
  const one = budget.opticalBudget(bPlus({ thirdParty: [{ provider: 'Zayo', lengthM: 2000, lossDb: 3 }] }), registry);
  close(one.odnLossDb, 3.11, 0.001, 'one lease plus the 500 m span');
  const two = budget.opticalBudget(bPlus({
    thirdParty: [{ provider: 'Zayo', lengthM: 2000, lossDb: 3 }, { provider: 'Zayo', lengthM: 2000, lossDb: 3 }]
  }), registry);
  close(two.odnLossDb, 6.11, 0.001, 'two leases plus the span');

  const err = throws(function () {
    budget.opticalBudget(bPlus({
      thirdParty: [{ provider: 'Zayo', lengthM: 2000, lossDb: 3, count: 2 }]
    }), registry);
  }, 'design.thirdParty[0]', 'a count on a leased segment');
  assert.ok(String(err.message).indexOf('"count": 2') !== -1,
    'the refusal names the key and the value: ' + err.message);
});

test('qty and quantity are the same claim, and are refused the same way', function () {
  const qty = throws(function () {
    budget.opticalBudget(bPlus({ spans: [{ cable: 'g652d-loose-12', lengthM: 500, qty: 3 }] }), registry);
  }, '"qty": 3', 'a qty on a span');
  assert.ok(String(qty.message).indexOf('design.spans[0]') !== -1, 'and the entry: ' + qty.message);

  const quantity = throws(function () {
    budget.opticalBudget(cPlus([{ model: 'plc-1x64-sca', quantity: 2 }]), registry);
  }, '"quantity": 2', 'a quantity on a splitter entry');
  assert.ok(String(quantity.message).indexOf('design.splitters[0]') !== -1,
    'and the entry: ' + quantity.message);
});

test('the bookkeeping a copied span or a lease carries is still ignored', function () {
  // `bundles` and `strands` are real fields of a *plant* span (a 2 x 12 feeder runs one span), and
  // `reference`/`cost` are a lease's own; none of them says how many elements the path has, so a
  // `count: 1` beside them is still one element and prices the same glass.
  const bare = budget.opticalBudget(bPlus(), registry);
  const copied = budget.opticalBudget(bPlus({
    spans: [{ cable: 'g652d-loose-12', lengthM: 500, bundles: 2, strands: [1, 2], count: 1 }]
  }), registry);
  close(copied.odnLossDb, bare.odnLossDb, 0.0001, 'a copied span with a count of one prices the same glass');

  const leased = budget.opticalBudget(bPlus({
    thirdParty: [{ provider: 'Zayo', lengthM: 2000, lossDb: 3, count: 1, cost: 500, reference: 'PO-7' }]
  }), registry);
  close(leased.odnLossDb, 3.11, 0.001, 'a lease with its own bookkeeping still prices');
});

test('the link refuses a count on a leased segment too, and totals one on a count of one', function () {
  const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
  const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
  const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };
  function p(lat, lon) { return { lat: lat, lon: lon }; }
  function grid() {
    return { edges: [
      { id: 'north', coords: [p(51.5010, -0.1020), p(51.5010, -0.0960)] },
      { id: 'south', coords: [p(51.4995, -0.1020), p(51.4995, -0.0960)] },
      { id: 'a-north', coords: [p(51.5000, -0.1020), p(51.5010, -0.1020)] },
      { id: 'a-south', coords: [p(51.5000, -0.1020), p(51.4995, -0.1020)] },
      { id: 'b-north', coords: [p(51.5000, -0.0960), p(51.5010, -0.0960)] },
      { id: 'b-south', coords: [p(51.5000, -0.0960), p(51.4995, -0.0960)] }
    ] };
  }
  function run(thirdParty) {
    return link.design({ sites: { a: A, b: B }, network: grid(), optics: ER, thirdParty: thirdParty }, registry);
  }
  // One 2 km lease on both legs is one physical segment; two would be 4 km.
  const one = run([{ provider: 'ALT-NET', lengthM: 2000, lossDb: 3, leg: 'both' }]);
  assert.strictEqual(one.thirdParty.totalM, 2000, 'one segment, 2000 m');
  const counted = run([{ provider: 'ALT-NET', lengthM: 2000, lossDb: 3, leg: 'both', count: 1 }]);
  assert.strictEqual(counted.thirdParty.totalM, 2000, 'a count of one is the same one segment');

  const err = throws(function () {
    run([{ provider: 'ALT-NET', lengthM: 2000, lossDb: 3, leg: 'both', count: 2 }]);
  }, 'thirdParty[0]', 'a count on a link lease');
  assert.ok(err instanceof TypeError, 'the link refuses it as a caller-caused TypeError, got ' + err.name);
  assert.ok(String(err.message).indexOf('"count": 2') !== -1,
    'the refusal names the key and the value: ' + err.message);
});

done();
