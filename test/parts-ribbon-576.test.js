'use strict';
// 433..576 fibres had no cable. `cableFor` answers with the LARGEST rung when nothing in the ladder
// carries the count, so a 500-fibre span was billed as 2 x g652d-ribbon-432 and a link leg of the same
// count was refused by name. 576 is the next count Corning's SST-UltraRibbon sheet publishes (288,
// 360, 432, 576, 720, 864) and the largest one a closure in this catalogue can joint:
// fosc-450d6-inline-576 is rated 576 splices in its SM12 tray stack (gh#812, landed 2026-12-09), so a
// two-way joint of two 576F cables fills that box exactly, while 720 and 864 would need a tray stack no
// row here carries. That is the same rule g652d-ribbon-432 records - a rung above what a box can splice
// is a product nobody can terminate - read one count higher.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const link = engine.link;
const length = engine.length;
const fiber = engine.fiber;

const MODEL = 'g652d-ribbon-576';
const LADDER = [MODEL, 'g652d-ribbon-432', 'g652d-ribbon-288', 'g652d-loose-144'];

test('the catalogue carries a 576-fibre ribbon that cableFor picks for 433..576 fibres', function () {
  const part = registry.get('cable', MODEL);
  assert.strictEqual(part.fiberCount, 576, 'the rung carries 576 fibres');
  assert.strictEqual(part.construction, 'ribbon', 'it is a ribbon, not a loose tube');
  // One buffer tube of 24-fibre ribbons that separate by hand into 12s: 576 / 24 = 24 ribbons,
  // 576 / 12 = 48 tray positions, which is the address the splice sheet uses.
  assert.strictEqual(part.fibersPerTube, 12, 'a 576F ribbon addresses twelve fibres per tube');
  assert.strictEqual(fiber.tubeCount(576, part), 48, '576 / 12 = 48 tubes');
  assert.strictEqual(fiber.addressFor(576, part).label, 'T48-F12', 'the last strand is addressed, not inferred');
  assert.deepStrictEqual(part.use, ['feeder'], 'feeder only: a 576 is never a drop');
  // 0.35 is the sheet's maximum for performance option 00, 0.21 is the catalogue's typical at 1550,
  // 0.22 at 1490 is the interpolation every sibling ribbon row carries (no sheet publishes 1490).
  assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
  assert.strictEqual(part.drumM, 2000, '2 km put-up, flagged in notes as a put-up and not a sheet figure');
  assert.ok(part.sourceUrl.indexOf('0096_NAFTA_AEN') !== -1, part.sourceUrl);
  assert.ok(/replace/i.test(part.notes), 'notes carry the replacement caveat');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, MODEL + ' validates: ' + check.errors.join('; '));
  for (const n of [433, 500, 576]) {
    assert.strictEqual(design.cableForSpan(n, 1200, LADDER, registry).model, MODEL, n + ' fibres');
  }
});

test('the 576 rung never displaces the 432 for a count that fits the smaller cable', function () {
  // Same smallest-that-fits rule g652d-ribbon-432 is held to one size down.
  assert.strictEqual(design.cableForSpan(432, 1200, LADDER, registry).model, 'g652d-ribbon-432', '432 fibres, full');
  assert.strictEqual(design.cableForSpan(289, 1200, LADDER, registry).model, 'g652d-ribbon-432', '289 fibres');
  assert.strictEqual(design.cableForSpan(200, 1200, LADDER, registry).model, 'g652d-ribbon-288', '200 fibres');
});

test('a 500-fibre link leg refused on the 432 is designed on this row', function () {
  const A = { lat: 51.5, lon: -0.1 };
  const B = { lat: 51.51, lon: -0.1 };
  const opts = { sites: { a: A, b: B }, optics: { a: 'sfp-plus-10g-lr-10km', b: 'sfp-plus-10g-lr-10km' } };
  let refusal = null;
  try {
    link.design(Object.assign({}, opts, { fibres: 500, cable: 'g652d-ribbon-432' }), registry);
  } catch (e) {
    refusal = e;
  }
  assert.ok(refusal, '500 fibres on a 432-fibre leg is refused, not billed short');
  assert.ok(String(refusal.message).indexOf('cables that carry 500 fibres: ' + MODEL) !== -1,
    'the refusal names this row as the way out: ' + refusal.message);
  const built = link.design(Object.assign({}, opts, { fibres: 500, cable: MODEL }), registry);
  assert.strictEqual(built.legs[0].cable, MODEL, 'the same leg on the 576F cable is designed');
  // And the boundary is a fit, not a guess: 577 fibres is past this cable too.
  let over = null;
  try {
    link.design(Object.assign({}, opts, { fibres: 577, cable: MODEL }), registry);
  } catch (e) {
    over = e;
  }
  assert.ok(over && String(over.message).indexOf('no cable in the catalogue carries 577 fibres') !== -1,
    '577 fibres has no cable: ' + (over && over.message));
});

test('a 500-fibre span is one 576F drum where two 432s bought four kilometres', function () {
  function bom(model, bundles) {
    const plant = {
      nodes: [{ id: 'n1', type: 'olt', model: 'gpon-c-plus-8' }, { id: 'n2', type: 'ont', model: 'gpon-ont-1ge' }],
      spans: [{ id: 's1', from: 'n1', to: 'n2', cable: model, lengthM: 1200, bundles: bundles }]
    };
    return length.billOfMaterials(plant, registry).byCable[0];
  }
  // 1,200 m x 1.03 = 1,236 m of design length; bundles = ceil(500 / fiberCount) is the builder's
  // arithmetic (design.js), pinned by the two `bundles` values here rather than recomputed.
  const bundled = bom('g652d-ribbon-432', 2);
  assert.strictEqual(bundled.drums, 2, '2 x 1,236 m rounds to two 2 km drums');
  assert.strictEqual(bundled.purchaseM, 4000, '2 drums x 2,000 m');
  assert.strictEqual(bundled.purchaseM * bundled.fiberCount, 1728000, '4,000 m x 432 fibres bought');
  const one = bom(MODEL, 1);
  assert.strictEqual(one.drums, 1, '1,236 m is one 2 km drum');
  assert.strictEqual(one.purchaseM * one.fiberCount, 1152000, '2,000 m x 576 fibres bought');
  // 1,728,000 - 1,152,000 = 576,000 fibre-metres, and one cable pull instead of two.
  assert.strictEqual(bundled.purchaseM * bundled.fiberCount - one.purchaseM * one.fiberCount, 576000,
    'the 576 rung saves 576,000 fibre-metres on a 500-fibre 1.2 km span');
});

test('576 is the jointable ceiling: no closure in this catalogue splices 720', function () {
  // The row stops at 576 because a box can joint it - the FOSC 450 D6 at exactly 576 splices - and the
  // sheet's next counts (720, 864) have no box. If a closure above 576 lands, this is the assertion
  // that has to be revisited with a new rung, not deleted.
  const d6 = registry.get('closure', 'fosc-450d6-inline-576');
  assert.strictEqual(d6.spliceCapacity, 576, 'the D6 carries 576 splices, so a 576F two-way joint fills it');
  const max = registry.all('closure').reduce(function (n, c) { return Math.max(n, c.spliceCapacity || 0); }, 0);
  assert.strictEqual(max, 576, 'the largest splice capacity in the catalogue is the D6 at 576');
});

done();
