'use strict';
// Which cable is a splitter's INPUT on the splice sheet (gh#303).
//
// `spliceTable` states the rule: the input is "the one nearer the head end by hop count ... a
// splitter tail wins the tie when the plant is not traceable from a root". The sort applied the
// second clause to every plant: a `splitter-tail` span sorted first, before the hop count was read.
//
// On one splitter that is invisible, because the tail is the cable from the closure and it is the
// input. On a cascade - two splitters in line, which GLOSSARY defines as a legal plant and which
// `capacity().splitterCascade` exists to report - the upstream splitter is reached by a feeder from
// the OLT and leaves by a tail to the next site. The sheet said the feeder arrived on output port 1
// and the tail into the next site was the input, so a crew following it terminates the PON feeder on
// an output port and drives the downstream chip from the input.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;

/**
 * OLT -f-> sp-a -t-> sp-b, with two drops off sp-a and four off sp-b.
 *
 * `t` is a splitter tail between two splitters: 1 m of fibre from an output of sp-a into sp-b, which
 * is what a cascade is once its sites are drawn as splitter nodes. Spans are listed out of route
 * order on purpose - the sheet must sort them by the plant, not by their position in the array.
 */
function cascade() {
  return {
    name: 'Cascade',
    nodes: [
      { id: 'olt', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'sp-a', type: 'splitter', model: 'plc-1x4-sca', name: 'A' },
      { id: 'sp-b', type: 'splitter', model: 'plc-1x4-sca', name: 'B' },
      { id: 'o1', type: 'ont', model: 'gpon-ont-4ge', name: 'o1' },
      { id: 'o2', type: 'ont', model: 'gpon-ont-4ge', name: 'o2' },
      { id: 'o3', type: 'ont', model: 'gpon-ont-4ge', name: 'o3' },
      { id: 'o4', type: 'ont', model: 'gpon-ont-4ge', name: 'o4' },
      { id: 'o5', type: 'ont', model: 'gpon-ont-4ge', name: 'o5' },
      { id: 'o6', type: 'ont', model: 'gpon-ont-4ge', name: 'o6' }
    ],
    spans: [
      { id: 'd1', from: 'sp-a', to: 'o1', cable: 'g657a2-drop-1', lengthM: 20, strands: [1], purpose: 'drop' },
      { id: 't', from: 'sp-a', to: 'sp-b', cable: 'g652d-loose-12', lengthM: 1, strands: [1], purpose: 'splitter-tail' },
      { id: 'd3', from: 'sp-b', to: 'o3', cable: 'g657a2-drop-1', lengthM: 20, strands: [1], purpose: 'drop' },
      { id: 'f', from: 'olt', to: 'sp-a', cable: 'g652d-loose-12', lengthM: 100, strands: [1], purpose: 'feeder' },
      { id: 'd2', from: 'sp-a', to: 'o2', cable: 'g657a2-drop-1', lengthM: 20, strands: [1], purpose: 'drop' },
      { id: 'd4', from: 'sp-b', to: 'o4', cable: 'g657a2-drop-1', lengthM: 20, strands: [1], purpose: 'drop' },
      { id: 'd5', from: 'sp-b', to: 'o5', cable: 'g657a2-drop-1', lengthM: 20, strands: [1], purpose: 'drop' },
      { id: 'd6', from: 'sp-b', to: 'o6', cable: 'g657a2-drop-1', lengthM: 20, strands: [1], purpose: 'drop' }
    ]
  };
}

function pointFor(plant, nodeId) {
  return network.spliceTable(plant, registry).points.filter(function (p) { return p.node === nodeId; })[0];
}

function rows(point, via) {
  return point.rows.filter(function (r) { return r.via === via; });
}

test('a cascade splitter takes its input from the feeder, not from the tail to the next site', function () {
  const a = pointFor(cascade(), 'sp-a');
  // One input row, and it is the feeder: olt is at depth 0 and sp-b at depth 2, so the feeder is the
  // cable nearer the head end whatever its `purpose` says.
  assert.strictEqual(rows(a, 'splitter-input').length, 1, 'one input row');
  assert.strictEqual(rows(a, 'splitter-input')[0].span, 'f', 'the input is the feeder, not the tail');
  // sp-a's outputs: the tail to sp-b and its two drops, numbered 1..3 in sheet order. The tail and the
  // drops are all at depth 2, so the tail still leads that tie and the port numbers follow it.
  assert.deepStrictEqual(
    rows(a, 'splitter-port').map(function (r) { return [r.span, r.port]; }),
    [['t', 1], ['d1', 2], ['d2', 3]]
  );
});

test('the downstream splitter is unchanged: its tail is still the input', function () {
  const b = pointFor(cascade(), 'sp-b');
  assert.strictEqual(rows(b, 'splitter-input').length, 1);
  assert.strictEqual(rows(b, 'splitter-input')[0].span, 't');
  // Four one-strand drops leaves four port rows, numbered 1..4.
  assert.deepStrictEqual(rows(b, 'splitter-port').map(function (r) { return r.port; }), [1, 2, 3, 4]);
});

// The tail-first rule is the right answer when there is no hop count to sort by: a plant with no
// single root cannot say which cable is nearer the head end, and the 1 m tail into the box is the
// best evidence left. That is the case the docstring names, so it must keep working.
test('an untraceable plant still treats the splitter tail as the input', function () {
  const orphan = {
    name: 'No root',
    nodes: [
      { id: 'c1', type: 'closure', model: 'fosc-400a4-inline-48', name: 'C1' },
      { id: 'sp', type: 'splitter', model: 'plc-1x4-sca', name: 'SP' },
      { id: 'o1', type: 'ont', model: 'gpon-ont-4ge', name: 'o1' }
    ],
    spans: [
      { id: 'tail', from: 'c1', to: 'sp', cable: 'g652d-loose-12', lengthM: 1, strands: [1], purpose: 'splitter-tail' },
      { id: 'drop', from: 'sp', to: 'o1', cable: 'g657a2-drop-1', lengthM: 20, strands: [1], purpose: 'drop' }
    ]
  };
  const point = pointFor(orphan, 'sp');
  assert.strictEqual(rows(point, 'splitter-input').length, 1);
  assert.strictEqual(rows(point, 'splitter-input')[0].span, 'tail');
  assert.strictEqual(rows(point, 'splitter-port')[0].span, 'drop');
});

done();
