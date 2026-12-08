'use strict';
// The money objective reads `costs` through four keys - cablePerM, splice, closure, splitter - and a
// near miss of one is refused by name, like every other option block (`pon`, `active`, the design
// itself, the leased segment). Without the guard, `costs: { cablePerM, spliter: 40 }` was not a
// price: the term was dropped, and the design then refused with `costs.splitter is not priced` -
// a sentence about a field the caller had priced, one keystroke out, which hides the cause.
const { test, assert, close, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const HEAD_END = { lat: 51.499, lon: -0.1006, name: 'PoP' };

// 12 houses down one street, 0.0008 deg of latitude apart (~89 m), on the default PON search.
function street() {
  const points = [];
  for (let i = 0; i < 12; i++) {
    points.push({ label: 'House ' + (i + 1), lat: 51.5 + i * 0.0008, lon: -0.1 });
  }
  return points;
}

const COSTS = {
  splice: 8,
  closure: 120,
  splitter: 40,
  cablePerM: {
    'g652d-loose-12': 1.1, 'g652d-loose-24': 2.0, 'g652d-loose-48': 3.2, 'g652d-loose-96': 6.0,
    'g657a2-drop-1': 0.4, 'g657a2-drop-2': 0.6
  }
};

function costsWith(overrides) {
  return Object.assign({}, COSTS, overrides);
}

test('a dropped letter in a cost term is refused, naming the price it meant', function () {
  // `spliter` is `splitter` one keystroke out. The old answer, with every other term priced, was
  // `costs.splitter is not priced, and a design here builds it` - telling the caller to price a term
  // they *had* priced, and never saying the key was the mistake.
  const err = throws(function () {
    engine.design.synthesise(street(), { headEnd: HEAD_END, costs: costsWith({ spliter: 40 }) }, registry);
  }, 'did you mean "splitter"', 'a dropped letter in costs.spliter');
  assert.ok(err.message.indexOf('"spliter"') !== -1, 'the refusal quotes the key that arrived: ' + err.message);
  assert.ok(err.message.indexOf('the costs block') !== -1, 'the refusal names the block: ' + err.message);
  // The misdiagnosis it replaces: the caller is no longer told a term they priced is unpriced.
  assert.strictEqual(err.message.indexOf('is not priced'), -1, err.message);
});

test('a plural of a cost term is refused the same way', function () {
  // A transposed pair is one keystroke: `closurs` for `closure`. Here the typo used to be dropped, so
  // a closure price the caller stated vanished from a total that still answered `objective: "cost"`.
  const err = throws(function () {
    engine.design.synthesise(street(), { headEnd: HEAD_END, costs: costsWith({ closurs: 120 }) }, registry);
  }, 'did you mean "closure"', 'a transposed closure price');
  assert.ok(err.message.indexOf('"closurs"') !== -1, err.message);
});

test('a caller\'s own bookkeeping key inside costs still passes, and the price is unchanged', function () {
  // The guard is narrow on purpose: refusing every unknown key would make a price list unusable for
  // a caller carrying its own metadata, and that is the rule `assertKnownFields` states.
  const plain = engine.design.synthesise(street(), { headEnd: HEAD_END, costs: COSTS }, registry);
  const withMeta = engine.design.synthesise(street(),
    { headEnd: HEAD_END, costs: costsWith({ currency: 'GBP', note: 'Q1 quote' }) }, registry);
  assert.strictEqual(withMeta.ok, plain.ok, 'the same feasibility');
  assert.strictEqual(withMeta.best.label, plain.best.label, 'the same winner');
  close(withMeta.best.metrics.cost, plain.best.metrics.cost, 0.01, 'the same priced total');
});

test('the four keys the objective reads are still accepted and priced', function () {
  const out = engine.design.synthesise(street(), { headEnd: HEAD_END, costs: COSTS }, registry);
  const b = out.best.metrics.costBreakdown;
  assert.ok(b, 'a money objective reports its terms');
  assert.ok(b.splitters > 0 && b.closures > 0 && b.splices > 0, JSON.stringify(b));
});

done();
