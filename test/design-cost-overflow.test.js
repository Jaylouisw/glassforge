'use strict';
// A money objective that cannot print its total must refuse, not rank on null.
//
// `cost` is the number the ranking is made of, and `null` on this surface means "unpriced" - a
// candidate built without a cost model. A caller's *finite* price can still price the design past
// what a double holds: `1e308` per metre over a 800 m drum is Infinity, and `JSON.stringify` writes
// Infinity as `null`. Measured on main before this suite: a three-house estate priced at 1e308/m
// answered `200`, `objective: "cost"`, `best.metrics.cost: null`, a breakdown of nulls, and a
// rationale sentence reading `feasible but costs Infinity against Infinity`. The money ranking had
// compared two Infs and the plan quoted a total nobody can pay - the same "a figure the answer must
// print" rule `engine/budget.js` (`priceable`) and `engine/link.js` already keep.
//
// The second shape is the rounding, not the product: `1e304`/m over an 800 m drum is 8e306, a finite
// double, and `round()` multiplied it by 100 and lost it to Infinity - the defect `engine/budget.js`
// and `engine/length.js` already guard (gh#899's family). A finite figure is carried as the figure
// it is; only a figure that really overflowed is refused, by the term that did it.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const HEAD_END = { lat: 51.499, lon: -0.1006, name: 'PoP' };
const DEMAND = [
  { label: 'House 1', lat: 51.5, lon: -0.1000 },
  { label: 'House 2', lat: 51.5002, lon: -0.0999 },
  { label: 'House 3', lat: 51.5004, lon: -0.0998 }
];

// Every model the default ladder can build with, so the only thing this suite varies is the price.
function costs(price) {
  return { cablePerM: { 'g657a2-drop-1': price, 'g657a2-drop-2': price, 'g652d-loose-12': price },
    splice: 8, closure: 120, splitter: 40 };
}

test('a price that makes a term Infinity is refused by name, not ranked as null', function () {
  // 1e308/m x an 800 m drum is Infinity: a price the model validated as a finite non-negative
  // number still prices the purchase past what a double holds.
  const err = throws(function () {
    engine.design.synthesise(DEMAND, { headEnd: HEAD_END, costs: costs(1e308) }, registry);
  }, 'costs.cablePerM[', 'a design priced in Infinity');
  assert.ok(String(err.message).indexOf('Infinity') !== -1,
    'the refusal names the figure that overflowed: ' + err.message);
  assert.ok(/ranked on null/.test(String(err.message)),
    'the refusal says why an unprintable total is not a verdict: ' + err.message);
  assert.ok(err instanceof TypeError, 'a caller price is a 400, not an internal error');
});

test('a counted term priced into Infinity is refused by the field, once', function () {
  // Six houses build splices, so `costs.splice` is multiplied by a count and can overflow on its
  // own. Every candidate builds a different number of them (1:8 needs one splitter site, 1:16
  // another count), and the refusal names the price once rather than once per candidate.
  const estate = [];
  for (let i = 0; i < 6; i++) {
    estate.push({ label: 'H' + i, lat: 51.5 + i * 0.0008, lon: -0.1 });
  }
  const splicePrice = costs(1);
  splicePrice.splice = 1e308;
  const err = throws(function () {
    engine.design.synthesise(estate, { headEnd: HEAD_END, costs: splicePrice }, registry);
  }, 'costs.splice x ', 'a design whose splice price overflows');
  assert.strictEqual((String(err.message).match(/costs\.splice/g) || []).length, 1,
    'one price, named once - not once per candidate: ' + err.message);
});

test('a finite price the rounding would overflow is carried, not answered as null', function () {
  // 1e304/m over an 800 m drum is 8e306 - finite, and past the ~1.8e306 where `x 100` overflows.
  const out = engine.design.synthesise(DEMAND, { headEnd: HEAD_END, costs: costs(1e304) }, registry);
  assert.strictEqual(out.ok, true, 'the design still ranks: nothing it needs is missing');
  const cost = out.best.metrics.cost;
  assert.strictEqual(typeof cost, 'number', 'a money objective reports a number, not ' + JSON.stringify(cost));
  assert.ok(isFinite(cost), 'the total is a figure the answer can print, not Infinity');
  assert.ok(cost > 1e306, 'the total is the caller price times the drums, not a rounded-away 0: ' + cost);
  assert.strictEqual(out.best.metrics.costBreakdown.total, cost,
    'the breakdown total is the ranked number');
  assert.strictEqual(out.best.metrics.costBreakdown.cable, cost,
    'the cable term is the whole total here: this design prices no splice, closure or splitter');
});

test('no rationale sentence prints Infinity', function () {
  const out = engine.design.synthesise(DEMAND, { headEnd: HEAD_END, costs: costs(1e304) }, registry);
  const text = JSON.stringify(out.rationale);
  assert.strictEqual(text.indexOf('Infinity'), -1,
    'the comparison sentences are built from the ranked number: ' + text);
});

done();
