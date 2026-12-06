'use strict';
// A customer end terminates the fibre.
//
// The plant is a tree whose leaves are customers, but nothing refused a span that *leaves* an ONT.
// A chained plant - `h2` below `h1`, `h9` below `h8` - validated clean and was wrong three ways at
// once (gh#308): nine customers on a 1:8 spent **one** port, because `capacity().splitterPorts` is
// right to stop counting at an ONT; nine budgets answered `ok`, each charging the drops in front of it
// for light that never leaves the first house; and the BOM bought cable to customers the fibre does not
// reach. Ninth-on-a-1:8 is the contradiction GLOSSARY already calls "a fibre with nowhere to go", so
// the chain is refused by name rather than left to be spotted on the plan.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function pon() {
  return {
    name: 'Chain',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'splitter', model: 'plc-1x8-sca', lat: 51.501, lon: -0.1 },
      { id: 'h1', type: 'ont', model: 'gpon-ont-4ge', lat: 51.502, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 900 },
      { id: 's2', from: 'n2', to: 'h1', cable: 'g657a2-drop-1', lengthM: 40 }
    ]
  };
}

test('a span that leaves an ONT is refused, naming the ONT, the span and the far node', function () {
  const plant = pon();
  plant.nodes.push({ id: 'h2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.503, lon: -0.1 });
  plant.spans.push({ id: 's3', from: 'h1', to: 'h2', cable: 'g657a2-drop-1', lengthM: 40 });
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.ok, false, 'a plant that continues past a customer is not a tree of customers');
  assert.strictEqual(result.errors.length, 1);
  assert.ok(result.errors[0].indexOf('ont "h1" is not a leaf: span "s3" leaves it for "h2"') === 0, result.errors[0]);
  assert.ok(result.errors[0].indexOf('is the customer end of the fibre') !== -1, 'the rule is named');
  assert.ok(result.errors[0].indexOf('above "h1"') !== -1, 'the remedy names the ONT');
});

test('two customers under one splitter are leaves and validate clean', function () {
  // The success side of the same rule: sharing a closure or a splitter is normal, and the two spans
  // below the site meet at the *splitter*, not on a customer.
  const plant = pon();
  plant.nodes.push({ id: 'h2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.503, lon: -0.1 });
  plant.spans.push({ id: 's3', from: 'n2', to: 'h2', cable: 'g657a2-drop-1', lengthM: 40 });
  const result = engine.network.validate(plant, registry);
  assert.deepStrictEqual(result.errors, []);
  assert.deepStrictEqual(result.warnings, []);
});

test('a chain of nine customers is refused, because the ninth on a 1:8 is a fibre with nowhere to go', function () {
  // The measured defect on main at 8b656c1: `onts 9, portsUsed 1, overbooked false`, nine `ok` budgets.
  // Every hop past the first is the same refusal, and the first is the one the message names.
  const plant = pon();
  let previous = 'h1';
  for (let i = 2; i <= 9; i++) {
    plant.nodes.push({ id: 'h' + i, type: 'ont', model: 'gpon-ont-4ge', lat: 51.5, lon: -0.1 });
    plant.spans.push({ id: 's' + (i + 1), from: previous, to: 'h' + i, cable: 'g657a2-drop-1', lengthM: 40 });
    previous = 'h' + i;
  }
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors[0].indexOf('ont "h1" is not a leaf') === 0, result.errors[0]);
  assert.ok(result.errors[0].indexOf('"h2"') !== -1, 'the far end is named');
});

test('the rule holds on an active plant, where the customer end is a transceiver model', function () {
  // The node type is `ont` in both technologies; the model is what makes it a transceiver. A second
  // transceiver drawn below the first is the same fibre passing through a customer.
  const plant = {
    name: 'Active chain',
    nodes: [
      { id: 'n1', type: 'headend', model: 'sfp-plus-10g-lr-10km' },
      { id: 'n2', type: 'ont', model: 'sfp-plus-10g-lr-10km' },
      { id: 'n3', type: 'ont', model: 'sfp-plus-10g-lr-10km' }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 500 },
      { id: 's2', from: 'n2', to: 'n3', cable: 'g652d-loose-12', lengthM: 20 }
    ]
  };
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.errors.length, 1);
  assert.ok(result.errors[0].indexOf('ont "n2" is not a leaf: span "s2" leaves it for "n3"') === 0, result.errors[0]);
  assert.ok(result.errors[0].indexOf('is the customer end of the fibre') !== -1, 'the rule is named');
  assert.ok(result.errors[0].indexOf('above "n2"') !== -1, 'the remedy names the ONT');
});

test('an unconnected ONT is still only the not-connected warning, not this refusal', function () {
  // A design in progress keeps its warning: the node has no span at all, so nothing leaves it.
  const plant = pon();
  plant.nodes.push({ id: 'h9', type: 'ont', model: 'gpon-ont-4ge' });
  const result = engine.network.validate(plant, registry);
  assert.deepStrictEqual(result.errors, []);
  assert.ok(result.warnings.some(function (w) { return w.indexOf('node "h9" is not connected') === 0; }), JSON.stringify(result.warnings));
});

test('the span can be drawn in either direction - the refusal follows the root, not from/to', function () {
  // from/to is a drawing order, not an orientation: what makes h2 the far end is that the root reaches
  // it through h1. Reading the span direction instead would miss half the ways to draw the chain.
  const plant = pon();
  plant.nodes.push({ id: 'h2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.503, lon: -0.1 });
  plant.spans.push({ id: 's3', from: 'h2', to: 'h1', cable: 'g657a2-drop-1', lengthM: 40 });
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.errors.length, 1);
  assert.ok(result.errors[0].indexOf('ont "h1" is not a leaf: span "s3" leaves it for "h2"') === 0, result.errors[0]);
});

test('one ONT with two spans beyond it names both, in one sentence', function () {
  // A tap drawn from a customer: both branches leave the same ONT, so both are named and the sentence
  // stays one refusal for one fault rather than two rows saying the same thing.
  const plant = pon();
  plant.nodes.push({ id: 'h2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.503, lon: -0.1 });
  plant.nodes.push({ id: 'h3', type: 'ont', model: 'gpon-ont-4ge', lat: 51.504, lon: -0.1 });
  plant.spans.push({ id: 's3', from: 'h1', to: 'h2', cable: 'g657a2-drop-1', lengthM: 40 });
  plant.spans.push({ id: 's4', from: 'h1', to: 'h3', cable: 'g657a2-drop-1', lengthM: 40 });
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.errors.length, 1);
  assert.ok(result.errors[0].indexOf('spans "s3" and "s4" leave it for "h2" and "h3"') !== -1, result.errors[0]);
  assert.ok(result.errors[0].indexOf('attach "h2" and "h3" to the closure or splitter above "h1"') !== -1, result.errors[0]);
});

done();
