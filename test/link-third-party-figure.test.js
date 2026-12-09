'use strict';
// A leased figure is rounded by `engine/link.js` before it is priced, and `round()` multiplies before
// it divides: `n * 100` overflows to Infinity for a finite `n` above ~1.8e306. A caller's finite
// length then reached `budget.pointToPoint` as Infinity, which refused it as
// "design.thirdParty[0].lengthM must be a non-negative number" - a field the link caller never wrote
// (the body carries `thirdParty[0]`) and a claim that is false (1e308 is a non-negative number).
// gh#899.
//
// The budget already has the policy this test holds the link to: a single finite lease is carried as
// the figure it is (`leasedLengthM: 1e308`), and only a *sum* that overflows is refused, by name and
// by the sum ("the leased length on this path is beyond what this budget can price"). The link is
// the only reader that manufactured the Infinity itself.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

// The block from test/link-design.test.js: the south leg is 526.52 m, the north 637.70 m.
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

function gridLink(thirdParty) {
  return link.design({ sites: { a: A, b: B }, network: grid(), optics: ER, thirdParty: thirdParty },
    registry);
}

test('a finite leased length is carried, not rounded into Infinity', function () {
  // 1e307 m is finite; x 100 overflows a double, which is what the old `round()` did. The stub-free
  // grid legs add 526.52 m and 637.70 m of route, which are immaterial at 1e307.
  const r = gridLink([{ provider: 'ALT-NET', lengthM: 1e307, lossDb: 1, leg: 'a' }]);
  assert.strictEqual(r.legs[0].lengthM, 1e307, 'got ' + r.legs[0].lengthM);
  assert.strictEqual(r.legs[0].leasedM, 1e307, 'got ' + r.legs[0].leasedM);
  assert.strictEqual(r.thirdParty.totalM, 1e307, 'got ' + r.thirdParty.totalM);
  // The leg's budget reads the same figure, and it is a length, so it is priced rather than refused.
  assert.strictEqual(r.legs[0].budget.leasedLengthM, 1e307, 'got ' + r.legs[0].budget.leasedLengthM);
  assert.strictEqual(r.legs[0].budget.pathLengthM, 1e307, 'got ' + r.legs[0].budget.pathLengthM);
});

test('a finite leased loss is carried, and charged, not rounded into Infinity', function () {
  // The same overflow at three decimals. 1e307 dB is a stated loss the budget cannot call `ok` on:
  // rx -1e307 dBm is far under a 10G-ER receiver's -15.8 dBm sensitivity.
  const r = gridLink([{ provider: 'ALT-NET', lengthM: 100, lossDb: 1e307 }]);
  assert.strictEqual(r.legs[0].budget.thirdPartyLossDb, 1e307, 'got ' + r.legs[0].budget.thirdPartyLossDb);
  assert.strictEqual(r.legs[0].budget.odnLossDb, 1e307, 'got ' + r.legs[0].budget.odnLossDb);
  assert.strictEqual(r.legs[0].verdict, 'fail', 'a 1e307 dB loss is not a working circuit');
  assert.strictEqual(r.verdict, 'fail');
});

test('two leases that sum past a double are refused by the sum, not by a field', function () {
  // 1e308 + 1e308 = Infinity on one leg, and the budget refuses *the sum* by name - the sentence a
  // direct /api/design/budget caller already gets. The link must not turn either finite lease into
  // a "not a non-negative number" first, and the sentence may not carry the budget's own `design.`
  // prefix on a body that has no `design` (gh#899).
  const error = throws(function () {
    gridLink([
      { provider: 'ALT-NET', lengthM: 1e308, lossDb: 1, leg: 'a' },
      { provider: 'METRO-FIBRE', lengthM: 1e308, lossDb: 1, leg: 'a' }
    ]);
  }, 'the leased length on this path is beyond what this budget can price', 'the summed lease');
  assert.ok(error.message.indexOf('not a non-negative number') === -1,
    'a finite figure is a number: ' + error.message);
  assert.ok(error.message.indexOf('design.') === -1,
    'the link caller wrote thirdParty, not design.thirdParty: ' + error.message);
});

test('an ordinary lease is still rounded to its field\'s resolution', function () {
  // 100.126 m to 2 dp is 100.13; 0.1236666 dB to 3 dp is 0.124. The guard above must not turn
  // ordinary rounding into "hand the value back".
  const r = gridLink([{ provider: 'ALT-NET', lengthM: 100.126, lossDb: 0.1236666 }]);
  assert.strictEqual(r.thirdParty.segments[0].lengthM, 100.13);
  assert.strictEqual(r.legs[0].budget.thirdPartyLossDb, 0.124);
});

test('a lease that really is not a figure is still refused by the caller\'s own field', function () {
  // The overflow fix must not soften the shape rule: text is not a length, and the refusal names
  // `thirdParty[0]` - the key the link body carries.
  const error = throws(function () {
    gridLink([{ provider: 'ALT-NET', lengthM: '100', lossDb: 1 }]);
  }, 'thirdParty[0].lengthM must be a non-negative number', 'a quoted length');
  assert.ok(error.message.indexOf('thirdParty[0]') === 0, 'the field is the caller\'s: ' + error.message);
});

done();
