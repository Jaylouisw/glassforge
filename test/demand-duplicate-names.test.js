'use strict';
// A dropped duplicate is named, not only counted.
//
// `duplicates` has always been a number, and a number is not a name. A geocoder that returns one
// building centroid for every flat in a block answers "1 duplicate(s) dropped" and the customer it
// dropped - "2 High St" - is on no page, in no answer and in no design; measured through the server
// on main before this test: a two-address import answered `points: 1, duplicates: 1`, and
// `/api/design/synthesise` on the same two rows answered `ok: true` with `onts: 1`. The KML importer
// already learned this for its unsupported placemarks ("a count is not a name"); this is the same
// list for the demand list: `droppedDuplicates` carries the row, the name and the coordinate of each
// dropped point and the row it collapsed into.
//
// The coordinate is still the identity (`dedupe`), so a distinct address at a shared coordinate is
// still dropped - that is the open question for the owner, not something this test decides. What it
// asserts is that the drop can no longer happen without a name beside it.
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const demand = engine.demand;

test('a CSV duplicate is named by its line, its address and the row that kept the coordinate', function () {
  const csv = 'address,lat,lon\n' +
    '1 High St,51.5001,-0.0996\n' +
    '2 High St,51.5001,-0.0996\n' +
    '3 High St,51.5003,-0.0990\n';
  const parsed = demand.prepare(csv);
  // The policy is unchanged: one point survives, one duplicate is counted.
  assert.strictEqual(parsed.points.length, 2);
  assert.strictEqual(parsed.duplicates, 1);
  assert.deepStrictEqual(parsed.droppedDuplicates, [{
    // Line 3 of the file, header included - the same numbering `rejected[].row` uses.
    row: 3,
    label: '2 High St',
    address: '2 High St',
    lat: 51.5001,
    lon: -0.0996,
    // "1 High St" is line 2 and is the point that kept the coordinate.
    keptRow: 2,
    keptLabel: '1 High St'
  }]);
});

test('the array path reports the position in the array', function () {
  const parsed = demand.prepare([
    { label: 'A', lat: 51.5, lon: -0.1 },
    { label: 'B', lat: 51.5, lon: -0.1 },
    { label: 'C', lat: 51.502, lon: -0.1 }
  ]);
  assert.strictEqual(parsed.duplicates, 1);
  assert.deepStrictEqual(parsed.droppedDuplicates.map(function (d) {
    return { row: d.row, label: d.label, keptRow: d.keptRow, keptLabel: d.keptLabel };
  }), [{ row: 2, label: 'B', keptRow: 1, keptLabel: 'A' }]);
});

test('a row with no label is named by its address, and a bare point by its position', function () {
  // `prepare` falls back to the address for the node name, so the report quotes the same thing the
  // ONT would have been called.
  const fromAddress = demand.prepare([
    { address: '12 High St', lat: 51.5, lon: -0.1 },
    { address: '14 High St', lat: 51.5, lon: -0.1 }
  ]);
  assert.strictEqual(fromAddress.droppedDuplicates[0].label, '14 High St');
  assert.strictEqual(fromAddress.droppedDuplicates[0].keptLabel, '12 High St');
  // `dedupe` is exported, so a caller may hand it points with no `row` at all: the answer names the
  // position in the list rather than `undefined`.
  const bare = demand.dedupe([
    { label: null, address: null, lat: 51.5, lon: -0.1 },
    { label: null, address: null, lat: 51.5, lon: -0.1 }
  ]);
  assert.deepStrictEqual(bare.dropped, [{
    row: 2, label: 'point 2', address: null, lat: 51.5, lon: -0.1, keptRow: 1, keptLabel: 'point 1'
  }]);
});

test('an import with no duplicates says so with an empty list, not an absent field', function () {
  const parsed = demand.prepare('label,lat,lon\nA,51.5,-0.1\nB,51.502,-0.1\n');
  assert.deepStrictEqual(parsed.droppedDuplicates, []);
});

test('the one-line summary quotes the address that left the plan', function () {
  const parsed = demand.prepare([
    { address: '1 High St', lat: 51.5001, lon: -0.0996 },
    { address: '2 High St', lat: 51.5001, lon: -0.0996 }
  ]);
  const line = demand.summarise(parsed);
  // The count stays (callers read it), and the name is beside it.
  assert.ok(line.indexOf('1 point(s)') !== -1, line);
  assert.ok(line.indexOf('1 duplicate(s) dropped') !== -1, line);
  assert.ok(line.indexOf('"2 High St"') !== -1, line);
  assert.ok(line.indexOf('"1 High St"') !== -1, line);
  assert.ok(line.indexOf('at the same coordinate') !== -1, line);
});

test('the design answer carries the dropped duplicate, so a plan says which house it lost', function () {
  const registry = engine.createRegistry();
  const out = engine.design.synthesise([
    { address: '1 High St', lat: 51.5001, lon: -0.0996 },
    { address: '2 High St', lat: 51.5001, lon: -0.0996 }
  ], { headEnd: { lat: 51.5, lon: -0.1 } }, registry);
  // The answer's `demand` block summarises the parse; the list is that summary's other half.
  assert.strictEqual(out.demand.duplicates, 1);
  assert.strictEqual(out.demand.droppedDuplicates.length, 1);
  assert.strictEqual(out.demand.droppedDuplicates[0].label, '2 High St');
  assert.strictEqual(out.demand.droppedDuplicates[0].keptLabel, '1 High St');
  // And the plan built from the surviving row really does serve one ONT: the figure the name explains.
  if (out.best) assert.strictEqual(out.best.metrics.onts, 1);
});

done();
