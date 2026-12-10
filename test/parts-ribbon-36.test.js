'use strict';
// The ribbon family stocked 12, 24, 48, 72, 96, 144, 216, 288 and 432 fibres and nothing between 24
// and 48, so cableFor answered with the SMALLEST cable that fits one rung too high:
//
//   25 strands over 600 m -> g652d-ribbon-48  (12 to 23 fibres duplicated the length of the run)
//   30 strands over 600 m -> g652d-ribbon-48
//   36 strands over 600 m -> g652d-ribbon-48
//
// 36 is a stocked Corning SST-Ribbon count (three 12-fibre ribbons in one tube), so this suite is the
// driven evidence for g652d-ribbon-36's note, not a second reading of its prose.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;
const budget = engine.budget;

// A ribbon ladder as a ribbon-only caller would stock it before this row, and with it.
const BEFORE = ['g652d-ribbon-432', 'g652d-ribbon-288', 'g652d-ribbon-216', 'g652d-ribbon-144',
  'g652d-ribbon-96', 'g652d-ribbon-72', 'g652d-ribbon-48', 'g652d-ribbon-24', 'g652d-ribbon-12'];
const LADDER = ['g652d-ribbon-432', 'g652d-ribbon-288', 'g652d-ribbon-216', 'g652d-ribbon-144',
  'g652d-ribbon-96', 'g652d-ribbon-72', 'g652d-ribbon-48', 'g652d-ribbon-36', 'g652d-ribbon-24',
  'g652d-ribbon-12'];

test('the ribbon 36 F row is three 12-fibre ribbons in one tube', function () {
  // Corning 036EC4-14100D53 (spec 036EC4-14100D53_NAFTA_AEN, rev 2026-11-23): one buffer tube,
  // ribbons per tube 3, fibres per ribbon 12, 10.4 mm, 83 kg/km, maxima 0.35 / 0.35 / 0.25 dB/km at
  // 1310 / 1383 / 1550 nm, ITU-T G.652.D.
  const part = registry.get('cable', 'g652d-ribbon-36');
  assert.strictEqual(part.fiberCount, 36, 'fibre count');
  assert.strictEqual(part.fibersPerTube, 12, '12 fibres a ribbon, three ribbons a tube');
  assert.strictEqual(part.construction, 'ribbon', 'construction');
  assert.strictEqual(part.fiberStandard, 'G.652.D', 'fibre standard');
  assert.deepStrictEqual(part.use, ['feeder', 'distribution'], 'feeder and distribution, never drop');
  assert.strictEqual(part.vendor, 'Corning', 'vendor');
  // The sheet publishes MAXIMA (0.35 / 0.35 / 0.25); the row charges the catalogue's typical
  // installed row so a ribbon trench budgets like the loose-tube and armoured rows at 36 F.
  // 1310 x 1 km = 0.35 dB, 1550 x 1 km = 0.21 dB.
  assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 },
    'attenuation row');
  assert.strictEqual(fiber.tubeCount(36, part), 3, '36 fibres / 12 a ribbon = 3 bundles');
  assert.ok(/036EC4-14100D53/.test(part.sourceUrl), 'cites its own Corning part number: ' + part.sourceUrl);
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'validates: ' + check.errors.join('; '));
});

test('a 25-36 strand ribbon span takes the 36 F rung, a 37th strand still takes the 48', function () {
  // 600 m is far over DROP_CABLE_MAX_M (300), so the distribution rule applies - not the 12-fibre
  // floor - and the smallest rung that carries the count answers.
  [[25, 48], [30, 48], [36, 48]].forEach(function (c) {
    const got = design.cableForSpan(c[0], 600, BEFORE, registry).model;
    assert.strictEqual(got, 'g652d-ribbon-' + c[1], c[0] + ' strands on the old ladder bought ' + got);
  });
  [25, 31, 36].forEach(function (n) {
    assert.strictEqual(design.cableForSpan(n, 600, LADDER, registry).model, 'g652d-ribbon-36',
      n + ' strands fit three ribbons');
  });
  // Arithmetic, not a preference: 37 strands do not fit 36, and 48 answers 37 to 48.
  assert.strictEqual(design.cableForSpan(37, 600, LADDER, registry).model, 'g652d-ribbon-48');
  assert.strictEqual(design.cableForSpan(48, 600, LADDER, registry).model, 'g652d-ribbon-48');
});

test('the new rung does not hijack the 24 below it or the 48 above it', function () {
  assert.strictEqual(design.cableForSpan(12, 600, LADDER, registry).model, 'g652d-ribbon-12');
  assert.strictEqual(design.cableForSpan(24, 600, LADDER, registry).model, 'g652d-ribbon-24');
  assert.strictEqual(design.cableForSpan(13, 600, LADDER, registry).model, 'g652d-ribbon-24',
    '13 strands do not fit one rung of twelve');
});

test('a 60-fibre ribbon is not stocked, so 50-60 strands still answer the 72', function () {
  // Neither Corning's SST-Ribbon ordering table nor Lightera/Prysmian's AccuRibbon table stocks a
  // 60-fibre ribbon; the ladder keeps its 48 -> 72 jump rather than buying a stack nobody sells.
  assert.strictEqual(registry.has('cable', 'g652d-ribbon-60'), false, 'no 60 F ribbon row');
  assert.strictEqual(design.cableForSpan(60, 600, LADDER, registry).model, 'g652d-ribbon-72');
});

test('the three ribbons are addressed as three bundles of twelve', function () {
  // engine/network.js hands the tracer this cable's fibersPerTube, so strand 25 is the third
  // ribbon's blue fibre, not a 25th colour that does not exist.
  const part = registry.get('cable', 'g652d-ribbon-36');
  assert.strictEqual(fiber.addressFor(1, part).label, 'T01-F01');
  assert.strictEqual(fiber.addressFor(12, part).label, 'T01-F12');
  assert.strictEqual(fiber.addressFor(25, part).label, 'T03-F01');
  assert.strictEqual(fiber.addressFor(36, part).label, 'T03-F12');
});

test('the 1383 nm water-peak window the sheet publishes is still refused', function () {
  const part = registry.get('cable', 'g652d-ribbon-36');
  assert.strictEqual(budget.cableAttenuation(part, 1310), 0.35, '1310 nm is 0.35 dB/km');
  assert.strictEqual(budget.cableAttenuation(part, 1550), 0.21, '1550 nm is 0.21 dB/km');
  assert.throws(function () { budget.cableAttenuation(part, 1383); },
    /publishes no attenuation at 1383 nm/, '1383 nm is refused, not defaulted');
});

done();
