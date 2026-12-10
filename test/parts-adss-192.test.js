'use strict';
// The aerial ladder here runs 12, 24, 36, 48, 60, 72, 96, 144, 216 and 288, so cableFor - the SMALLEST
// cable that fits - answered every pole span of 145-215 strands with the 216 rung. The 216 row's own
// note records the Corning SOLO family sheet (0009_NAFTA_AEN) printing its top band as "192 - 216":
// 18 tube positions, 16 to 18 active tubes of 12. 192 is the bottom of that band - 16 active tubes
// plus two fillers - and it had no row, so a 145-192 strand trunk bought 24 to 71 unused fibres.
//
// Measured on this engine with a 96-house active estate (12 x 8 grid at 0.0008 deg lat / 0.001 deg lon
// steps, two strands per ONT): the 192-strand root trunk (1,334.3 m) and the 168-strand link behind it
// (106.7 m) both answer g652d-adss-216, 2,000 m bought and 2,000 x 216 = 432,000 fibre-metres. Named
// with this row in the ladder they answer g652d-adss-192 for the same 1,484.23 m of design length and
// the same 2,000 m reel: 2,000 x 192 = 384,000 fibre-metres, 48,000 fewer bought fibres for a count
// neither span reaches. The reels follow the route, so cable metres do not move (9,490 m either way).
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;
const length = engine.length;
const MODEL = 'g652d-adss-192';

test('the 192F SOLO ADSS row is 16 tubes of 12 and names its sheet', function () {
  const part = registry.get('cable', MODEL);
  assert.strictEqual(part.fiberCount, 192);
  // 0009_NAFTA_AEN prints the count as a band, 192-216: 18 tube positions, 16 to 18 active tubes.
  // 192 is the bottom of that band - 16 active tubes of 12, two positions filled.
  assert.strictEqual(part.fibersPerTube, 12);
  assert.strictEqual(fiber.tubeCount(192, part), 16, '192 / 12 = 16 tubes');
  assert.strictEqual(part.construction, 'loose-tube');
  assert.strictEqual(part.fiberStandard, 'G.652.D');
  // An aerial trunk is feeder plant; cableForSpan's 300 m drop rule reads this field.
  assert.deepStrictEqual(part.use, ['feeder'], 'feeder only, never drop');
  // The family typical row; the sheet publishes 0.4 / 0.4 / 0.3 MAXIMA at 1310 / 1383 / 1550 nm and no
  // 1490 figure, and the note says to hold the supplier to 0.4.
  assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
  // No drumM, the ADSS family decision: a reel ceiling is not a putup.
  assert.strictEqual(part.drumM, undefined, 'publishes no drum: ' + part.drumM);
  assert.ok(part.sourceUrl.indexOf('0009_NAFTA_AEN') !== -1, part.sourceUrl);
  // The figure this row does NOT change: the sheet prints one set for 192-216, so the 192 row carries
  // the band's mass and diameter rather than a lighter build's. The note must say so, not imply one.
  assert.ok(/281 kg\/km/.test(part.notes), 'the 192-216 Span Code 2 weight is in notes');
  assert.ok(/one figure set for the whole 192-216 band/i.test(part.notes), 'notes say the band shares its figures');
  assert.ok(/replace/i.test(part.notes), 'notes carry the replacement caveat');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, MODEL + ' validates: ' + check.errors.join('; '));
  // The last strand is addressed, not inferred: 192 = T16-F12.
  assert.strictEqual(fiber.addressFor(192, part).label, 'T16-F12');
});

// A caller's pole-route ladder as it stood after the 216 rung landed: 216 is the smallest aerial rung
// a 145-215 strand span fits, and the 288 is the only one above it.
const BASE = ['g652d-adss-288', 'g652d-adss-216', 'g652d-adss-144', 'g652d-adss-96', 'g652d-adss-48',
  'g652d-loose-24', 'g652d-loose-12', 'g657a2-drop-2', 'g657a2-drop-1'];
const WITH_192 = [MODEL].concat(BASE);

