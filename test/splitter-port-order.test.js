'use strict';
// A splitter's ports are numbered in the cable's fibre order, not in the order the `strands` array
// happens to list them.
//
// `splitterPoint` numbers port after port as it walks the strands a span carries, and `carriedStrands`
// answered them in the order the JSON array lists them. A plant whose strands were added one at a time
// (`strands: [12, 3, 1]` is what an edit that appended 12 first leaves) therefore printed `splitter
// port P1` on fibre 12, P2 on fibre 3 and P3 on fibre 1 - while the closure rows for the same plant,
// one node over, are ordered by strand index. Two sheets for one plant disagreed about the order of the
// fibres, and the splitter's ports followed the array rather than the cable, so the same wiring came
// out differently after a re-save that reordered nothing a planner can see.
//
// The order is canonical: strand index ascending is the physical order of the fibres in the cable
// (`bundleAddressFor` addresses F01..F12 in that order), so it is the order a crew reads the trays in.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;

/**
 * olt --feeder--> splitter --distribution, strands [12, 3, 1] listed out of order--> nap.
 *
 * The array order is the fixture: nothing about the plant needs the strands ascending, and `validate`
 * accepts it (three listed strands on a 12-fibre cable, no duplicate).
 */
function plant(strands) {
  return {
    name: 'Out of order',
    nodes: [
      { id: 'olt', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT' },
      { id: 'sp', type: 'splitter', model: 'plc-1x8-sca', name: 'NAP 1' },
      { id: 'nap', type: 'closure', model: 'nap-8', name: 'NAP 2' }
    ],
    spans: [
      { id: 'feeder', from: 'olt', to: 'sp', cable: 'g652d-loose-12', lengthM: 1000, strands: [1], purpose: 'feeder' },
      { id: 'dist', from: 'sp', to: 'nap', cable: 'g652d-loose-12', lengthM: 300, strands: strands, purpose: 'distribution' }
    ]
  };
}

function pointOf(table, id) {
  return table.points.filter(function (p) { return p.node === id; })[0];
}

test('a splitter numbers its ports in fibre order, not in the order the strands array lists them', function () {
  const table = network.spliceTable(plant([12, 3, 1]), registry);
  const sp = pointOf(table, 'sp');
  const outputs = sp.rows.filter(function (r) { return r.via !== 'splitter-input'; });
  // Fibre 1 first even though the array says 12: F01 is the first tray a crew opens, and port P1 is
  // the first socket. [12, 3, 1] listed in the file is still one cable carrying three fibres.
  assert.deepStrictEqual(outputs.map(function (r) { return r.strand; }), [1, 3, 12],
    'the sheet walks the cable in fibre order: ' + JSON.stringify(outputs.map(function (r) { return r.strand; })));
  assert.deepStrictEqual(outputs.map(function (r) { return r.port; }), [1, 2, 3],
    'port P1 is on fibre 1: ' + JSON.stringify(outputs.map(function (r) { return r.port; })));
});

test('the closure at the far end of the same span lists the same fibres in the same order', function () {
  const table = network.spliceTable(plant([12, 3, 1]), registry);
  const sp = pointOf(table, 'sp');
  const nap = pointOf(table, 'nap');
  const splitterOrder = sp.rows.filter(function (r) { return r.via !== 'splitter-input'; })
    .map(function (r) { return r.strand; });
  const closureOrder = nap.rows.map(function (r) { return r.strand; });
  // One plant, two points, one order: a sheet whose two ends disagree sends the crew looking for a
  // fibre that is numbered elsewhere.
  assert.deepStrictEqual(splitterOrder, closureOrder,
    'the splitter and the closure order the same fibres the same way: ' + JSON.stringify([splitterOrder, closureOrder]));
});

done();
