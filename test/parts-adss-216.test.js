'use strict';
// The aerial ladder in this catalogue ran 12, 24, 36, 48, 60, 72, 96, 144 and then 288, so every pole
// span between 145 and 216 strands was bought on the 288 rung: cableFor answers with the SMALLEST
// cable that fits, and 288 was the only rung that fitted. Nothing is refused and nothing is silently
// bundled - the plant is buildable, it is simply over-bought, on every span in that band, and 288F
// SOLO ADSS is 421 kg/km and 23.9 mm against 281 kg/km and 19.7 mm for the 192-216 build.
//
// Measured on this engine with the ladder below and 96 houses on a 12 x 8 grid at 0.0008 deg lat /
// 0.001 deg lon steps, technology active, two strands per ONT: two spans (the 192-strand, 1,334.3 m
// root trunk and the 168-strand, 106.7 m link behind it) answer g652d-adss-288 for 1,484.23 m of
// design length, 1 x 2,000 m drum, 2,000 m bought - and with the 216 row in the same ladder they
// answer g652d-adss-216 for the same 1,484.23 m and the same 2,000 m of reel, 72 fibres lighter on
// every metre of them: 2,000 x 72 = 144,000 fewer bought fibre-metres, 1,297,600 -> 1,153,600, with
// cableMetres unchanged at 9,490 because the reel count follows the route, not the count. (Before the
// coordinate tie-break behind gh#479 the same estate carried twenty spans in the band and 3,024.85 m
// of design length; the row answers them identically, so the arithmetic moved and the claim did not.)
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;
const length = engine.length;
const MODEL = 'g652d-adss-216';

test('the 216F SOLO ADSS row is 18 tubes of 12 and names its sheet', function () {
  const part = registry.get('cable', MODEL);
  assert.strictEqual(part.fiberCount, 216);
  // 0009_NAFTA_AEN prints the count as a band, 192-216: 18 tube positions, 16 to 18 active tubes.
  // 216 is the top of that band - 18 active tubes of 12, every position filled.
  assert.strictEqual(part.fibersPerTube, 12);
  assert.strictEqual(fiber.tubeCount(216, part), 18, '216 / 12 = 18 tubes');
  assert.strictEqual(part.construction, 'loose-tube');
  assert.strictEqual(part.fiberStandard, 'G.652.D');
  // An aerial TRUNK is feeder plant; cableForSpan's 300 m drop rule reads this field.
  assert.deepStrictEqual(part.use, ['feeder'], 'feeder only, never drop');
  // The family typical row; the sheet publishes 0.4 / 0.4 / 0.3 MAXIMA at 1310 / 1383 / 1550 nm and
  // no 1490 figure, and the note says to hold the supplier to 0.4.
  assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
  // No drumM, the ADSS family decision: a reel ceiling is not a putup.
  assert.strictEqual(part.drumM, undefined, 'publishes no drum: ' + part.drumM);
  assert.ok(part.sourceUrl.indexOf('0009_NAFTA_AEN') !== -1, part.sourceUrl);
  // The span-code figures this row exists to be chosen on, and the caveat that they are one sheet.
  assert.ok(/281 kg\/km/.test(part.notes), 'the 192-216 Span Code 2 weight is in notes');
  assert.ok(/421 kg\/km/.test(part.notes), 'notes name what the 288 rung weighs instead');
  assert.ok(/replace/i.test(part.notes), 'notes carry the replacement caveat');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, MODEL + ' validates: ' + check.errors.join('; '));
  // The last strand is addressed, not inferred: 216 = T18-F12.
  assert.strictEqual(fiber.addressFor(216, part).label, 'T18-F12');
});

// A caller's pole-route ladder as it stood: the aerial rungs that existed, the duct rungs a plant
// still needs, and the drop rungs. The 288 rung is first, so a 145-216 strand span lands on it.
const BASE = ['g652d-adss-288', 'g652d-adss-144', 'g652d-adss-96', 'g652d-adss-48', 'g652d-loose-24',
  'g652d-loose-12', 'g657a2-drop-2', 'g657a2-drop-1'];
const WITH_216 = [MODEL].concat(BASE);

test('between 145 and 216 strands the ladder bought the 288 rung, and this row is the one that fits', function () {
  // cableFor answers with the smallest rung at or above the count, so 288 was the answer for all of
  // these. 144 and below are unchanged by this row; 217 and above still take the 288.
  const before = { 144: 'g652d-adss-144', 145: 'g652d-adss-288', 168: 'g652d-adss-288',
    192: 'g652d-adss-288', 216: 'g652d-adss-288', 217: 'g652d-adss-288' };
  for (const n of Object.keys(before)) {
    assert.strictEqual(design.cableForSpan(Number(n), 1200, BASE, registry).model, before[n],
      n + ' fibres on the ladder without the row bought ' + before[n]);
  }
  const after = { 144: 'g652d-adss-144', 145: MODEL, 168: MODEL, 192: MODEL, 216: MODEL,
    217: 'g652d-adss-288' };
  for (const n of Object.keys(after)) {
    assert.strictEqual(design.cableForSpan(Number(n), 1200, WITH_216, registry).model, after[n],
      n + ' fibres with the row bought ' + after[n]);
  }
});

