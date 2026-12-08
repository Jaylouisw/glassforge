'use strict';
// The Splice tab addressed a strand from the palette's search result, not from the catalogue.
//
// web/app.js read the span's cable out of state.registry, and loadParts(term) replaces that payload
// with /api/parts?q=...: after any Parts search the cable is absent, fibersPerTube falls back to the
// engine's twelve-per-tube default and fiberCount to "unknown". Measured on this engine,
// atlas-lite-airblown-24 (24 fibres per tube) carrying strand 13 through a closure:
//
//   GET /print/project/:id (engine spliceTable)   T01-F13   blue with black tracer
//   the Splice tab after a search                 T02-F01   blue
//
// The rule is now web/splice.js - a value in, rows out - which the tab feeds the unfiltered
// catalogue, the same list engine/network.js reads for the printed schedule. Rendering itself is
// still checked on the real page.
const fs = require('fs');
const path = require('path');
const { test, assert, done } = require('./harness');
const splice = require('../web/splice');
const fiber = require('../engine/fiber');
const engine = require('../engine');

const registry = engine.createRegistry();
const CABLES = registry.all('cable');

function plant() {
  return {
    nodes: [
      { id: 'o', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'c', type: 'closure', model: 'nap-8', lat: 51.5005, lon: -0.1 },
      { id: 'u', type: 'ont', model: 'gpon-ont-1ge', lat: 51.501, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'o', to: 'c', cable: 'atlas-lite-airblown-24', lengthM: 100, strands: [13] },
      { id: 's2', from: 'c', to: 'u', cable: 'g657a2-drop-1', lengthM: 20, strands: [1] }
    ]
  };
}

test('a 24-per-tube cable addresses strand 13 the way the printed schedule does', function () {
  // 24 fibres in one tube, so fibre 13 is still tube 1: T01-F13. Twelve per tube would put it in
  // tube 2 (T02-F01) - the answer the tab printed whenever the cable was missing from its list.
  const rows = splice.thread([{ id: 's1', cable: 'atlas-lite-airblown-24', strands: [13] }], CABLES);
  assert.strictEqual(rows.rows.length, 1);
  assert.strictEqual(rows.rows[0].label, 'T01-F13');
  assert.strictEqual(rows.rows[0].index, 13);
  // A repeated colour is named by its tracer, so F13 is not a second plain blue beside F01.
  assert.strictEqual(rows.rows[0].fiberColor.name, 'blue');
  assert.strictEqual(rows.rows[0].fiberColor.label, 'blue with black tracer');
  // The value the tab used to print, read straight from the engine's default geometry: this is the
  // regression, not a hypothetical (twelve per tube is what bundleAddressFor assumes when a caller
  // states none).
  assert.strictEqual(fiber.bundleAddressFor(13, null, 1).label, 'T02-F01');
});

test('the tab and the print page are one reader: both quote the engine spliceTable row', function () {
  const table = engine.network.spliceTable(plant(), registry);
  const point = table.points.filter(function (p) { return p.node === 'c'; })[0];
  assert.ok(point, 'the closure has no splice point');
  const sheetRow = point.rows.filter(function (r) { return r.span === 's1' && r.strand === 13; })[0];
  assert.ok(sheetRow, 'the printed schedule lost strand 13');
  assert.strictEqual(sheetRow.label, 'T01-F13');
  const row = splice.thread(plant().spans, CABLES).rows.filter(function (r) { return r.span === 's1'; })[0];
  assert.strictEqual(row.label, sheetRow.label, 'the tab and the sheet address one strand two ways');
  assert.strictEqual(row.fiberColor.label, sheetRow.colourLabel, 'the tab colours a different position');
  assert.strictEqual(row.fiberColor.hex, sheetRow.hex);
});

test("the tab reads a span's strands in fibre order, as the printed schedule does", function () {
  // `strands: [12, 3, 1]` is what an edit that appended 12 first leaves, and `validate` accepts it:
  // three listed strands on a 12-fibre cable. gh#791 made fibre order canonical for the printed
  // schedule - `carriedStrands` sorts - because two orders for one plant is how a port went on the
  // wrong fibre. The tab kept the array order, so one plant printed `T01-F01` first on paper and
  // `T01-F12` first on screen: a crew reading the tab opens the trays of a closure in the order the
  // file happened to be edited (gh#808).
  const outOfOrder = {
    nodes: [
      { id: 'o', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'c', type: 'closure', model: 'nap-8', lat: 51.5005, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: 'o', to: 'c', cable: 'g652d-loose-12', lengthM: 100, strands: [12, 3, 1] }]
  };
  const tab = splice.thread(outOfOrder.spans, CABLES).rows;
  assert.deepStrictEqual(tab.map(function (r) { return r.index; }), [1, 3, 12],
    'the tab walked the cable in array order: ' + JSON.stringify(tab.map(function (r) { return r.index; })));
  assert.deepStrictEqual(tab.map(function (r) { return r.label; }), ['T01-F01', 'T01-F03', 'T01-F12']);
  const sheet = engine.network.spliceTable(outOfOrder, registry).points[0].rows;
  assert.deepStrictEqual(tab.map(function (r) { return r.index; }),
    sheet.map(function (r) { return r.strand; }),
    'the tab and the sheet order one span two ways: ' + JSON.stringify(tab.map(function (r) { return r.index; })) +
    ' against ' + JSON.stringify(sheet.map(function (r) { return r.strand; })));
});

