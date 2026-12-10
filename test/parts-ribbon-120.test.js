'use strict';
// The ribbon ladder is 12 / 24 / 36 / 48 / 72 / 96 / 120 / 144 / 192 / 216 / 288 / 432 / 576. Until
// the 120 rung existed, cableFor's smallest-that-fits rule answered g652d-ribbon-144 for the whole
// 97-120 fibre band - 24 fibres of glass on every span in it that no design lights, charged to the
// candidate that carries it because fibre-metres is auto-design's default objective. 120 is a stocked
// count, not a number invented to fill the hole: Lightera's AccuRibbon DC ordering field reads
// "Fiber Count = 24, 48, 72, 96, 120, 144, 216, 288, 432, 864", and its specification table puts 120
// and 144 in one column.
//
// This suite holds the row to that arithmetic through the engine, not through the prose: the pick,
// the addressing and the drums.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;
const length = engine.length;

// Richest first, the way DEFAULT_LADDER is written - order is a preference, not a match.
const RIBBON_WITHOUT = ['g652d-ribbon-432', 'g652d-ribbon-288', 'g652d-ribbon-216', 'g652d-ribbon-144', 'g652d-ribbon-96'];
const RIBBON_WITH = RIBBON_WITHOUT.concat(['g652d-ribbon-120']);

test('the 120F ribbon rung carries the family figures', function () {
  const part = registry.get('cable', 'g652d-ribbon-120');
  assert.strictEqual(part.fiberCount, 120, 'ten 12-fibre AccuRibbon units');
  assert.strictEqual(part.fibersPerTube, 12, 'one ribbon per tube position, as g652d-ribbon-144 assumes');
  assert.strictEqual(part.construction, 'ribbon');
  assert.strictEqual(part.drumM, 2000, '2 km is the family floor');
  assert.deepStrictEqual(part.use, ['feeder'], 'a 97-120 strand span is a trunk, not a drop');
  ['1270', '1310', '1330', '1490', '1550'].forEach(function (nm) {
    assert.ok(part.attenuationDbPerKm[nm] > 0, nm + ' nm attenuation is published');
  });
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
});

test('120 fibres address as ten bundles of twelve, ending T10-F12', function () {
  assert.strictEqual(fiber.tubeCount(120, { fibersPerTube: 12 }), 10, '120 / 12 = 10 tubes');
  const last = fiber.addressFor(120, { fibersPerTube: 12 });
  assert.strictEqual(last.label, 'T10-F12', 'the last strand is the tenth ribbon\'s twelfth fibre');
});

test('a 120-fibre span buys 120 fibres, not the 144 the ladder answered without the rung', function () {
  // 120 without the rung: the smallest ribbon that holds it is 144. ceil(120 / 144) = 1 bundle,
  // 1 x 144 = 144 fibres bought, of which 24 are never lit.
  const before = design.cableFor(120, RIBBON_WITHOUT, registry);
  assert.strictEqual(before.model, 'g652d-ribbon-144', '144 is what the band answered before this row');
  // 1,200 m: 144 x 1,200 = 172,800 fibre-metres; 120 x 1,200 = 144,000. The delta is 28,800.
  assert.strictEqual(before.fiberCount * 1200 - 120 * 1200, 28800, '28,800 fibre-metres of glass a 1,200 m span never lights');

  const after = design.cableFor(120, RIBBON_WITH, registry);
  assert.strictEqual(after.model, 'g652d-ribbon-120', 'the smallest cable that fits is now 120');
  assert.strictEqual(after.fiberCount * 1200, 144000, '120 x 1,200 = 144,000 fibre-metres');
});

test('the rung is the 97-120 band only: 96 still buys 96, 121 still buys 144', function () {
  assert.strictEqual(design.cableFor(96, RIBBON_WITH, registry).model, 'g652d-ribbon-96', '96 fits the 96 rung');
  assert.strictEqual(design.cableFor(97, RIBBON_WITH, registry).model, 'g652d-ribbon-120', '97 is the first count the 96 rung cannot hold');
  assert.strictEqual(design.cableFor(121, RIBBON_WITH, registry).model, 'g652d-ribbon-144', '121 outgrows the 120 rung');
});

test('a 1,200 m 120F span buys one 2 km drum and keeps its 764 m spare', function () {
  // 1,200 m x 1.03 overlength = 1,236 m of design length; 2,000 - 1,236 = 764 m spare.
  const plant = {
    name: 'Ribbon 120 rung',
    nodes: [
      { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'cab1', type: 'closure', model: 'ocsh-144-cabinet', name: 'Cabinet' },
      { id: 'ont1', type: 'ont', model: 'gpon-ont-4ge', name: '1 Acacia Ave' }
    ],
    spans: [
      { id: 's1', from: 'olt1', to: 'cab1', cable: 'g652d-ribbon-120', lengthM: 1200, strands: [1] },
      { id: 'd1', from: 'cab1', to: 'ont1', cable: 'g657a2-drop-1', lengthM: 40, strands: [1] }
    ]
  };
  const bom = length.billOfMaterials(plant, registry);
  const row = bom.byCable.filter(function (r) { return r.model === 'g652d-ribbon-120'; })[0];
  assert.ok(row, 'the ribbon cable reaches the BOM');
  assert.strictEqual(row.fiberCount, 120, 'the BOM sells the fibre count of the row it picked');
  assert.strictEqual(row.designM, 1236, 'design metres: 1200 x 1.03 = 1236');
  assert.strictEqual(row.drums, 1, 'one 2000 m drum covers 1236 m');
  assert.strictEqual(row.purchaseM, 2000, 'purchase is one whole drum');
  assert.strictEqual(row.spareM, 764, '2000 - 1236 = 764 m spare');
});

done();
