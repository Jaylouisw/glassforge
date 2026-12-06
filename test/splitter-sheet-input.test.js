'use strict';
// Which cable at a splitter is the input, on a cascade.
//
// `spliceTable` states the rule in one sentence: the input is the cable **nearer the head end by hop
// count**, and a splitter tail wins the tie only when the plant is not traceable from a root. The
// sort did the tail test first and the hop count only broke a tail-vs-tail tie, so on a cascade the
// upstream splitter called its 1 m tail - the cable leading *away* to the next site - the input, and
// the feeder from the OLT an output port. A crew reading that terminates the PON feeder on output 1
// of the chip and takes the downstream chip from the input. On a single splitter the bug is
// invisible because the tail *is* the cable from the closure, so only a cascade can see it.
//
// The numbers here are hop counts, not lengths: on the cascade the tail is 1 m and the feeder 900 m,
// so a length-based answer would be wrong in both directions and the sort must read topology.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/**
 * OLT -> feeder -> sp1 (1:4) -> 1 m tail -> sp2 (1:4) -> four drops, with two drops at sp1 too.
 * A legal plant: `validate` clean and `splitterCascade` = 4 x 4 = 16.
 */
function cascade() {
  const nodes = [
    { id: 'o1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
    { id: 'sp1', type: 'splitter', model: 'plc-1x4-sca', name: 'SPL A' },
    { id: 'sp2', type: 'splitter', model: 'plc-1x4-sca', name: 'SPL B' },
    { id: 'n1', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 1' },
    { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 2' },
    { id: 'n3', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 3' },
    { id: 'n4', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 4' },
    { id: 'n5', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 5' },
    { id: 'n6', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 6' }
  ];
  const spans = [
    { id: 'f1', from: 'o1', to: 'sp1', cable: 'g652d-loose-12', lengthM: 900, strands: [1], purpose: 'feeder' },
    { id: 't1', from: 'sp1', to: 'sp2', cable: 'g657a2-drop-1', lengthM: 1, strands: [1], purpose: 'splitter-tail' },
    { id: 'd1', from: 'sp1', to: 'n1', cable: 'g657a2-drop-1', lengthM: 40, strands: [1] },
    { id: 'd2', from: 'sp1', to: 'n2', cable: 'g657a2-drop-1', lengthM: 45, strands: [1] },
    { id: 'e1', from: 'sp2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 30, strands: [1] },
    { id: 'e2', from: 'sp2', to: 'n4', cable: 'g657a2-drop-1', lengthM: 32, strands: [1] },
    { id: 'e3', from: 'sp2', to: 'n5', cable: 'g657a2-drop-1', lengthM: 34, strands: [1] },
    { id: 'e4', from: 'sp2', to: 'n6', cable: 'g657a2-drop-1', lengthM: 36, strands: [1] }
  ];
  return { nodes: nodes, spans: spans };
}

test('a cascade upstream splitter takes the feeder as its input and the tail to the next site as port 1', function () {
  const plant = cascade();
  const v = engine.network.validate(plant, registry);
  assert.deepStrictEqual(v.errors, [], 'the cascade is a legal plant: ' + v.errors.join(' | '));
  assert.strictEqual(engine.network.capacity(plant, registry).splitterCascade, 16, '4 x 4 = 16');

  const points = engine.network.spliceTable(plant, registry).points;
  const sp1 = points.find(function (p) { return p.node === 'sp1'; });
  const rows = sp1.rows;

  const inputs = rows.filter(function (r) { return r.via === 'splitter-input'; });
  assert.strictEqual(inputs.length, 1, 'one termination on the split: got ' + inputs.length);
  assert.strictEqual(inputs[0].span, 'f1', 'the feeder from the OLT is the input, not the 1 m tail');
  assert.strictEqual(inputs[0].port, null, 'the input carries no port number');

  const tail = rows.find(function (r) { return r.span === 't1'; });
  assert.strictEqual(tail.via, 'splitter-port', 'the tail leads away to the next site: it is an output');
  assert.strictEqual(tail.port, 1, 'the tail takes port 1, the first output');

  const drops = rows.filter(function (r) { return r.span === 'd1' || r.span === 'd2'; });
  assert.deepStrictEqual(drops.map(function (r) { return r.port; }), [2, 3], 'the drops follow the tail');
  assert.deepStrictEqual(sp1.spans, ['f1', 't1', 'd1', 'd2'], 'the input leads the sheet');
});

test('the downstream splitter of a cascade is unchanged: its 1 m tail is the input', function () {
  // sp2's far-from-head-end cable is the tail (depth 2), and its drops' ONTs are depth 3, so hop
  // count and the tail tie-break agree here. This case passed before the fix and must keep passing.
  const plant = cascade();
  const sp2 = engine.network.spliceTable(plant, registry).points.find(function (p) { return p.node === 'sp2'; });
  const input = sp2.rows.find(function (r) { return r.via === 'splitter-input'; });
  assert.strictEqual(input.span, 't1');
  const ports = sp2.rows.filter(function (r) { return r.span !== 't1'; }).map(function (r) { return r.port; });
  assert.deepStrictEqual(ports, [1, 2, 3, 4], 'the four drops number 1..4');
});

test('a single splitter fed by a 1 m tail keeps the tail as its input', function () {
  const plant = {
    nodes: [
      { id: 'o1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 't1', type: 'closure', model: 'nap-8', name: 'NAP 1' },
      { id: 'sp1', type: 'splitter', model: 'plc-1x8-sca', name: 'SPL 1:8' },
      { id: 'n1', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 1' },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 2' }
    ],
    spans: [
      { id: 'f1', from: 'o1', to: 't1', cable: 'g652d-loose-12', lengthM: 600, strands: [1], purpose: 'feeder' },
      { id: 't1s', from: 't1', to: 'sp1', cable: 'g657a2-drop-1', lengthM: 1, strands: [1], purpose: 'splitter-tail' },
      { id: 'd1', from: 'sp1', to: 'n1', cable: 'g657a2-drop-1', lengthM: 30, strands: [1] },
      { id: 'd2', from: 'sp1', to: 'n2', cable: 'g657a2-drop-1', lengthM: 35, strands: [1] }
    ]
  };
  const point = engine.network.spliceTable(plant, registry).points.find(function (p) { return p.node === 'sp1'; });
  const input = point.rows.find(function (r) { return r.via === 'splitter-input'; });
  assert.strictEqual(input.span, 't1s', 'the closure side is the input: the tail enters the box');
  const ports = point.rows.filter(function (r) { return r.span !== 't1s'; }).map(function (r) { return r.port; });
  assert.deepStrictEqual(ports, [1, 2], 'the drops number 1..2');
});

test('a plant with no single root still treats a splitter tail as the input', function () {
  // Hop counts are unavailable (no olt/headend), so the tail tie-break is the only evidence left.
  const plant = {
    nodes: [
      { id: 't1', type: 'closure', model: 'nap-8', name: 'NAP 1' },
      { id: 'sp1', type: 'splitter', model: 'plc-1x8-sca', name: 'SPL 1:8' },
      { id: 'n1', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 1' }
    ],
    spans: [
      { id: 't1s', from: 't1', to: 'sp1', cable: 'g657a2-drop-1', lengthM: 1, strands: [1], purpose: 'splitter-tail' },
      { id: 'd1', from: 'sp1', to: 'n1', cable: 'g657a2-drop-1', lengthM: 30, strands: [1] }
    ]
  };
  const point = engine.network.spliceTable(plant, registry).points.find(function (p) { return p.node === 'sp1'; });
  const input = point.rows.find(function (r) { return r.via === 'splitter-input'; });
  assert.strictEqual(input.span, 't1s');
  const drop = point.rows.find(function (r) { return r.span === 'd1'; });
  assert.strictEqual(drop.port, 1);
});

done();
