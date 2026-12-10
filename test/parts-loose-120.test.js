'use strict';
// The buried-structure ladder ran 12, 24, 36, 48, 60, 72, 96, 144, 192, 216 and 288 fibres, so
// cableFor - the SMALLEST cable that fits - answered every 97-120 strand span with the 144 rung.
// Prysmian H07a, the 6.0 kN direct-buried UCFIBRE sheet the 36 and 60 rows already cite, prints a
// 120 column of its own: 16.0 mm nominal diameter, 220 kg/km, ten tubes of twelve. Measured on this
// engine, design.cableForSpan(120, 1200, [144, 96, 48, 24, 12]) answers g652d-loose-144 -
// 1,200 m x 144 = 172,800 fibre-metres against 1,200 x 120 = 144,000 - and answers g652d-loose-120
// once this row is in the same ladder. A sixty-ONT active estate bills 672,000 purchased
// fibre-metres on the 144 rung and 624,000 on this one: 2,000 m of reel x (144 - 120) = 48,000 fewer
// bought fibres, over the same 6,415.2 m of cable and the same number of drums.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;
const length = engine.length;
const MODEL = 'g652d-loose-120';

test('the 120F buried row is ten tubes of twelve and names its sheet', function () {
  const part = registry.get('cable', MODEL);
  assert.strictEqual(part.fiberCount, 120);
  // H07a: "loose tube: 2.3 mm jelly filled loose tubes, with 12 fibres each, up to 22 tubes in two
  // layers", and its physical table prints 120 with 16.0 mm and 220 kg/km.
  assert.strictEqual(part.fibersPerTube, 12);
  assert.strictEqual(fiber.tubeCount(120, part), 10, '120 / 12 = 10 tubes');
  assert.strictEqual(fiber.addressFor(120, part).label, 'T10-F12', 'the last strand is addressed');
  assert.strictEqual(part.construction, 'loose-tube');
  assert.strictEqual(part.fiberStandard, 'G.652.D');
  // A buried structure cable is feeder and distribution plant; cableForSpan's 300 m drop rule reads this.
  assert.deepStrictEqual(part.use, ['feeder', 'distribution']);
  // The catalogue G.652.D typical row plus the gh#1041 O-band ceiling pair; H07a prints no loss table.
  assert.deepStrictEqual(part.attenuationDbPerKm,
    { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
  assert.strictEqual(part.drumM, 2000, 'the catalogue put-up default, not a sheet figure');
  assert.ok(part.sourceUrl.indexOf('H07a') !== -1, part.sourceUrl);
  assert.ok(/16\.0 mm/.test(part.notes), 'the sheet 120 column diameter is in notes');
  assert.ok(/220 kg\/km/.test(part.notes), 'the sheet 120 column mass is in notes');
  assert.ok(/no 120 code/.test(part.notes), 'notes say the ordering table prints no 120 code');
  assert.ok(/replace/i.test(part.notes), 'notes carry the replacement caveat');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, MODEL + ' validates: ' + check.errors.join('; '));
  // The row reaches no shipped design on its own: the default ladder names 144/96/48/24/12.
  assert.strictEqual(design.DEFAULT_LADDER.indexOf(MODEL), -1, 'not on DEFAULT_LADDER');
});

// A caller's buried ladder as it stood before this row.
const BASE = ['g652d-loose-144', 'g652d-loose-96', 'g652d-loose-48', 'g652d-loose-24', 'g652d-loose-12'];
const WITH_120 = [MODEL].concat(BASE);

test('between 97 and 120 strands the ladder bought the 144 rung, and this row is the one that fits', function () {
  const before = { 96: 'g652d-loose-96', 97: 'g652d-loose-144', 119: 'g652d-loose-144',
    120: 'g652d-loose-144', 121: 'g652d-loose-144', 144: 'g652d-loose-144' };
  for (const n of Object.keys(before)) {
    assert.strictEqual(design.cableForSpan(Number(n), 1200, BASE, registry).model, before[n],
      n + ' fibres on the ladder without the row bought ' + before[n]);
  }
  const after = { 96: 'g652d-loose-96', 97: MODEL, 119: MODEL, 120: MODEL, 121: 'g652d-loose-144',
    144: 'g652d-loose-144' };
  for (const n of Object.keys(after)) {
    assert.strictEqual(design.cableForSpan(Number(n), 1200, WITH_120, registry).model, after[n],
      n + ' fibres with the row bought ' + after[n]);
  }
  // The reel arithmetic the note quotes: 1,200 m x 144 = 172,800 against 1,200 x 120 = 144,000.
  const bought = design.cableForSpan(120, 1200, WITH_120, registry);
  assert.strictEqual(bought.fiberCount * 1200, 144000, '1,200 m of this rung is 144,000 fibre-metres');
});

function estate(ladder) {
  const points = [];
  for (let i = 0; i < 60; i++) {
    points.push({ label: 'H' + (i + 1), lat: 51.5 + Math.floor(i / 10) * 0.0008, lon: -0.1 + (i % 10) * 0.001 });
  }
  const out = design.synthesise(points, {
    headEnd: { lat: 51.49, lon: -0.1 }, technology: 'active', ladder: ladder, includeAllPlants: true
  }, registry);
  assert.ok(out.ok, 'the sixty-ONT estate is feasible');
  const tree = out.candidates.filter(function (c) { return c.technology === 'active-tree' && c.feasible; })[0];
  assert.ok(tree, 'an active-tree candidate');
  const bom = length.billOfMaterials(tree.plant, registry);
  let fibreMetres = 0;
  for (const row of bom.byCable) fibreMetres += row.purchaseM * row.fiberCount;
  return { tree: tree, bom: bom, fibreMetres: fibreMetres };
}

function rowOf(bom, model) {
  return bom.byCable.filter(function (r) { return r.model === model; })[0];
}

test('a 120-strand trunk is bought on the 144 rung until this row exists', function () {
  const before = estate(BASE);
  const wide = before.tree.plant.spans.filter(function (s) { return s.strands.length === 120; });
  assert.strictEqual(wide.length, 1, 'one 120-strand span: ' + JSON.stringify(before.tree.plant.spans.map(
    function (s) { return [s.id, s.strands.length]; })));
  assert.strictEqual(wide[0].cable, 'g652d-loose-144', 'the root trunk takes the 144 rung');
  assert.strictEqual(wide[0].lengthM, 1334.3, 'trunk length measured at 1,334.3 m: ' + wide[0].lengthM);
  const served = rowOf(before.bom, 'g652d-loose-144');
  assert.strictEqual(served.drums, 1, '1 x 2,000 m drum: ' + JSON.stringify(served));
  assert.strictEqual(served.designM, 1484.23, '1,334.3 + 106.7 + 43.23 = 1,484.23 m of design length');
  // 2,000 x 144 = 288,000 fibre-metres on the 144 row alone.
  assert.strictEqual(served.purchaseM * served.fiberCount, 288000, '2,000 x 144');
  assert.strictEqual(before.fibreMetres, 672000, 'before: 672,000 purchased fibre-metres');
});

test('with the row the same two spans buy 120F reels: same metres, 48,000 fewer fibres', function () {
  const before = estate(BASE);
  const after = estate(WITH_120);
  const wide = after.tree.plant.spans.filter(function (s) { return s.strands.length >= 97; });
  assert.strictEqual(wide.length, 2, 'both 97-120 strand spans take this rung: ' + JSON.stringify(wide.map(
    function (s) { return [s.id, s.strands.length, s.cable]; })));
  assert.strictEqual(rowOf(after.bom, 'g652d-loose-144'), undefined, 'nothing is left on the 144 rung');
  const served = rowOf(after.bom, MODEL);
  assert.strictEqual(served.drums, 1, '1 x 2,000 m drum: ' + JSON.stringify(served));
  assert.strictEqual(served.purchaseM, 2000, '2,000 m bought');
  assert.strictEqual(served.designM, 1484.23, 'the same 1,484.23 m of design length');
  // 2,000 x 120 = 240,000 fibre-metres against 2,000 x 144 = 288,000.
  assert.strictEqual(served.purchaseM * served.fiberCount, 240000, '2,000 x 120');
  assert.strictEqual(after.fibreMetres, 624000, 'after: 624,000 purchased fibre-metres');
  // 672,000 - 624,000 = 48,000 = 2,000 m x (144 - 120).
  assert.strictEqual(before.fibreMetres - after.fibreMetres, 48000, 'bought fibre-metres the estate stops buying');
  // The reels follow the route, so cable metres do not move - only what they carry.
  assert.strictEqual(after.tree.metrics.cableM, before.tree.metrics.cableM, 'cable metres unchanged');
  assert.strictEqual(after.tree.metrics.cableM, 6415.2, '6,415.2 m of cable either way');
});

// The trap this row's notes name, asserted rather than asserted-about: g652d-ribbon-120 is the other
// 120-fibre row in the catalogue, and cableFor breaks an equal count on model id, where
// g652d-loose-120 sorts before g652d-ribbon-120 - so a ladder naming both buys the loose tube.
test('a ladder naming the ribbon 120 beside this row buys this one on the tie-break', function () {
  const got = design.cableForSpan(120, 1200, ['g652d-ribbon-120', MODEL], registry);
  assert.strictEqual(got.model, MODEL, 'the tie-break picked ' + got.model + ' - the note says so');
  // And the buried rung is not the duct rung: H09, the sheet the 144/192/288 row cites, prints no 120.
  assert.strictEqual(registry.get('cable', 'g652d-loose-144').sourceUrl.indexOf('H09') !== -1, true,
    'the 144 rung is the H09 duct build, which prints no 120 count');
  assert.strictEqual(registry.get('cable', 'g652d-loose-60').sourceUrl.indexOf('H07a') !== -1, true,
    'the 60 rung is the H07a build this 120 rung belongs to');
});

done();
