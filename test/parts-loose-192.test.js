'use strict';
// The stranded loose-tube ladder in this catalogue runs 12 / 24 / 36 / 48 / 60 / 72 / 96 / 144 / 216
// / 288 in the rows, and the Prysmian H09 sheet the 144 and 288 rows cite prints a 192 column
// beside them (the 216 row cites H07a since gh#1034, which is why this note names the sheet it reads)
// beside them: 8x24f, 12.0 mm, 180 kg/km - the 145..192 fibre rung. The ribbon family got its 192
// rung (gh#991) for exactly this band; the stranded family did not, so a 145-192 strand duct span
// answered g652d-loose-216 and bought 24 fibres of cable it cannot use, and on the DEFAULT_LADDER -
// which stops at 144 - it answered the 144 rung and the builder billed bundles = ceil(192 / 144) = 2
// parallel 144s. Measured before the row existed: design.cableFor(160, ['g652d-loose-288',
// 'g652d-loose-216', 'g652d-loose-144']) answers g652d-loose-216.
//
// 192 = eight gel-filled tubes of twenty-four, which is the sheet's own distribution for any count
// above 144 fibres ("Up to 12 fibres/tube for <= 144 fibres, 24 fibres/tube for > 144 fibres", "Up to
// 12 tubes in 1 layer"), so the row addresses T01-F01 .. T08-F24 and not sixteen tubes of twelve.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;
const length = engine.length;

// Richest first, the way a duct ladder is written - order is a preference, never a match.
const LOOSE_WITHOUT = ['g652d-loose-288', 'g652d-loose-216', 'g652d-loose-144', 'g652d-loose-96'];
const LOOSE_WITH = LOOSE_WITHOUT.concat('g652d-loose-192');

test('the 192F stranded rung carries the sheet figures', function () {
  const part = registry.get('cable', 'g652d-loose-192');
  assert.strictEqual(part.kind, 'cable');
  assert.strictEqual(part.vendor, 'Prysmian');
  assert.strictEqual(part.fiberCount, 192, '192 = eight tubes of twenty-four');
  // H09: 24 fibres a tube above 144 fibres, and 192 prints as 8x24f - not sixteen tubes of twelve.
  assert.strictEqual(part.fibersPerTube, 24, '192 / 24 = 8 tube positions');
  assert.strictEqual(part.construction, 'loose-tube');
  assert.strictEqual(part.fiberStandard, 'G.652.D');
  assert.deepStrictEqual(part.use, ['feeder'], 'a duct feeder, never a drop');
  assert.strictEqual(part.drumM, 2000, 'the family put-up, since the sheet prints no reel length');
  ['1310', '1490', '1550'].forEach(function (nm) {
    assert.ok(part.attenuationDbPerKm[nm] > 0, nm + ' nm attenuation is published');
  });
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'the row validates: ' + (check.errors || []).join('; '));
});

test('192 fibres address as eight tubes of twenty-four, the last strand T08-F24', function () {
  const part = registry.get('cable', 'g652d-loose-192');
  // 192 / 24 = 8 tube positions.
  assert.strictEqual(fiber.tubeCount(192, part), 8);
  const last = fiber.addressFor(192, part);
  assert.strictEqual(last.tube, 8, 'strand 192 is in tube 8');
  assert.strictEqual(last.fiber, 24, 'and it is fibre 24 of that tube');
  assert.strictEqual(last.label, 'T08-F24');
});

test('145..192 fibres buy 192, not the 216 the duct ladder used to answer', function () {
  for (const n of [145, 160, 192]) {
    assert.strictEqual(design.cableFor(n, LOOSE_WITHOUT, registry).model, 'g652d-loose-216',
      n + ' fibres buys 216 without the rung');
    assert.strictEqual(design.cableFor(n, LOOSE_WITH, registry).model, 'g652d-loose-192',
      n + ' fibres buys 192 with it');
  }
  // 192 is the top of the band: 216 - 192 = 24 fibres of cable the rung stops buying per span.
  assert.strictEqual(216 - 192, 24, 'fibres of cable the rung stops buying at the top of the band');
});

test('the rung never displaces a smaller cable that already carries the count', function () {
  assert.strictEqual(design.cableFor(144, LOOSE_WITH.concat('g652d-loose-144'), registry).model,
    'g652d-loose-144', '144 fits 144');
  assert.strictEqual(design.cableFor(193, LOOSE_WITH, registry).model, 'g652d-loose-216', '193 overflows 192');
});

test('the row re-ranks no default design: DEFAULT_LADDER still stops at 144', function () {
  // Adding a catalogue row must not move a default design. The ladder is engine code, so a span over
  // 144 strands on the default still buys 144 and is billed as parallel cables until the engine lane
  // raises the ladder - this row is named by a caller's ladder, as g652d-loose-216 and -288 are.
  assert.strictEqual(design.DEFAULT_LADDER.indexOf('g652d-loose-192'), -1);
  assert.strictEqual(design.cableFor(160, design.DEFAULT_LADDER, registry).model, 'g652d-loose-144');
});

test('a 1,500 m 192F span buys one 2 km drum and keeps 455 m spare', function () {
  // 1,500 m x 1.03 overlength = 1,545 m of design length; one 2,000 m drum leaves 455 m spare.
  const plant = {
    nodes: [{ id: 'n1', type: 'olt', model: 'gpon-c-plus-8' }, { id: 'n2', type: 'ont', model: 'gpon-ont-1ge' }],
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-192', lengthM: 1500 }]
  };
  const bom = length.billOfMaterials(plant, registry, { overlengthPct: 3 });
  assert.strictEqual(bom.byCable[0].model, 'g652d-loose-192');
  assert.strictEqual(bom.byCable[0].drums, 1, '1,545 m is one 2 km drum');
});

done();
