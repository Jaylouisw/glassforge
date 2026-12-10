'use strict';
// A span whose *product* overflows a double is refused by the purchase order and was accepted in
// silence by the write gate.
//
// Each figure is fine on its own - 10 m is a normal route and 1e308 is a whole number a double holds -
// so only `lengthM x bundles` is unrepresentable, and that product is the figure `length.billOfMaterials`
// prices. It threw its own sentence ("overflows to Infinity") while `network.validate` answered
// `{ errors: [], warnings: [] }`, so `PUT /api/projects/:id` said the plant was healthy and the next
// `/bom` said it could not be bought (gh#1071). The rounding half of the same rule is gh#743, and its
// warning (`test/span-route-rounds-away-warning.test.js`) is the shape this one follows: saved, and
// named where the disagreement is made.
//
// `pulledRouteM` is the one place the product is taken - the BOM prices it and the validator warns on
// it - so the two surfaces cannot disagree about which spans are priceable.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function plantWithSpan(span) {
  return {
    name: 'route overflow',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT' },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House' }
    ],
    spans: [Object.assign({ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12' }, span)]
  };
}

function overflowWarnings(check) {
  return check.warnings.filter(function (w) { return /overflows to Infinity/.test(w); });
}

test('10 m over 1e308 cables is a warning naming the span, the two figures and the surface that refuses it', function () {
  const check = engine.network.validate(plantWithSpan({ lengthM: 10, bundles: 1e308 }), registry);
  assert.strictEqual(check.errors.length, 0,
    'the plant is saved, as it was: ' + JSON.stringify(check.errors));
  const found = overflowWarnings(check);
  assert.strictEqual(found.length, 1, 'one warning for one span: ' + JSON.stringify(check.warnings));
  assert.ok(found[0].indexOf('"s1"') !== -1, 'the warning names the span: ' + found[0]);
  assert.ok(found[0].indexOf('1e+308') !== -1, 'the warning names the bundle count: ' + found[0]);
  assert.ok(found[0].indexOf('10 m') !== -1, 'the warning names the route: ' + found[0]);
  assert.ok(/cannot be bought/.test(found[0]), 'the warning says the plant cannot be bought: ' + found[0]);
});

test('the BOM still refuses that span, so the warning is about a real refusal, not a hypothetical one', function () {
  let refused = null;
  try { engine.length.billOfMaterials(plantWithSpan({ lengthM: 10, bundles: 1e308 }), registry, {}); }
  catch (err) { refused = err; }
  assert.ok(refused, 'ten metres over 1e308 cables is refused by the purchase order');
  assert.ok(/overflows to Infinity/.test(refused.message), refused.message);
  assert.ok(refused.message.indexOf('s1') !== -1, refused.message);
});

test('a finite product draws no overflow warning, however large: 1e308 m over one cable prices', function () {
  const check = engine.network.validate(plantWithSpan({ lengthM: 1e308 }), registry);
  assert.strictEqual(check.errors.length, 0, JSON.stringify(check.errors));
  assert.strictEqual(overflowWarnings(check).length, 0, JSON.stringify(check.warnings));
  const bom = engine.length.billOfMaterials(plantWithSpan({ lengthM: 1e308 }), registry, {});
  assert.ok(Number.isFinite(bom.byCable[0].designM), 'the purchase is finite metres: ' + JSON.stringify(bom.byCable[0]));
});

test('one predicate takes the product: 10 x 1e308 is not finite, 1e308 x 1 is', function () {
  assert.strictEqual(engine.network.pulledRouteM({ lengthM: 10, bundles: 1e308 }), Infinity);
  assert.strictEqual(engine.network.pulledRouteM({ lengthM: 1e308 }), 1e308);
  assert.strictEqual(engine.network.pulledRouteM({ lengthM: 10, bundles: 2 }), 20);
  // An unreadable field is still null - that is the channel `measuredLengthProblem` and
  // `bundlesCountProblem` already name, and it must not be confused with an unrepresentable product.
  assert.strictEqual(engine.network.pulledRouteM({ lengthM: null }), null);
  assert.strictEqual(engine.network.pulledRouteM({ lengthM: 10, bundles: 0 }), null);
});

test('an unreadable field is the error it always was, and not also this warning', function () {
  const check = engine.network.validate(plantWithSpan({ lengthM: 10, bundles: 0 }), registry);
  assert.strictEqual(check.errors.length, 1, JSON.stringify(check.errors));
  assert.ok(/bundles count/.test(check.errors[0]), check.errors[0]);
  assert.strictEqual(overflowWarnings(check).length, 0, JSON.stringify(check.warnings));
});

done();
