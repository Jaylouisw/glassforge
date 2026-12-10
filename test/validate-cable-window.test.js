'use strict';
// The plant gate must refuse a span whose cable publishes no attenuation at the window the plant is
// budgeted at - the third instance of "validates clean, saves, and only /budget refuses it" (gh#1012
// is the PON type pair, gh#1014 the optics pair, this is the cable's window; gh#1023).
//
// `budget.cableAttenuation` has always thrown `publishes no attenuation at N nm` and the gate never
// asked it, so a G.654.E span validated clean: `derived.errors` empty, a purchase order and a printed
// plan for a circuit with no ODN loss at all. G.654.E is a legitimate catalogue row - the right cable
// for a 1550 nm long-haul - so the plant is the contradiction, not the part.
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');

const registry = engine.createRegistry();
const loaded = parts.loadSpecs();

function ponPlant(cable) {
  return {
    nodes: [
      { id: 'o', type: 'olt', model: 'gpon-b-plus-16', lat: 51.5, lon: -0.1 },
      { id: 'o1', type: 'ont', model: 'genexis-fibertwist-g2110c', lat: 51.51, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: 'o', to: 'o1', cable: cable, lengthM: 15, strands: [1] }]
  };
}

function activePlant(cable) {
  return {
    nodes: [
      { id: 'h', type: 'headend', model: 'sfp-1g-lh-10km', lat: 51.5, lon: -0.1 },
      { id: 'o1', type: 'ont', model: 'sfp-1g-lh-10km', lat: 51.51, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: 'h', to: 'o1', cable: cable, lengthM: 15, strands: [1] }]
  };
}

test('a PON span on a 1550 nm-only cable is refused by the gate, not left to the budget', function () {
  const plant = ponPlant('g654e-pureadvance-125');
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.ok, false, 'a span that cannot be priced at 1490 nm is not a saveable plant');
  assert.strictEqual(result.errors.length, 1, 'one span, one sentence: ' + JSON.stringify(result.errors));
  const sentence = result.errors[0];
  assert.ok(sentence.indexOf('span "s1"') === 0, 'the sentence names the span first: ' + sentence);
  assert.ok(sentence.indexOf('g654e-pureadvance-125') !== -1, 'it names the cable: ' + sentence);
  assert.ok(sentence.indexOf('no attenuation at 1490 nm') !== -1,
    'it names the window the downstream pass is budgeted at: ' + sentence);
  assert.ok(sentence.indexOf('publishes 1550 nm') !== -1, 'it names what the cable does publish: ' + sentence);
  // The gate and the budget must be describing one fault, so the budget is driven here: the gate's
  // sentence carries the budget's own refusal, which is why `budget.attenuationProblem` exists.
  const row = engine.network.budgetRow(plant, 'o1', registry, {});
  assert.ok(row.error && row.error.indexOf('g654e-pureadvance-125') !== -1,
    'the budget refuses the same span, and that is what the gate now says: ' + JSON.stringify(row));
});

test('an active span on a 1550 nm-only cable is refused at the pair launch window', function () {
  const result = engine.network.validate(activePlant('g654e-txf-12'), registry);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.errors.length, 1, JSON.stringify(result.errors));
  const sentence = result.errors[0];
  assert.ok(sentence.indexOf('span "s1"') === 0, sentence);
  // Both ends of this pair are 1310 nm optics, so the link is budgeted at 1310 in both directions.
  assert.ok(sentence.indexOf('no attenuation at 1310 nm') !== -1, sentence);
  assert.ok(sentence.indexOf('publishes 1550 nm') !== -1, sentence);
});

test('a G.652.D span is still a clean plant, and its budget still prices', function () {
  const plant = ponPlant('g652d-loose-12');
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  const row = engine.network.budgetRow(plant, 'o1', registry, {});
  assert.strictEqual(row.error, undefined, 'the same plant budgets: ' + JSON.stringify(row).slice(0, 200));
});

test('a span not yet on the plant keeps its not-connected warning and is not refused', function () {
  // A half-drawn plant: a cable is on the map before its closure is wired to the root. It carries no
  // window yet, so it has no attenuation to fail - the existing "not connected" warning is the one
  // sentence it earns.
  const plant = ponPlant('g652d-loose-12');
  plant.nodes.push({ id: 'c1', type: 'closure', model: 'inline-mufa-24', lat: 51.52, lon: -0.1 });
  plant.nodes.push({ id: 'o2', type: 'ont', model: 'genexis-fibertwist-g2110c', lat: 51.53, lon: -0.1 });
  plant.spans.push({ id: 's2', from: 'c1', to: 'o2', cable: 'g654e-txf-12', lengthM: 15, strands: [1] });
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
  assert.ok(result.warnings.some(function (w) { return w.indexOf('is not connected') !== -1; }),
    'the dangling span is still reported: ' + JSON.stringify(result.warnings));
});

test('a PON needs the upstream window too, so a 1490 nm-only cable is refused', function () {
  // No catalogue row publishes 1490 alone; the rule is still about both passes, so it is pinned with a
  // hand-built registry - a real one, because a cable with one published window validates.
  const extra = {
    kind: 'cable', model: 'rf-overlay-only-12', vendor: 'test', label: 'RF overlay only, 1490 nm',
    fiberCount: 12, attenuationDbPerKm: { '1490': 0.22 },
    sourceUrl: 'https://example.invalid/rf-overlay-only'
  };
  const check = parts.validateSpec(extra);
  assert.strictEqual(check.ok, true, 'the fixture is a legal row: ' + JSON.stringify(check.errors));
  const hand = new parts.Registry(loaded.specs.concat([extra]));
  const result = engine.network.validate(ponPlant('rf-overlay-only-12'), hand);
  assert.strictEqual(result.ok, false, 'upstream is 1310 nm, and this cable publishes 1490 only');
  const sentence = result.errors[0];
  assert.ok(sentence.indexOf('no attenuation at 1310 nm') !== -1, sentence);
  assert.ok(sentence.indexOf('publishes 1490 nm') !== -1, sentence);
});

done();
