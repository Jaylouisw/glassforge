'use strict';
// Two drop rungs the catalogue did not have: an ARMOURED drop. Buried drops exist - g652d-toneable-drop-1
// and -2 are the Corning SST-Drop single-tube rows with a 24 AWG toning conductor, and g657a2-drop-* is
// the aerial flat dielectric - but none of them is armoured, so a drop that has to survive rock, rubble,
// a rodent run or a pull through a duct had one product below twelve fibres: g652d-armoured-12.
// The rows are STL Armor Lite, 2F & 4F G.657.A2 tight-buffered double-jacket single-armoured cable,
// product specification dated 01/10/2023. This suite is the driven evidence for their notes.
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const cableClass = require('../engine/cable-class');

const registry = engine.createRegistry();

// An armoured ladder as a buried-drop caller would stock it: the 12-fibre duct rung as the over-length
// answer, then the two armoured drops. Order is preference among equals, the documented `cableFor` rule.
const LADDER = ['g652d-armoured-12', 'g657a2-armoured-drop-4', 'g657a2-armoured-drop-2'];

test('the catalogue carries a 2F and a 4F armoured direct-buried drop', function () {
  const two = registry.get('cable', 'g657a2-armoured-drop-2');
  const four = registry.get('cable', 'g657a2-armoured-drop-4');
  assert.strictEqual(two.kind, 'cable');
  assert.strictEqual(two.vendor, 'STL');
  assert.strictEqual(two.fiberCount, 2);
  assert.strictEqual(four.fiberCount, 4);
  // 900 um tight buffers, one per fibre: a two-fibre build is one tube of two, a four-fibre one of four.
  assert.strictEqual(two.construction, 'tight-buffer');
  assert.strictEqual(two.fibersPerTube, 2);
  assert.strictEqual(four.fibersPerTube, 4);
  assert.strictEqual(two.fiberStandard, 'G.657.A2');
  // Indoor/outdoor: LSZH inner sheath, PE outer - the sheet's own feature list says so.
  assert.deepStrictEqual(two.use, ['drop', 'indoor']);
  assert.strictEqual(cableClass.isDropCable(two), true, 'engine/cable-class.ts reads `use`');
  assert.strictEqual(cableClass.isDropCable(four), true);
  // The sheet publishes MAXIMUM 0.40 / 0.30 at 1310 / 1550 and no 1490 figure; both rows carry the
  // family typical row with 1490 interpolated, exactly as the SST-Drop buried rows do against their
  // own 0.40 / 0.40 / 0.30 maximum.
  assert.deepStrictEqual(two.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
  assert.deepStrictEqual(four.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
  // 2 km +/-5% wooden drums: the reel the sheet ships, entered as whole metres.
  assert.strictEqual(two.drumM, 2000);
  assert.strictEqual(four.drumM, 2000);
  assert.ok(two.sourceUrl.indexOf('ArmorLite-TightBuffer-Indoor_Outdoor-2F-4F-OFC.pdf') !== -1, two.sourceUrl);
});

test('a ladder that stocks the armoured drop answers it at or below 300 m, and only there', function () {
  // 60 m is a drop, well under DROP_CABLE_MAX_M (300), so the fan-out rule takes the smallest rung
  // that carries the fibres: 1 and 2 fibres are the 2F row, 3 and 4 the 4F row.
  assert.strictEqual(engine.design.cableForSpan(1, 60, LADDER, registry).model, 'g657a2-armoured-drop-2');
  assert.strictEqual(engine.design.cableForSpan(2, 60, LADDER, registry).model, 'g657a2-armoured-drop-2');
  assert.strictEqual(engine.design.cableForSpan(3, 60, LADDER, registry).model, 'g657a2-armoured-drop-4');
  assert.strictEqual(engine.design.cableForSpan(4, 60, LADDER, registry).model, 'g657a2-armoured-drop-4');
  // Above four strands the drop rungs cannot carry the span and it is the 12-fibre duct cable, unchanged.
  assert.strictEqual(engine.design.cableForSpan(6, 60, LADDER, registry).model, 'g652d-armoured-12');
  // The limit is inclusive: 300 m is still a drop, 301 m is a cable run and the class rule sends it to
  // the 12-fibre floor (engine/cable-class.ts DROP_CABLE_MAX_M).
  assert.strictEqual(engine.design.DROP_CABLE_MAX_M, 300);
  assert.strictEqual(engine.design.cableForSpan(2, 300, LADDER, registry).model, 'g657a2-armoured-drop-2');
  assert.strictEqual(engine.design.cableForSpan(2, 301, LADDER, registry).model, 'g652d-armoured-12');
});

test('the default ladder still buys the aerial drop, so no design is re-ranked', function () {
  // Pinned, not hidden: DEFAULT_LADDER names no armoured drop, so a default-ladder 2F short span still
  // buys the aerial flat drop. Stocking a buried rung by default is a design-ranking decision (the same
  // open question as gh#155 for g657a2-drop-4), and this assertion makes it a visible change.
  assert.strictEqual(engine.design.DEFAULT_LADDER.indexOf('g657a2-armoured-drop-2'), -1, 'not a default rung');
  assert.strictEqual(engine.design.DEFAULT_LADDER.indexOf('g657a2-armoured-drop-4'), -1, 'not a default rung');
  assert.strictEqual(engine.design.cableForSpan(2, 60, engine.design.DEFAULT_LADDER, registry).model, 'g657a2-drop-2');
  // And the problem these rows exist for: on the default ladder a buried-length 2F span is 12 fibres of
  // loose-tube - a product nobody pulls to one house - because no armoured drop rung is stocked.
  assert.strictEqual(engine.design.cableForSpan(2, 301, engine.design.DEFAULT_LADDER, registry).model, 'g652d-loose-12');
});

test('a 40 m armoured drop bills one 2 km reel', function () {
  // 40 m x 1.03 overlength = 41.2 m of design length; one 2,000 m reel covers it with 1,958.8 m spare.
  const buy = engine.length.cableToBuy({
    routeM: 40,
    drumM: registry.get('cable', 'g657a2-armoured-drop-2').drumM
  });
  assert.strictEqual(buy.designM, 41.2);
  assert.strictEqual(buy.drums, 1);
  assert.strictEqual(buy.purchaseM, 2000);
  assert.strictEqual(buy.spareM, 1958.8);
  // The fibre figure is nearly irrelevant at a drop length, which is why the row is about the BOM and
  // the class rule rather than a verdict: 260 m at 0.35 dB/km is 0.091 dB.
  const fibreDb = 0.26 * 0.35;
  assert.ok(Math.abs(fibreDb - 0.091) < 1e-9, '260 m at 0.35 dB/km is ' + fibreDb + ' dB');
});

done();
