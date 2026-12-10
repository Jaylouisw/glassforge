'use strict';
// A span whose route overflows a double is a plant no purchase surface can price.
//
// `length.billOfMaterials` refuses it by name and `/api/projects/:id/bom` turns that into a 400, so
// the order is never wrong - but the write gate answered `errors: [] warnings: []` for a plant whose
// two figures are each unremarkable, so the project page called it healthy. That is the shape gh#743
// fixed for the sibling fault (a route that rounds to 0.00 m, gh#743): the validator reports the span
// the BOM refuses, in words that say the plant is saved and cannot be bought. This suite is the
// product half of that rule.
//
// The case that matters is 10 m over 1e+308 cables, not 1e+308 m: a huge *length* already draws the
// "over 20 km - is the length in metres?" and "drop ... is 1e+308 m - check the run" sentences, so a
// warning about it is only a second voice. Ten metres is a span no other sentence speaks about, and
// on main this plant was silent while every purchase surface refused it.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// OLT -> ONT, one span; `span` is what the case is about.
//   route = lengthM x bundles: 10 m over 1e+308 cables is Infinity, and 1e+308 m over one is not.
function plantWith(span) {
  return {
    name: 'overflow',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 1, lon: 1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa', lat: 1.001, lon: 1 }
    ],
    spans: [Object.assign({ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12' }, span)]
  };
}

const SILENT = { lengthM: 10, bundles: 1e308 };

function overflowWarnings(plant) {
  return engine.network.validate(plant, registry).warnings.filter(function (w) {
    return w.indexOf('beyond what the bill of materials can price') !== -1;
  });
}

test('the silent plant: 10 m over 1e+308 cables is reported where it is saved', function () {
  // On main this exact plant answered `errors: [] warnings: []` - neither figure is odd on its own,
  // and the product is the only place the overflow exists.
  const plant = plantWith(SILENT);
  const all = engine.network.validate(plant, registry);
  assert.deepStrictEqual(all.errors, [], 'no error: ' + JSON.stringify(all.errors));
  const warnings = overflowWarnings(plant);
  assert.strictEqual(warnings.length, 1, 'one sentence for the one span: ' + JSON.stringify(all.warnings));
  const sentence = warnings[0];
  assert.ok(sentence.indexOf('span "s1"') !== -1, 'the span is named: ' + sentence);
  assert.ok(sentence.indexOf('1e+308 cable(s)') !== -1, 'the bundle count is quoted: ' + sentence);
  assert.ok(sentence.indexOf('10 m') !== -1, 'the measured length is quoted: ' + sentence);
  assert.ok(sentence.indexOf('cannot be bought') !== -1,
    'the consequence is stated, as the 0.00 m sentence states its own: ' + sentence);
  // The fault can be either field - here it is the bundle count - so the sentence does not send the
  // planner at the length alone. (`measuredLengthProblem` names a bad length; this names the pair.)
  assert.ok(sentence.indexOf('bundles count') !== -1, 'the remedy names both fields: ' + sentence);
});

test('the overflow is a warning, not an error - a saved plant stays openable', function () {
  // Same call as the rounded-away route gh#743 reports: the write gate accepts a positive length on
  // purpose, so the disagreement is reported where it is made rather than turned into a refusal no
  // issue asked for.
  const result = engine.network.validate(plantWith(SILENT), registry);
  assert.deepStrictEqual(result.errors, [], 'no error: ' + JSON.stringify(result.errors));
});

test('the bill of materials still refuses the same span, with the same figures', function () {
  // The purchase order was never the broken half - this pins that the new warning did not replace it.
  let threw = null;
  try { engine.length.billOfMaterials(plantWith(SILENT), registry, {}); }
  catch (err) { threw = err; }
  assert.ok(threw, 'the BOM refuses a route it cannot carry');
  assert.ok(String(threw.message).indexOf('overflows to Infinity') !== -1, 'the BOM sentence: ' + threw.message);
  assert.ok(String(threw.message).indexOf('span "s1"') !== -1, 'the BOM names the span');
  // 10 m over 1e+308 cables, quoted as the span holds them: the route itself has no number to print.
  assert.ok(String(threw.message).indexOf('1e+308 cable(s)') !== -1, 'the BOM quotes the bundle count');
});

test('one predicate decides the overflow: a non-finite route is not a priceable one', function () {
  // The BOM and the validator share it, so the boundary is asserted directly rather than only
  // through a whole plant: finite routes of any size pass, the non-finite ones do not, and anything
  // that is not a number is the other fault's business (`pulledRouteM` returns null for it).
  assert.strictEqual(engine.network.routeOverflowsM(Infinity), true, '1e+308 m x 1e+308 cables');
  assert.strictEqual(engine.network.routeOverflowsM(-Infinity), true, 'a negative overflow is no route either');
  assert.strictEqual(engine.network.routeOverflowsM(Number.MAX_VALUE), false, 'the largest finite double is priceable');
  assert.strictEqual(engine.network.routeOverflowsM(0), false, 'a zero route is the rounds-away fault, not this one');
  assert.strictEqual(engine.network.routeOverflowsM(NaN), false, 'not a route');
  assert.strictEqual(engine.network.routeOverflowsM(null), false, 'the unreadable-field channel stays null');
});

test('an ordinary span is not reported', function () {
  // 1 km of 12-fibre: route 1000, design 1030, one drum. Nothing about this plant overflows.
  assert.deepStrictEqual(overflowWarnings(plantWith({ lengthM: 1000 })), []);
  // Two cables over 1 km is 2,000 m - large, finite, priced.
  assert.deepStrictEqual(overflowWarnings(plantWith({ lengthM: 1000, bundles: 2 })), []);
  // 1e+308 m over one cable is still a finite product, so the overflow sentence is not it either.
  assert.deepStrictEqual(overflowWarnings(plantWith({ lengthM: 1e308 })), []);
});

test('a length that is not a number is the length error, not an overflow sentence', function () {
  // One fault, one sentence: `measuredLengthProblem` already names `"300"`, and a second sentence
  // about a product the span never had sends the planner after the wrong field.
  const result = engine.network.validate(plantWith({ lengthM: '300', bundles: 100000 }), registry);
  assert.ok(result.errors.some(function (e) { return e.indexOf('not a number of metres') !== -1; }),
    'the length error is raised: ' + JSON.stringify(result.errors));
  assert.deepStrictEqual(overflowWarnings(plantWith({ lengthM: '300', bundles: 100000 })), []);
});

done();