function trunk(ladder) {
  const points = [];
  for (let i = 0; i < 96; i++) {
    points.push({ label: 'H' + (i + 1), lat: 51.5 + Math.floor(i / 12) * 0.0008, lon: -0.1 + (i % 12) * 0.001 });
  }
  const out = design.synthesise(points, {
    headEnd: { lat: 51.49, lon: -0.1 }, technology: 'active', ladder: ladder, includeAllPlants: true
  }, registry);
  assert.ok(out.ok, 'the 96-house estate is feasible');
  const tree = out.candidates.filter(function (c) { return c.technology === 'active-tree' && c.feasible; })[0];
  assert.ok(tree, 'an active-tree candidate');
  const bom = length.billOfMaterials(tree.plant, registry);
  let fibreMetres = 0;
  for (const r of bom.byCable) fibreMetres += r.purchaseM * r.fiberCount;
  return { tree: tree, bom: bom, fibreMetres: fibreMetres };
}

function rowOf(bom, model) {
  return bom.byCable.filter(function (r) { return r.model === model; })[0];
}

test('a pole trunk of 192 strands is bought on the 288 rung until this row exists', function () {
  const before = trunk(BASE);
  const spans = before.tree.plant.spans.filter(function (s) { return s.cable === 'g652d-adss-288'; });
  assert.strictEqual(spans.length, 2, 'both 146-192 strand spans take the 288 rung');
  const widest = spans.filter(function (s) { return s.strands.length === 192; })[0];
  assert.ok(widest, 'the 192-strand root trunk: ' + JSON.stringify(spans.map(function (s) {
    return [s.id, s.strands.length];
  })));
  assert.strictEqual(widest.lengthM, 1334.3, 'trunk length measured at 1334.3 m: ' + widest.lengthM);
  assert.strictEqual(widest.bundles, 1, 'one 288F cable, not two 144s');
  const served = rowOf(before.bom, 'g652d-adss-288');
  assert.strictEqual(served.drums, 1, '1 x 2,000 m drum: ' + JSON.stringify(served));
  assert.strictEqual(served.purchaseM, 2000, '2,000 m bought');
  // 2,000 x 288 = 576,000 fibre-metres on the trunk model alone.
  assert.strictEqual(served.purchaseM * served.fiberCount, 576000, '2,000 x 288');
});

test('with the row the same 20 spans buy 216F reels: same metres, 288,000 fewer fibres', function () {
  const before = trunk(BASE);
  const after = trunk(WITH_216);
  const spans = after.tree.plant.spans.filter(function (s) { return s.cable === MODEL; });
  assert.strictEqual(spans.length, 2, 'the same two spans take the 216 rung');
  assert.strictEqual(rowOf(after.bom, 'g652d-adss-288'), undefined, 'nothing is left on the 288 rung');
  const served = rowOf(after.bom, MODEL);
  assert.strictEqual(served.drums, 1, '1 x 2,000 m drum: ' + JSON.stringify(served));
  assert.strictEqual(served.purchaseM, 2000, '2,000 m bought');
  assert.strictEqual(served.designM, 1484.23, 'the same 1,484.23 m of design length');
  assert.strictEqual(served.purchaseM * served.fiberCount, 432000, '2,000 x 216');
  // 576,000 - 432,000 = 144,000 = 2,000 m x (288 - 216) on the trunk model alone.
  assert.strictEqual(before.fibreMetres - after.fibreMetres, 144000, 'bought fibre-metres the estate stops buying');
  // Both totals include the estate's drop line: one g657a2-drop-2 reel over 783.6 m of design length.
  // That row declared a 1,000 m drum until 2026-12-07 and now carries the flat-drop sheet's 800 m
  // 18 in reel, so the same drop line buys 1 x 800 m (1,600 fibre-metres) instead of 1,000 m (2,000)
  // and every total sits 400 lower. The trunk figures and the 288,000 difference do not move.
  assert.strictEqual(before.fibreMetres, 1297600, 'before: 1,297,600 purchased fibre-metres');
  assert.strictEqual(after.fibreMetres, 1153600, 'after: 1,153,600 purchased fibre-metres');
  // The reels follow the route, so the metres bought do not move - only what they carry.
  assert.strictEqual(after.tree.metrics.cableM, before.tree.metrics.cableM, 'cable metres unchanged');
  assert.strictEqual(after.tree.metrics.cableM, 9490, '9,490 m of cable either way');
});

// The trap this row's notes name, asserted rather than asserted-about: cableFor breaks an equal fibre
// count on model id, and g652d-adss-216 sorts before g652d-loose-216 and g652d-ribbon-216.
test('a ladder naming the aerial row beside its duct twins buys aerial for a 216-strand span', function () {
  const got = design.cableForSpan(216, 1200, ['g652d-loose-216', 'g652d-ribbon-216', MODEL], registry);
  assert.strictEqual(got.model, MODEL, 'the tie-break picked ' + got.model + ' - the note says so');
});

done();
