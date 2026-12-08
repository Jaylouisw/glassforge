'use strict';
// A span that pulls a route the purchase order rounds away is saved, and it used to be saved silently.
//
// `length.billOfMaterials` quotes a route at 2 decimal places, so 0.004 m is not a purchase of 0 m and
// is refused by name (gh#164, gh#444). `network.validate` said `errors: [], warnings: []` about the
// same span, so `PUT /api/projects/:id` answered 200 for a plant whose `/bom` and printed plan both
// answer 400 - the caller learned about it only when they asked for the cable (gh#743).
//
// The write gate accepting a positive length is deliberate, and `test/bom-unpriceable-span-400.test.js`
// pins it: a plant is often mid-draw. So this is a warning, on the same rule the 300 m drop class uses
// (`validate` warns, the chooser refuses), and the threshold is one function - `network.routeRoundsAwayM`
// - that the BOM refuses on and the validator warns on, so the two surfaces cannot drift apart.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function plantWithSpan(span) {
  return {
    name: 'rounds away',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT' },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House' }
    ],
    spans: [Object.assign({ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12' }, span)]
  };
}

function roundsAwayWarnings(check) {
  return check.warnings.filter(function (w) { return /rounds to 0\.00 m/.test(w); });
}

test('0.004 m of route is a warning that names the span, the figure and the surface that refuses it', function () {
  const check = engine.network.validate(plantWithSpan({ lengthM: 0.004 }), registry);
  assert.strictEqual(check.errors.length, 0, JSON.stringify(check.errors));
  const found = roundsAwayWarnings(check);
  assert.strictEqual(found.length, 1, 'one warning for one span: ' + JSON.stringify(check.warnings));
  assert.ok(found[0].indexOf('"s1"') !== -1, 'the warning names the span: ' + found[0]);
  assert.ok(found[0].indexOf('0.004 m') !== -1, 'the warning names the figure: ' + found[0]);
  assert.ok(found[0].indexOf('0.01 m') !== -1, 'the warning says what a priceable route measures: ' + found[0]);
});

test('0.005 m is priceable, because the purchase rounds it up to 0.01 m - no warning', function () {
  const check = engine.network.validate(plantWithSpan({ lengthM: 0.005 }), registry);
  assert.strictEqual(check.errors.length, 0, JSON.stringify(check.errors));
  assert.strictEqual(roundsAwayWarnings(check).length, 0, JSON.stringify(check.warnings));
  // 0.005 x 1.03 = 0.005, which the BOM rounds to 1 cm of design length: a purchase, not a refusal.
  const bom = engine.length.billOfMaterials(plantWithSpan({ lengthM: 0.005 }), registry, {});
  assert.strictEqual(bom.byCable[0].designM, 0.01);
});

test('the route is the pulled route: 2 cables over 0.002 m is 0.004 m and warns', function () {
  const check = engine.network.validate(plantWithSpan({ lengthM: 0.002, bundles: 2 }), registry);
  assert.strictEqual(check.errors.length, 0, JSON.stringify(check.errors));
  const found = roundsAwayWarnings(check);
  assert.strictEqual(found.length, 1, JSON.stringify(check.warnings));
  assert.ok(found[0].indexOf('2 cables over 0.002 m') !== -1, found[0]);
  assert.ok(found[0].indexOf('0.004 m') !== -1, found[0]);
});

test('2 cables over 0.004 m pull 0.008 m, which the BOM prices - no warning', function () {
  const check = engine.network.validate(plantWithSpan({ lengthM: 0.004, bundles: 2 }), registry);
  assert.strictEqual(check.errors.length, 0, JSON.stringify(check.errors));
  assert.strictEqual(roundsAwayWarnings(check).length, 0, JSON.stringify(check.warnings));
  const bom = engine.length.billOfMaterials(plantWithSpan({ lengthM: 0.004, bundles: 2 }), registry, {});
  // 0.008 m x 1.03 = 0.008 rounded to 0.01 of design length, one 2000 m drum of g652d-loose-12.
  assert.strictEqual(bom.byCable[0].designM, 0.01);
});

test('the BOM still refuses the span the validator warns about, by the same figure and with the span marked', function () {
  let refused = null;
  try { engine.length.billOfMaterials(plantWithSpan({ lengthM: 0.004 }), registry, {}); } catch (err) { refused = err; }
  assert.ok(refused, 'a four-millimetre span is refused by the purchase order');
  assert.ok(/rounds to 0\.00 m/.test(refused.message), refused.message);
  assert.strictEqual(refused.spanId, 's1');
});

test('one predicate decides the boundary: 0.0049 rounds away, 0.005 does not', function () {
  assert.strictEqual(engine.network.routeRoundsAwayM(0.0049), true);
  assert.strictEqual(engine.network.routeRoundsAwayM(0.005), false);
  assert.strictEqual(engine.network.routeRoundsAwayM(0), true, 'a zero route is the BOM\'s 0.00 m too');
  assert.strictEqual(engine.network.routeRoundsAwayM(NaN), false, 'not a route, so not a route that rounds away');
});

test('a span with no length is the error it always was, and not also this warning', function () {
  const check = engine.network.validate(plantWithSpan({ lengthM: null }), registry);
  assert.strictEqual(check.errors.length, 1, JSON.stringify(check.errors));
  assert.ok(check.errors[0].indexOf('has no measured length') !== -1, check.errors[0]);
  assert.strictEqual(roundsAwayWarnings(check).length, 0, JSON.stringify(check.warnings));
});

done();
