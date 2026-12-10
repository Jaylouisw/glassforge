'use strict';
// Two drop rungs the catalogue did not have: a DIRECT-BURIED drop. Every drop row it carried was
// aerial - g657a2-drop-* is a flat all-dielectric drop that hangs from a clamp and is not
// self-supporting, g657a2-fig8-drop-* is the self-supporting one - and neither is rated for direct
// burial (no armouring, no toning conductor, so a buried length is unlocatable and outside the
// cable's rating). The only row a buried drop could name was g652d-armoured-12: twelve fibres of
// armoured duct cable to light one house.
// The rows are Corning SST-Drop single-tube toneable, 001EB1-14101A20 and 002EB1-14101A20, whose
// ecatalog Installation Methods block reads "Direct Buried, Duct, Drop". This suite is the driven
// evidence for their notes: what the ladder picks, what the default ladder still picks, and what the
// BOM bills on a 610 m contractor putup.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// A ladder that stocks a buried drop: the armoured duct row as the over-length answer, then the two
// buried rungs. Order is preference among equals, which is the documented `cableFor` rule.
const BURIED = ['g652d-armoured-12', 'g652d-toneable-drop-2', 'g652d-toneable-drop-1'];

test('the catalogue carries a 1F and a 2F direct-buried drop', function () {
  const one = registry.get('cable', 'g652d-toneable-drop-1');
  const two = registry.get('cable', 'g652d-toneable-drop-2');
  assert.strictEqual(one.fiberCount, 1);
  assert.strictEqual(two.fiberCount, 2);
  // One 3 mm gel-filled buffer tube per row on the sheet, so the tube carries the whole count.
  assert.strictEqual(one.fibersPerTube, 1);
  assert.strictEqual(two.fibersPerTube, 2);
  assert.strictEqual(one.construction, 'loose-tube');
  assert.strictEqual(one.fiberStandard, 'G.652.D');
  assert.deepStrictEqual(one.use, ['drop']);
  assert.deepStrictEqual(two.use, ['drop']);
  // The sheet publishes MAXIMUM 0.40 / 0.40 / 0.30 at 1310 / 1383 / 1550 and no 1490 figure; the rows
  // carry the family typical row with 1490 interpolated, exactly as g652d-adss-* and g657a2-drop-4 do.
  assert.deepStrictEqual(one.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
  assert.deepStrictEqual(two.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
  // 609.6 m (2,000 ft) contractor packaging, entered as whole metres - and entered at all, because a
  // drop with no drumM falls back to the engine 2,000 m default and bills a reel nobody ships.
  assert.strictEqual(one.drumM, 610, 'the 1F row bills a drum: ' + one.drumM);
  assert.strictEqual(two.drumM, 610, 'the 2F row bills a drum: ' + two.drumM);
  assert.ok(one.sourceUrl.indexOf('001EB1-14101A20') !== -1, one.sourceUrl);
  assert.ok(two.sourceUrl.indexOf('002EB1-14101A20') !== -1, two.sourceUrl);
});

test('a ladder that stocks the buried rung answers it, and the default ladder does not', function () {
  // 60 m is a drop, well under DROP_CABLE_MAX_M (300), so the fan-out rule takes the smallest rung
  // that carries the fibres: 2 fibres is this row, not the 12-fibre armoured cable beside it.
  assert.strictEqual(engine.design.cableForSpan(2, 60, BURIED, registry).model, 'g652d-toneable-drop-2');
  assert.strictEqual(engine.design.cableForSpan(1, 60, BURIED, registry).model, 'g652d-toneable-drop-1');
  // Pinned, not hidden: DEFAULT_LADDER names no buried rung, so a default-ladder 2F drop still buys
  // the AERIAL flat drop. Adding either row to the default is a design-ranking decision (the same
  // open question as g657a2-drop-4, gh#155), and this assertion makes it a visible change.
  assert.strictEqual(engine.design.cableForSpan(2, 60, engine.design.DEFAULT_LADDER, registry).model, 'g657a2-drop-2');
  assert.strictEqual(engine.design.cableForSpan(1, 60, engine.design.DEFAULT_LADDER, registry).model, 'g657a2-drop-1');
  assert.strictEqual(engine.design.DEFAULT_LADDER.indexOf('g652d-toneable-drop-2'), -1, 'not a default rung');
  // Over 300 m the fan-out rule fires and buys the 12-fibre floor whatever the drop ladder stocks:
  // 2 fibres over 320 m is not a fire-and-forget drop.
  assert.strictEqual(engine.design.cableForSpan(2, 320, BURIED, registry).model, 'g652d-armoured-12');
});

test('a 40 m buried drop bills one 610 m contractor reel, not a 2 km default drum', function () {
  // 40 m x 1.03 overlength = 41.2 m of design length; one 610 m reel covers it with 568.8 m spare.
  // With no drumM the same drop bills the engine 2,000 m default: 2,000 m purchased, 1,958.8 spare.
  const buy = engine.length.cableToBuy({ routeM: 40, drumM: registry.get('cable', 'g652d-toneable-drop-2').drumM });
  assert.strictEqual(buy.designM, 41.2);
  assert.strictEqual(buy.drums, 1);
  assert.strictEqual(buy.drums * buy.drumM, 610);
  assert.strictEqual(buy.spareM, 568.8);
  // The figure itself is nearly irrelevant at a drop length, which is the honest reason the row is
  // about the BOM and the acceptance test rather than a verdict: 260 m at 0.35 dB/km is 0.091 dB.
  const fibreDb = 0.26 * 0.35;
  assert.ok(Math.abs(fibreDb - 0.091) < 1e-9, '260 m at 0.35 dB/km is ' + fibreDb + ' dB');
});

done();