test("fibre order is inside a span: the caller's span order is kept", function () {
  // The table has a Span column and groups by it, so a global sort would interleave two cables into
  // one list a crew cannot read across. Each span is sorted against itself, in the order given.
  const spans = [
    { id: 'second', cable: 'g652d-loose-12', strands: [9, 2] },
    { id: 'first', cable: 'g652d-loose-12', strands: [7, 1] }
  ];
  assert.deepStrictEqual(splice.thread(spans, CABLES).rows.map(function (r) { return r.span + ':' + r.index; }),
    ['second:2', 'second:9', 'first:1', 'first:7']);
});

test('a strand past the cable end is skipped, and a bundled span addresses it in the second cable', function () {
  // 25 on one 24-fibre cable is not a strand that cable carries: the ledger reports it, the printed
  // schedule skips it, and the tab draws no row for it.
  const one = splice.thread([{ id: 's1', cable: 'atlas-lite-airblown-24', strands: [25] }], CABLES);
  assert.strictEqual(one.rows.length, 0);
  assert.strictEqual(one.skipped, 1);
  // 25 on 2 x 24 is the first fibre of the second cable, in its one tube.
  const two = splice.thread([{ id: 's1', cable: 'atlas-lite-airblown-24', bundles: 2, strands: [25] }], CABLES);
  assert.strictEqual(two.rows.length, 1);
  assert.strictEqual(two.rows[0].label, 'C02/T01-F01');
});

test('an entry that is not a strand is skipped instead of throwing', function () {
  // A project that predates the save gate can hold any of these; bundleAddressFor throws on 0, so
  // the tab used to lose the whole diagram out of the click handler.
  const rows = splice.thread([{ id: 's1', cable: 'g652d-loose-12', strands: [0, -1, 1.5, 'x', null, {}, 3] }], CABLES);
  assert.deepStrictEqual(rows.rows.map(function (r) { return r.index; }), [3]);
  assert.strictEqual(rows.skipped, 6);
  assert.strictEqual(rows.rows[0].label, 'T01-F03');
});

test('the same strand listed twice is one row', function () {
  const rows = splice.thread([{ id: 's1', cable: 'g652d-loose-12', strands: [4, 4] }], CABLES);
  assert.strictEqual(rows.rows.length, 1);
  assert.strictEqual(rows.rows[0].label, 'T01-F04');
  assert.strictEqual(rows.skipped, 0, 'a repeat is not an invalid entry');
});

test('a cable the catalogue does not carry keeps the default geometry, it does not crash', function () {
  // A missing figure stays missing: the tab cannot state a tube geometry for a cable it has no part
  // for, so the engine's default applies - the reading this surface always had - and no capacity
  // guard is invented.
  const rows = splice.thread([{ id: 's1', cable: 'no-such-cable', strands: [13, 999] }], CABLES);
  assert.strictEqual(rows.rows.length, 2);
  assert.strictEqual(rows.rows[0].label, 'T02-F01');
  assert.strictEqual(rows.skipped, 0);
});

test('a span with no strands list draws no rows and does not throw', function () {
  const rows = splice.thread([{ id: 's1', cable: 'g652d-loose-12' }, null, { id: 's2', cable: 'g652d-loose-12', strands: 'x' }], CABLES);
  assert.strictEqual(rows.rows.length, 0);
  assert.strictEqual(rows.skipped, 0);
});

test('the page loads the rule and the tab uses the unfiltered catalogue', function () {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  assert.ok(html.indexOf('<script src="/splice.js"></script>') !== -1, 'index.html does not load splice.js');
  assert.ok(html.indexOf('/splice.js') < html.indexOf('/app.js'), 'splice.js must load before app.js');
  assert.ok(app.indexOf('GFSplice.thread(splice.spans') !== -1, 'renderSplice does not use the tested rule');
  assert.ok(app.indexOf('state.catalogue || state.registry') !== -1,
    'the tab reads the palette payload, which a Parts search filters');
  // The lookup this replaced read the cable list out of the palette's own payload.
  assert.strictEqual(app.indexOf('state.registry.parts.cable'), -1,
    'renderSplice still reads cables from the searchable palette payload');
});

done();
