'use strict';
// A splitter has as many output ports as its ratio, and the splice sheet invented the rest.
//
// `splicePoint` numbers a port per strand **listed** on the splitter's outgoing cables. That is right
// while every listed strand is an output in use, and wrong the moment a cable carries spare fibres:
// a 1:8 cassette with a 12-fibre distribution cable off it - the shape a planner draws when the trunk
// is a stocked 12 and only eight of its fibres are lit - printed `splitter port P9` to `P12` on the
// sheet, ports a 1:8 cassette does not have. A crew following that sheet opens an eight-way box and
// looks for a ninth output.
//
// The plant is legal and the engine's other readers already say so: `network.validate` accepts it,
// and `capacity` reports `portsUsed: 8, overbooked: false` because it counts an output per ONT below
// the splitter, not per strand a cable lists ("a strand merely listed on a cable with no ONT behind
// it is spare, not an output in use, and costs nothing"). The sheet is the one surface claiming a
// port that does not exist, so it parks those fibres instead of numbering them.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;

/**
 * olt --feeder--> splitter(+ratio) --distribution, 12 strands--> nap --> one drop per ONT.
 *
 * `onts` is how many customers hang off the closure and `listed` the strands the distribution span
 * declares in use; `listed` above `onts` is spare fibre in a stocked cable, and above the splitter's
 * ratio it is fibre the splitter cannot terminate.
 */
function estate(ratio, onts, listed) {
  const nodes = [
    { id: 'olt', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT' },
    { id: 'sp', type: 'splitter', model: 'plc-1x' + ratio + '-sca', name: 'NAP 1' },
    { id: 'nap', type: 'closure', model: 'nap-8', name: 'NAP 2' }
  ];
  const spans = [
    { id: 'feeder', from: 'olt', to: 'sp', cable: 'g652d-loose-12', lengthM: 1000, strands: [1], purpose: 'feeder' },
    { id: 'dist', from: 'sp', to: 'nap', cable: 'g652d-loose-12', lengthM: 300, strands: listed, purpose: 'distribution' }
  ];
  for (let i = 1; i <= onts; i++) {
    nodes.push({ id: 'ont' + i, type: 'ont', model: 'gpon-ont-1ge', name: 'Casa ' + i });
    // A one-fibre drop carries strand 1, and it splices to strand i of the distribution cable.
    spans.push({ id: 'd' + i, from: 'nap', to: 'ont' + i, cable: 'g657a2-drop-1', lengthM: 30, strands: [1], purpose: 'drop' });
  }
  return { name: 'Estate', nodes: nodes, spans: spans };
}

function splitterPoint(plant) {
  return network.spliceTable(plant, registry).points.filter(function (p) { return p.node === 'sp'; })[0];
}

function range(from, to) {
  const out = [];
  for (let i = from; i <= to; i++) out.push(i);
  return out;
}

test('a 1:8 splitter with 12 listed strands is a legal plant whose ports are not overbooked', function () {
  const plant = estate(8, 8, range(1, 12));
  const check = network.validate(plant, registry);
  assert.deepStrictEqual(check.errors, [], 'the save gate accepts a stocked 12-fibre cable off a 1:8');
  const ports = network.capacity(plant, registry).splitterPorts[0];
  // Eight customers, eight outputs: the four spare strands cost no port.
  assert.strictEqual(ports.portsUsed, 8);
  assert.strictEqual(ports.overbooked, false);
});

test('the sheet numbers the eight ports a 1:8 has, not one per listed strand', function () {
  const point = splitterPoint(estate(8, 8, range(1, 12)));
  const ported = point.rows.filter(function (r) { return r.via === 'splitter-port'; });
  // 1..8, in sheet order, and nothing above the ratio: `plc-1x8-sca` is an eight-output cassette.
  assert.deepStrictEqual(ported.map(function (r) { return r.port; }), [1, 2, 3, 4, 5, 6, 7, 8],
    'P9 was the defect: a port a 1:8 cassette does not have');
  for (const row of point.rows) {
    assert.ok(row.port === null || row.port <= 8, 'row for strand ' + row.strand + ' names port ' + row.port);
  }
});

test('the four fibres the splitter cannot terminate are parked, not given a port', function () {
  const point = splitterPoint(estate(8, 8, range(1, 12)));
  const parked = point.rows.filter(function (r) { return r.via === 'parked'; });
  // Strands 9..12 arrive on the distribution cable and leave on nothing at this node - a spare fibre
  // at the splitter site, which is what `parked` has always meant to the sheet.
  assert.deepStrictEqual(parked.map(function (r) { return r.strand; }), [9, 10, 11, 12]);
  for (const row of parked) assert.strictEqual(row.port, null, 'a parked fibre is not a port');
});

test('the cap is the part\'s own ratio, not a hard-coded eight', function () {
  const point = splitterPoint(estate(4, 4, range(1, 6)));
  const ported = point.rows.filter(function (r) { return r.via === 'splitter-port'; });
  assert.deepStrictEqual(ported.map(function (r) { return r.port; }), [1, 2, 3, 4]);
  assert.deepStrictEqual(point.rows.filter(function (r) { return r.via === 'parked'; })
    .map(function (r) { return r.strand; }), [5, 6]);
});

test('a plant that lights every strand it lists is numbered exactly as before', function () {
  const point = splitterPoint(estate(8, 8, range(1, 8)));
  assert.deepStrictEqual(point.rows.filter(function (r) { return r.via === 'splitter-port'; })
    .map(function (r) { return r.port; }), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.strictEqual(point.rows.filter(function (r) { return r.via === 'parked'; }).length, 0,
    'no spare fibre, no parked row');
});

done();
