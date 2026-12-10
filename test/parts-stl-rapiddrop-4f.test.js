'use strict';
// The 4-fibre rung of the STL RapidDrop flat drop, and the tube an 8-fibre build actually has.
//
// The catalogue carried exactly one G.657.A1 flat drop (g657a1-drop-8) because eight is the ratio
// DEFAULTS.pon.ratios names first and the size of the eight-port terminals. A four-port terminal
// (mst-4-splitter-hardened, optisheath-4-splitter-hardened) is fed with four fibres, and an STL /
// G.657.A1 stock had no row for it: measured below, a four-fibre 150 m span bought the 8-fibre
// cable with four strands dead. Both rows are STL RapidDrop Flat Unitube Drop OFC, product
// specification dated 02/03/2024 - the sheet prints AA-0002/-0004/-0006/-0008/-0012/-0024 at 2, 4,
// 6, 8, 12 and 24 fibres, one body (4.4 x 8.4 mm, 38 kg/km) for the 2-12 builds and a larger one
// (5.0 x 9.5 mm, 60 kg/km) for 24.
const { test, assert } = require('./harness');
const engine = require('../engine');
const cableClass = require('../engine/cable-class');

const registry = engine.createRegistry();

// An STL stock as a caller would ladder it: the 12-fibre duct rung as the over-length answer,
// the 8-fibre row the catalogue already had, and this one.
const BEFORE = ['g657a1-drop-8', 'g652d-loose-12'];
const AFTER = ['g657a1-drop-8', 'g652d-loose-12', 'g657a1-drop-4'];

test('the catalogue carries a 4-fibre G.657.A1 flat drop from the STL sheet', function () {
  const four = registry.get('cable', 'g657a1-drop-4');
  assert.strictEqual(four.kind, 'cable');
  assert.strictEqual(four.vendor, 'STL');
  assert.strictEqual(four.fiberCount, 4);
  assert.strictEqual(four.fiberStandard, 'G.657.A1');
  assert.strictEqual(four.construction, 'loose-tube', 'a flat unitube, not a tight-buffer drop');
  assert.deepStrictEqual(four.use, ['drop']);
  assert.strictEqual(cableClass.isDropCable(four), true, 'engine/cable-class.ts reads `use`');
  // The sheet publishes MAXIMUM 0.35 / 0.23 at 1310 / 1550 and no 1490 figure; the row carries
  // the family typical row with 1490 interpolated, as g657a1-drop-8 and the Prysmian drops do.
  assert.deepStrictEqual(four.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
  // 13,123 ft = 4,000 m at -0%/+5%, the only put-up the sheet prints for any fibre count.
  assert.strictEqual(four.drumM, 4000);
  assert.ok(four.sourceUrl.indexOf('RapidDrop-Flat-Unitube-Drop') !== -1, four.sourceUrl);
});

test('the 4- and 8-fibre builds address one 2.4 mm tube of twelve fibres', function () {
  const four = registry.get('cable', 'g657a1-drop-4');
  const eight = registry.get('cable', 'g657a1-drop-8');
  // The 2-12 fibre builds are ONE gel-filled tube whose address space is twelve fibres - the
  // figure g657a2-drop-1 carries for a single fibre - not the 24-fibre build's larger tube. The
  // 8-fibre row read 24 until this change; the labels F01-F08 are blue, orange, green, brown,
  // slate, white, red and black either way, so nothing a splice diagram prints moves.
  assert.strictEqual(four.fibersPerTube, 12);
  assert.strictEqual(eight.fibersPerTube, 12);
});

test('a four-fibre drop buys four fibres where it used to buy eight', function () {
  // Measured before this row: 150 m of four fibres on the catalogue's own 8-fibre STL rung.
  assert.strictEqual(engine.design.cableForSpan(4, 150, BEFORE, registry).model,
    'g657a1-drop-8', 'eight fibres of flat drop, four of them dead');
  assert.strictEqual(engine.design.cableForSpan(4, 150, AFTER, registry).model, 'g657a1-drop-4');
  // Three strands still fit the smallest rung that carries them.
  assert.strictEqual(engine.design.cableForSpan(3, 150, AFTER, registry).model, 'g657a1-drop-4');
  // An eight-fibre span is unchanged: this row does not steal a span it cannot carry.
  assert.strictEqual(engine.design.cableForSpan(8, 150, AFTER, registry).model, 'g657a1-drop-8');
});

test('past 300 m the class rule sends the span to the 12-fibre floor, not to this row', function () {
  assert.strictEqual(engine.design.DROP_CABLE_MAX_M, 300);
  assert.strictEqual(engine.design.cableForSpan(4, 300, AFTER, registry).model, 'g657a1-drop-4');
  // 301 m: cableForSpan floors every span past the drop limit at twelve fibres (a two-fibre run
  // between buildings is not a drop), so the 12-fibre duct rung answers and the drop row does not.
  assert.strictEqual(engine.design.cableForSpan(4, 301, AFTER, registry).model, 'g652d-loose-12');
});

test('a 4 km drum is what a 150 m drop buys, and the note says so', function () {
  // 150 x 1.03 = 154.5 m of design length; one whole 4,000 m reel; 4,000 - 154.5 = 3,845.5 m spare.
  const bom = engine.length.billOfMaterials({ nodes: [], spans: [
    { id: 's1', from: 'n1', to: 'n2', cable: 'g657a1-drop-4', lengthM: 150 }
  ] }, registry, {});
  const row = bom.byCable[0];
  assert.strictEqual(row.designM, 154.5);
  assert.strictEqual(row.drums, 1);
  assert.strictEqual(row.purchaseM, 4000);
  assert.strictEqual(row.spareM, 3845.5);
});

test('named beside the A2 four-fibre drop, this row wins on model id', function () {
  // cableFor breaks a tie on fibre count on model id, and g657a1- sorts before g657a2-. That is
  // the documented trap: name one of them, not both, unless the A1 glass is the point.
  assert.strictEqual(
    engine.design.cableForSpan(4, 150, ['g657a2-drop-4', 'g657a1-drop-4'], registry).model,
    'g657a1-drop-4');
  assert.strictEqual(engine.design.cableForSpan(4, 150, ['g657a2-drop-4'], registry).model,
    'g657a2-drop-4');
});