test('between 145 and 192 strands the ladder bought the 216 rung, and this row is the one that fits', function () {
  const before = { 144: 'g652d-adss-144', 145: 'g652d-adss-216', 168: 'g652d-adss-216',
    192: 'g652d-adss-216', 216: 'g652d-adss-216', 217: 'g652d-adss-288' };
  for (const n of Object.keys(before)) {
    assert.strictEqual(design.cableForSpan(Number(n), 1200, BASE, registry).model, before[n],
      n + ' fibres on the ladder without the row bought ' + before[n]);
  }
  const after = { 144: 'g652d-adss-144', 145: MODEL, 168: MODEL, 192: MODEL, 216: 'g652d-adss-216',
    217: 'g652d-adss-288' };
  for (const n of Object.keys(after)) {
    assert.strictEqual(design.cableForSpan(Number(n), 1200, WITH_192, registry).model, after[n],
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

test('a pole trunk of 192 strands is bought on the 216 rung until this row exists', function () {
  const before = trunk(BASE);
  const spans = before.tree.plant.spans.filter(function (s) { return s.cable === 'g652d-adss-216'; });
  assert.strictEqual(spans.length, 2, 'both 145-215 strand spans take the 216 rung');
  const widest = spans.filter(function (s) { return s.strands.length === 192; })[0];
  assert.ok(widest, 'the 192-strand root trunk: ' + JSON.stringify(spans.map(function (s) {
    return [s.id, s.strands.length];
  })));
  assert.strictEqual(widest.lengthM, 1334.3, 'trunk length measured at 1334.3 m: ' + widest.lengthM);
  const served = rowOf(before.bom, 'g652d-adss-216');
  assert.strictEqual(served.drums, 1, '1 x 2,000 m drum: ' + JSON.stringify(served));
  assert.strictEqual(served.designM, 1484.23, '1,334.3 + 106.7 + 43.23 = 1,484.23 m of design length');
  // 2,000 x 216 = 432,000 fibre-metres on the trunk model alone.
  assert.strictEqual(served.purchaseM * served.fiberCount, 432000, '2,000 x 216');
});

test('with the row the same two spans buy 192F reels: same metres, 48,000 fewer fibres', function () {
  const before = trunk(BASE);
  const after = trunk(WITH_192);
  const spans = after.tree.plant.spans.filter(function (s) { return s.cable === MODEL; });
  assert.strictEqual(spans.length, 2, 'the same two spans take the 192 rung');
  assert.strictEqual(rowOf(after.bom, 'g652d-adss-216'), undefined, 'nothing is left on the 216 rung');
  const served = rowOf(after.bom, MODEL);
  assert.strictEqual(served.drums, 1, '1 x 2,000 m drum: ' + JSON.stringify(served));
  assert.strictEqual(served.purchaseM, 2000, '2,000 m bought');
  assert.strictEqual(served.designM, 1484.23, 'the same 1,484.23 m of design length');
  // 2,000 x 192 = 384,000 fibre-metres.
  assert.strictEqual(served.purchaseM * served.fiberCount, 384000, '2,000 x 192');
  // 432,000 - 384,000 = 48,000 = 2,000 m x (216 - 192) on the trunk model alone.
  assert.strictEqual(before.fibreMetres - after.fibreMetres, 48000, 'bought fibre-metres the estate stops buying');
  assert.strictEqual(before.fibreMetres, 1153600, 'before: 1,153,600 purchased fibre-metres');
  assert.strictEqual(after.fibreMetres, 1105600, 'after: 1,105,600 purchased fibre-metres');
  // The reels follow the route, so the metres bought do not move - only what they carry.
  assert.strictEqual(after.tree.metrics.cableM, before.tree.metrics.cableM, 'cable metres unchanged');
  assert.strictEqual(after.tree.metrics.cableM, 9490, '9,490 m of cable either way');
});

// The trap this row's notes name, asserted rather than asserted-about: 192 is the busiest count in the
// catalogue (loose, ribbon and armoured 192 rows all exist) and cableFor breaks an equal fibre count on
// model id, where g652d-adss-192 sorts before the loose, ribbon and armoured twins.
test('a ladder naming the aerial row beside its duct and buried twins buys aerial for a 192-strand span', function () {
  const got = design.cableForSpan(192, 1200,
    ['g652d-loose-192', 'g652d-ribbon-192', 'g652d-armoured-192', MODEL], registry);
  assert.strictEqual(got.model, MODEL, 'the tie-break picked ' + got.model + ' - the note says so');
});

done();
