'use strict';
// The ribbon family starts at 24 fibres, and cableForSpan asks for twelve whenever a span carries
// twelve fibres or fewer over DROP_CABLE_MAX_M (300 m) - the ladder's 12-fibre floor, not a count a
// caller chose. On a ribbon ladder that names the family and no drop product, every such span was
// answered g652d-ribbon-24:
//
//    12 strands over 600 m -> g652d-ribbon-24  (12 fibres duplicated the length of the run)
//     1 strand  over 600 m -> g652d-ribbon-24  (one live fibre in a 12-fibre ribbon)
//
// cableFor answers with the SMALLEST cable that fits, so with no rung below 24 there is nothing
// smaller to answer with - a silent overbuy, not an error a user sees. g652d-ribbon-24's own note
// records the same defect one rung higher. This suite is the driven evidence for g652d-ribbon-12's
// note, not a second reading of its prose.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;
const budget = engine.budget;

// A ribbon ladder as a ribbon-only caller would stock it before this row, and with it.
const BEFORE = ['g652d-ribbon-432', 'g652d-ribbon-288', 'g652d-ribbon-216', 'g652d-ribbon-144',
  'g652d-ribbon-96', 'g652d-ribbon-72', 'g652d-ribbon-48', 'g652d-ribbon-24'];
const LADDER = ['g652d-ribbon-12'].concat(BEFORE);

const HEAD_END = { lat: 51.5, lon: -0.12, name: 'PoP' };
function estate(n) {
  const points = [];
  for (let i = 0; i < n; i++) points.push({ label: 'H' + (i + 1), lat: 51.5004 + i * 0.00018, lon: -0.12 - i * 0.00012 });
  return points;
}

test('the ribbon 12 F row is one 12-fibre ribbon in one tube', function () {
  // Corning 012EC4-14100D53 (spec 012EC4-14100D53_NAFTA_AEN, rev 2026-11-10): one buffer tube,
  // ribbons per tube 1, fibres per ribbon 12, 10.4 mm, 82 kg/km, maxima 0.35 / 0.35 / 0.25 dB/km at
  // 1310 / 1383 / 1550 nm, ITU-T G.652.D.
  const part = registry.get('cable', 'g652d-ribbon-12');
  assert.strictEqual(part.fiberCount, 12, 'fibre count');
  assert.strictEqual(part.fibersPerTube, 12, 'one ribbon is one tube of twelve');
  assert.strictEqual(part.construction, 'ribbon', 'construction');
  assert.strictEqual(part.fiberStandard, 'G.652.D', 'fibre standard');
  assert.deepStrictEqual(part.use, ['feeder', 'distribution'], 'feeder and distribution, never drop');
  assert.strictEqual(part.vendor, 'Corning', 'vendor');
  // The sheet publishes MAXIMA (0.35 / 0.35 / 0.25); the row charges the catalogue's typical
  // installed row so a ribbon trench budgets like the loose-tube and armoured rows at 12 F.
  assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 },
    'attenuation row');
  assert.strictEqual(fiber.tubeCount(12, part), 1, '12 fibres / 12 a ribbon = 1 tube');
  assert.ok(/012EC4-14100D53/.test(part.sourceUrl), 'cites its own Corning part number: ' + part.sourceUrl);
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'validates: ' + check.errors.join('; '));
});

test('the 12 F rung is the cable for a twelve-strand ribbon span, and 24 is not', function () {
  // Measured: BEFORE answers the 24 for every span this rule sends to 12 F.
  assert.strictEqual(design.cableForSpan(12, 600, BEFORE, registry).model, 'g652d-ribbon-24',
    'the rung the family had for a twelve-strand span');
  assert.strictEqual(design.cableForSpan(12, 600, LADDER, registry).model, 'g652d-ribbon-12',
    'twelve strands are one ribbon');
  assert.strictEqual(design.cableForSpan(1, 600, BEFORE, registry).model, 'g652d-ribbon-24',
    'one live fibre was answered by a 24 F ribbon');
  assert.strictEqual(design.cableForSpan(1, 600, LADDER, registry).model, 'g652d-ribbon-12');
  assert.strictEqual(design.cableForSpan(2, 250, LADDER, registry).model, 'g652d-ribbon-12',
    'a short span takes the same rung - 12 F is not a drop, so the distribution rule floors at 12');
});

test('the new rung does not hijack the 24 or the 48', function () {
  // The ladder is richest-first and cableFor takes the SMALLEST that fits, so a 13th strand must
  // move the answer to 24 and a 25th to 48 - arithmetic, not a preference.
  assert.strictEqual(design.cableForSpan(13, 600, LADDER, registry).model, 'g652d-ribbon-24',
    '13 strands do not fit one ribbon');
  assert.strictEqual(design.cableForSpan(24, 600, LADDER, registry).model, 'g652d-ribbon-24');
  assert.strictEqual(design.cableForSpan(25, 600, LADDER, registry).model, 'g652d-ribbon-48');
});

test('a 12-strand ribbon plan bills one ribbon, not two', function () {
  // Three houses on a short run: the winner's feeder carries 12 strands or fewer, so on the ribbon
  // ladder the cable line is the 24 before this row and the 12 after it. Same plant, same metres.
  function cableOf(ladder) {
    const out = design.synthesise(estate(3), { headEnd: HEAD_END, technology: 'pon', ladder: ladder }, registry);
    const best = out.candidates.filter(function (c) { return c.feasible; })[0];
    assert.ok(best, 'the three-house PON is feasible');
    return best.bom.lines.map(function (l) { return l.model; }).join(',');
  }
  const before = cableOf(BEFORE);
  const after = cableOf(LADDER);
  assert.ok(before.indexOf('g652d-ribbon-24') !== -1, 'the old ladder bills 24 F ribbon: ' + before);
  assert.strictEqual(after.indexOf('g652d-ribbon-24'), -1, 'no 24 F ribbon is bought: ' + after);
  assert.ok(after.indexOf('g652d-ribbon-12') !== -1, 'the plan bills the 12 F ribbon: ' + after);
});

test('the 1383 nm water-peak window the sheet publishes is still refused', function () {
  // The row publishes 1310 / 1490 / 1550 because that is what the engine budgets. Corning's 1383 nm
  // maximum is a real figure the catalogue deliberately cannot carry - a missing window stays
  // missing rather than being filled in with 1310's number.
  const part = registry.get('cable', 'g652d-ribbon-12');
  assert.strictEqual(budget.cableAttenuation(part, 1550), 0.21, '1550 nm is 0.21 dB/km');
  assert.throws(function () { budget.cableAttenuation(part, 1383); },
    /publishes no attenuation at 1383 nm/, '1383 nm is refused, not defaulted');
});

done();
