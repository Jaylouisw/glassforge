'use strict';
// An active plant is one optic pair at each customer, and the pair has to work (gh#1014).
//
// The budget has always refused a pair whose ends run at different rates or hear on different
// windows - per ONT, in a `200`, one `error` row per customer. The write gate did not ask the same
// question, so a hand-drawn `headend` plant with a 1310 nm head-end optic against a 1550 nm customer
// optic answered `errors: []`, saved with a 200, and priced a cable BOM and a printed plan for a
// circuit that cannot light. This is gh#1012's defect (`validates clean, saves, only /budget
// refuses`) one field over: #1012 is the PON *type* pair, this is the *optics* pair.
//
// The rule reuses the budget's sentences rather than restating them (`engine/optic-pair.ts` composes
// the rate test with `engine/optic-window.ts`'s window test), so the gate cannot accept a plant the
// budget then refuses - the drift gh#335 was filed for. The fifth test pins that: the budget's own
// row sentence has to appear inside the gate's error.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// The shortest plant that is otherwise valid: one root, one customer, one measured span. Each test
// changes only the two models, so the one error it reads is the rule being tested.
function plant(rootType, rootModel, customerModel) {
  return {
    name: 'Optic pair',
    nodes: [
      { id: 'n1', type: rootType, model: rootModel, lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: customerModel, lat: 51.501, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 }
    ]
  };
}

test('two duplex optics on different windows are refused at the write gate, naming both ends', function () {
  // sfp-1g-lh-10km launches and hears at 1310 nm; sfp-1g-zx-80km at 1550 nm. Each is a valid 1G
  // optic on its own, and no receiver sits on the other end's window.
  const result = engine.network.validate(plant('headend', 'sfp-1g-lh-10km', 'sfp-1g-zx-80km'), registry);
  assert.strictEqual(result.ok, false, 'a pair that cannot hear each other is not a valid plant');
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  const message = result.errors[0];
  assert.ok(message.indexOf('ont "n2"') !== -1, 'the offending customer node is named: ' + message);
  assert.ok(message.indexOf('"sfp-1g-zx-80km"') !== -1, 'the customer optic is named: ' + message);
  assert.ok(message.indexOf('the optics are on different wavelengths (1310 and 1550 nm)') !== -1,
    'the budget sentence verbatim, not a paraphrase: ' + message);
});

test('a rate mismatch is refused too - a 1G optic cannot read a 10G one', function () {
  const result = engine.network.validate(plant('headend', 'sfp-1g-lh-10km', 'sfp-plus-10g-lr-10km'), registry);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  assert.ok(result.errors[0].indexOf('the optics run at different rates (1000 and 10000 Mb/s)') !== -1,
    result.errors[0]);
});

test('a pair that matches on rate and window still validates', function () {
  // Both 1310 nm at 1000 Mb/s: different reach, same pair. A rule that compared the models, or the
  // reach figures, would refuse this one and fail here.
  const result = engine.network.validate(plant('headend', 'sfp-1g-lh-10km', 'sfp-1g-ex-40km'), registry);
  assert.deepStrictEqual(result.errors, [], result.errors.join(' | '));
  assert.strictEqual(result.ok, true);
});

test('each customer is its own pair: two faults are two errors, each naming its node', function () {
  // The pairing is per customer, not per plant: n2 is wrong on the window and n3 on the rate, so one
  // sentence followed by "and 1 more node" would hide the second fault behind the first.
  const p = plant('headend', 'sfp-1g-lh-10km', 'sfp-1g-zx-80km');
  p.nodes.push({ id: 'n3', type: 'ont', model: 'sfp-plus-10g-lr-10km', lat: 51.502, lon: -0.1 });
  p.spans.push({ id: 's2', from: 'n1', to: 'n3', cable: 'g652d-loose-12', lengthM: 100 });
  const result = engine.network.validate(p, registry);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.errors.length, 2, result.errors.join(' | '));
  assert.ok(result.errors[0].indexOf('ont "n2"') !== -1, result.errors[0]);
  assert.ok(result.errors[1].indexOf('ont "n3"') !== -1, result.errors[1]);
  assert.ok(result.errors[1].indexOf('different rates (1000 and 10000 Mb/s)') !== -1, result.errors[1]);
});

test('the gate says what the budget says: the budget row sentence is inside the gate error', function () {
  // The defect is not "one sentence is missing" but "two surfaces disagree". This pins the agreeing
  // part: the budget row is the gate error explanation, not a different verdict.
  const pairs = [
    ['sfp-1g-lh-10km', 'sfp-1g-zx-80km'],
    ['sfp-1g-lh-10km', 'sfp-plus-10g-lr-10km']
  ];
  pairs.forEach(function (pair) {
    const p = plant('headend', pair[0], pair[1]);
    const gate = engine.network.validate(p, registry);
    assert.strictEqual(gate.ok, false, pair.join(' / '));
    const row = engine.network.budgetRow(p, 'n2', registry, {});
    assert.ok(row.error, 'the budget refuses the same pair: ' + pair.join(' / '));
    assert.ok(gate.errors.some(function (e) { return e.indexOf(row.error) !== -1; }),
      'the gate error carries the budget sentence "' + row.error + '": ' + gate.errors.join(' | '));
  });
});

test('a single-fibre pair is judged cross-handed, and two identical rows are refused by name', function () {
  // The BiDi shape gh#1006 shipped: 1000BASE-BX10-U launches at 1310 nm and hears at 1490 nm, and
  // its partner is the mirror image. Two -U rows are two optics that both talk and neither listens,
  // and the sentence names both ends windows because "different wavelengths" would be false for two
  // identical rows. The rows are built here rather than read from parts/, so this rule is pinned
  // whether or not the catalogue ships a BiDi model.
  const base = engine.parts.loadSpecs().specs.filter(function (s) {
    return s.kind === 'transceiver' && s.model === 'sfp-plus-10g-lr-10km';
  })[0];
  function bidi(model, tx, rx) {
    const row = Object.assign({}, base, { model: model, label: model, txWavelengthNm: tx, rxWavelengthNm: rx });
    delete row._search;
    delete row.wavelengthNm;
    return row;
  }
  const u = bidi('bx10-u-test', 1310, 1490);
  const d = bidi('bx10-d-test', 1490, 1310);
  const bidiRegistry = new engine.parts.Registry(engine.parts.loadSpecs().specs.concat([u, d]));
  assert.deepStrictEqual(bidiRegistry.validate().problems, [], 'the fixture rows validate');

  const working = engine.network.validate(plant('headend', 'bx10-u-test', 'bx10-d-test'), bidiRegistry);
  assert.deepStrictEqual(working.errors, [], working.errors.join(' | '));

  const crossed = engine.network.validate(plant('headend', 'bx10-u-test', 'bx10-u-test'), bidiRegistry);
  assert.strictEqual(crossed.ok, false, 'two identical -U rows cannot hear each other');
  const message = crossed.errors[0];
  assert.ok(message.indexOf('transmits at 1310 nm and hears at 1490 nm') !== -1,
    'both ends windows are named: ' + message);
});

test('a PON plant is untouched: the pairing rule belongs to the active root', function () {
  // An OLT and an ONT are not an optic pair - their windows belong to the PON type, checked by the PON
  // rules - so a working gpon plant must still validate clean here.
  const result = engine.network.validate(plant('olt', 'gpon-b-plus-8', 'gpon-ont-4ge'), registry);
  assert.deepStrictEqual(result.errors, [], result.errors.join(' | '));
  assert.strictEqual(result.ok, true);
});

done();
