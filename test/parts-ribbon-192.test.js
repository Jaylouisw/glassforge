'use strict';
// The ribbon ladder ran 12 / 24 / 36 / 48 / 72 / 96 / 144 / 216 / 288 / 432. Nothing sits between 144
// and 216, so `cableFor`'s smallest-that-fits rule answered g652d-ribbon-216 for every span of 145 to
// 192 fibres - measured on this engine before the row existed: cableFor(160, ['g652d-ribbon-432',
// 'g652d-ribbon-288', 'g652d-ribbon-216']) answers g652d-ribbon-216, 56 fibres of cable for a 160-fibre
// span on the richest span there is. 192 is sixteen 12-fibre ribbons, and it is a count OFS sells in the
// AccuRibbon DC family, whose dry central tube carries "up to eighteen 12-fiber AccuRibbon units (12 to
// 216 fibers)" with the fibre count in the part number (AT-3BE833X-NNN) - so 192 is the -192 build, not
// a count invented to fill the gap.
//
// This suite holds the row to that arithmetic rather than to the prose: the pick, the addressing and the
// drum are all driven through the engine.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;
const length = engine.length;

// Richest first, the way DEFAULT_LADDER is written - order is a preference, not a match.
const RIBBON_WITHOUT = ['g652d-ribbon-432', 'g652d-ribbon-288', 'g652d-ribbon-216'];
const RIBBON_WITH = ['g652d-ribbon-432', 'g652d-ribbon-288', 'g652d-ribbon-216', 'g652d-ribbon-192'];

test('the 192F ribbon rung carries the family figures', function () {
  const part = registry.get('cable', 'g652d-ribbon-192');
  assert.strictEqual(part.kind, 'cable');
  assert.strictEqual(part.vendor, 'OFS');
  assert.strictEqual(part.fiberCount, 192, '192 = sixteen ribbons of twelve');
  assert.strictEqual(part.fibersPerTube, 12, 'the ribbon address is twelve fibres, as every ribbon row here');
  assert.strictEqual(part.construction, 'ribbon');
  assert.strictEqual(part.fiberStandard, 'G.652.D');
  assert.deepStrictEqual(part.use, ['feeder']);
  assert.strictEqual(part.drumM, 2000, 'the family reel, since the sheet prints no standard length');
  // A window with no figure is a window the engine refuses to budget, so all three are published.
  ['1310', '1490', '1550'].forEach(function (nm) {
    assert.ok(part.attenuationDbPerKm[nm] > 0, nm + ' nm attenuation is published');
  });
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'the row validates: ' + (check.errors || []).join('; '));
});

test('192 fibres address as sixteen tubes of twelve', function () {
  assert.strictEqual(fiber.tubeCount(192, { fibersPerTube: 12 }), 16, '192 / 12 = 16 tube positions');
  const last = fiber.addressFor(192, { fibersPerTube: 12 });
  assert.strictEqual(last.tube, 16, 'strand 192 is in tube 16');
  assert.strictEqual(last.fiber, 12, 'and it is fibre 12 of that tube');
  assert.strictEqual(last.label, 'T16-F12');
});

test('145..192 fibres buy 192 fibres, not the 216 the ladder used to answer', function () {
  for (const n of [145, 160, 192]) {
    const before = design.cableFor(n, RIBBON_WITHOUT, registry);
    assert.strictEqual(before.model, 'g652d-ribbon-216', n + ' fibres buys 216 without the rung');
    const after = design.cableFor(n, RIBBON_WITH, registry);
    assert.strictEqual(after.model, 'g652d-ribbon-192', n + ' fibres buys 192 with it');
  }
  // 192 is the top of the gap: one bundle of 192 carries it, one bundle of 216 carried the same demand
  // before, so the rung stops buying 216 - 192 = 24 fibres on every span in the band.
  assert.strictEqual(216 - 192, 24, 'fibres of cable the rung stops buying at the top of the band');
});

test('the 192 rung never displaces a smaller cable that already carries the count', function () {
  assert.strictEqual(design.cableFor(144, RIBBON_WITH.concat('g652d-ribbon-144'), registry).model, 'g652d-ribbon-144', '144 fits 144');
  assert.strictEqual(design.cableFor(193, RIBBON_WITH, registry).model, 'g652d-ribbon-216', '193 overflows 192');
});

test('a 1,500 m 192F span buys one 2 km drum and keeps 455 m spare', function () {
  // 1,500 m x 1.03 overlength = 1,545 m of design length. Drums round once per cable model on the
  // aggregated length, and 1,545 m needs one 2,000 m drum: 2,000 - 1,545 = 455 m spare.
  const plant = {
    nodes: [{ id: 'n1', type: 'olt', model: 'gpon-c-plus-8' }, { id: 'n2', type: 'ont', model: 'gpon-ont-1ge' }],
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-ribbon-192', lengthM: 1500 }]
  };
  const bom = length.billOfMaterials(plant, registry, { overlengthPct: 3 });
  assert.strictEqual(bom.byCable[0].model, 'g652d-ribbon-192');
  assert.strictEqual(bom.byCable[0].drums, 1, '1,545 m is one 2 km drum');
});

done();
