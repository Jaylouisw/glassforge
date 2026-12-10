'use strict';
// A splitter has ONE input. A feeder cable that arrives with more strands assigned than the input
// needs is a cable carrying spares through the site, not a device with twelve inputs.
//
// `splitterPoint` decided `via` from the *cable* (`span === ordered[0]`), so every strand listed on
// the input cable was `splitter-input`. GLOSSARY says "the feeder fibre terminates on the splitter"
// and that at a splitter "`parked` is a fibre on the cable that terminates on nothing there", and
// test/splitter-sheet-input.test.js already asserts "one input row" - on a one-strand feeder, where
// the two readings agree. Measured on a hand-drawn plant (OLT -f- splitter 1:8 -d- ONT) whose feeder
// is a `g652d-loose-12` with strands [1, 2, 3] assigned, the printed plan scheduled three rows saying
// "splitter input": a crew following that splices three feeder fibres onto one input port, and the
// two spares are then not in the tray for the next circuit they are held for.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;

/**
 * OLT -f-> sp -> d-> ont, with `strands` on the feeder as given.
 *
 * The feeder is a stocked 12-fibre cable and the drop a 2-fibre one: the site's own cable count is
 * what a planner pulls, not the splitter's port count, which is the whole reason strands 2 and 3 can
 * be assigned on the way in without being inputs.
 */
function plantWith(feederStrands) {
  return {
    name: 'Spare feeder strands',
    nodes: [
      { id: 'olt', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'sp', type: 'splitter', model: 'fs-plc-1x8-lgx-sca', name: 'S1', ratio: 8 },
      { id: 'ont', type: 'ont', model: 'calix-803g', name: 'H1' }
    ],
    spans: [
      { id: 'f', from: 'olt', to: 'sp', cable: 'g652d-loose-12', lengthM: 800, strands: feederStrands, purpose: 'feeder' },
      { id: 'd', from: 'sp', to: 'ont', cable: 'g657a2-drop-2', lengthM: 20, strands: [1], purpose: 'drop' }
    ]
  };
}

function splitterPoint(plant) {
  return network.spliceTable(plant, registry).points.filter(function (p) { return p.node === 'sp'; })[0];
}

function rows(point, via) {
  return point.rows.filter(function (r) { return r.via === via; });
}

test('one input row however many strands the feeder cable lists', function () {
  const point = splitterPoint(plantWith([1, 2, 3]));
  const inputs = rows(point, 'splitter-input');
  assert.strictEqual(inputs.length, 1, 'a splitter has one input, and the sheet states one row for it');
  assert.strictEqual(inputs[0].span, 'f');
  assert.strictEqual(inputs[0].strand, 1, 'the lowest assigned fibre is the feeder fibre');
  assert.strictEqual(inputs[0].port, null, 'the input is not a numbered port');
});

test('the feeder strands past the input are parked at the splitter, not spliced onto it', function () {
  const point = splitterPoint(plantWith([1, 2, 3]));
  const parked = rows(point, 'parked');
  // 800 m feeder with three fibres in use: 1 terminates on the splitter, 2 and 3 terminate on nothing.
  assert.deepStrictEqual(parked.map(function (r) { return [r.span, r.strand, r.port]; }),
    [['f', 2, null], ['f', 3, null]]);
  // A parked fibre is not spliced across the split either - the sheet names no partner for it.
  assert.deepStrictEqual(parked.map(function (r) { return r.splicedTo.length; }), [0, 0]);
});

test('the output side is unchanged: one port row per drop strand, numbered from P1', function () {
  const point = splitterPoint(plantWith([1, 2, 3]));
  const ports = rows(point, 'splitter-port');
  assert.deepStrictEqual(ports.map(function (r) { return [r.span, r.port]; }), [['d', 1]]);
});

test('the sheet still lists every assigned fibre: parked rows are rows', function () {
  const point = splitterPoint(plantWith([1, 2, 3]));
  // Three feeder fibres (one input, two parked) and one drop fibre (P1).
  assert.strictEqual(point.rows.length, 4);
  const table = network.spliceTable(plantWith([1, 2, 3]), registry);
  assert.strictEqual(table.totalStrands, 4);
});

test('the input is the lowest fibre, not the first index the array happens to hold', function () {
  const point = splitterPoint(plantWith([3, 1, 2]));
  const inputs = rows(point, 'splitter-input');
  assert.strictEqual(inputs.length, 1);
  assert.strictEqual(inputs[0].strand, 1, 'fibre order is the rule (gh#791)');
  assert.deepStrictEqual(rows(point, 'parked').map(function (r) { return r.strand; }), [2, 3]);
});

done();
