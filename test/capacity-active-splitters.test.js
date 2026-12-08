'use strict';
// An active plant's capacity report said it held no splitters, whatever it held.
//
// `capacity()`'s active branch hardcoded `splitters: 0` - the PON count one line above it reads the
// node list, and the "no single root" branch above that reports `splitters.length` - so a plant with a
// head-end root and a splitter node answered a `capacity()` that said zero splitters while `validate`
// refused the same plant by name ("an active network (headend root) cannot contain a splitter"). Two
// readers of one plant, two answers, and the API's `derived.capacity` is the answer a caller who never
// runs the validator sees. A count is a fact about the plant handed in; the contradiction is the
// validator's to refuse, not the count's to hide.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const OPTIC = 'sfp-plus-10g-lr-10km';

function activePlant(withSplitter) {
  const nodes = [
    { id: 'h1', type: 'headend', model: OPTIC, name: 'HE', lat: 51.5, lon: -0.1 },
    { id: 'c1', type: 'ont', model: OPTIC, name: 'Site B', lat: 51.51, lon: -0.1 }
  ];
  const spans = [{ id: 's1', from: 'h1', to: 'c1', cable: 'g652d-loose-12', lengthM: 1200 }];
  if (withSplitter) {
    // The shape `validate` refuses: a splitter is a PON element. It is drawn here on purpose.
    nodes.push({ id: 'sp1', type: 'splitter', model: 'plc-1x8-sca', name: 'SPL 1:8' });
    spans.push({ id: 's2', from: 'c1', to: 'sp1', cable: 'g652d-loose-12', lengthM: 10 });
  }
  return { nodes: nodes, spans: spans };
}

test('a clean active plant still reports no splitters', function () {
  const cap = engine.network.capacity(activePlant(false), registry);
  assert.strictEqual(cap.technology, 'active');
  // 0 is the true count here: no node is a splitter.
  assert.strictEqual(cap.splitters, 0, 'a plant with no splitter node holds none');
});

test('an active plant holding a splitter reports the node, not a hardcoded 0', function () {
  const plant = activePlant(true);
  const cap = engine.network.capacity(plant, registry);
  const splitterNodes = plant.nodes.filter(function (n) { return n.type === 'splitter'; }).length;
  // 1 splitter node in the plant -> 1 in the report. The old branch answered 0.
  assert.strictEqual(splitterNodes, 1, 'fixture: one splitter node');
  assert.strictEqual(cap.splitters, splitterNodes,
    'capacity must report the splitters the plant holds, even when the topology that holds them is refused');
});

test('the gate and the count describe the same plant', function () {
  // The count is not a verdict: `validate` is where the contradiction is refused, by name, and the
  // capacity report must not answer "none" for a node the gate can see.
  const plant = activePlant(true);
  const check = engine.network.validate(plant, registry);
  assert.strictEqual(check.ok, false);
  assert.ok(check.errors.some(function (e) { return /cannot contain a splitter/.test(e); }),
    'expected the active-network splitter refusal, got ' + JSON.stringify(check.errors));
  assert.strictEqual(engine.network.capacity(plant, registry).splitters, 1,
    'the same plant the gate refuses as holding a splitter cannot be reported as holding none');
});

done();
