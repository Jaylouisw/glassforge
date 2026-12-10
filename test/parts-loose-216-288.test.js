'use strict';
// The stranded loose-tube family here ran 12, 24, 36, 48, 60, 72, 96, 144 and stopped, while the
// ribbon family next to it runs to 432 and the aerial ADSS line to 288. Above 144 strands a duct span
// had no stranded product to name, and the engine does not refuse it: cableFor answers with the
// LARGEST rung of the ladder (design.js) and the builder bills bundles = ceil(fibres / fiberCount),
// so the shortfall becomes parallel cables and nothing is said - the ladder warning in design.js only
// inspects spans that landed on a DROP row.
//
// Measured on this engine with the duct ladder below: a 108-house active tree's widest span is 216
// strands at 1334.3 m and it bills TWO g652d-loose-144 in parallel (2 x 2 km drums, 4,000 m bought).
// With g652d-loose-216 ahead of 144 the same span is ONE cable, 1 drum, 2,000 m. The BOM total does
// move - 1,011,200 -> 1,155,200 - because drums round once per cable model: before, the 144 row's
// 3,408.06 m of aggregated design length bought two drums; after, the trunk sits on its own 216 drum
// (1,594.13 m -> one 2,000 m) and the 144 row's remaining 219.8 m buys a drum of its own, so the two
// 2,000 m floors add 144,000 = 2,000 x 72 over the single-model floor. The cable on the span is what
// the row fixes; the reel arithmetic is invariant 4 doing its job. (Before the coordinate tie-break
// behind gh#479 the same estate carried more 144 spans and the two totals happened to coincide.)
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;
const length = engine.length;

// This row used to name ITU-T G.652 as its source and its vendor as 'generic'. G.652 publishes a glass,
// not a cable - no jacket, no tube, no reel, no tensile - so a BOM line for a 216-strand duct span
// carried figures whose owner never built the cable, and "generic" named no owner at all. It cites
// Prysmian H07a now, because H07a's physical table prints a 216 column (18.0 mm, 270 kg/km, 220 mm) and
// H09 - the sheet its 144 and 288 neighbours cite - runs 12/24/48/72/96/144/192/288 and prints no 216.
// The build does not move: H07a's tubes hold 12 fibres each, so 216 is still 18 tubes of 12, and 18 <=
// the sheet's "up to 22 tubes in two layers".
test('the 216F loose-tube row is 18 tubes of 12 and cites the sheet that prints 216', function () {
  const part = registry.get('cable', 'g652d-loose-216');
  assert.strictEqual(part.fiberCount, 216);
  // 216 / 12 = 18 tube positions - the standard stranded build between 144 and 288.
  assert.strictEqual(part.fibersPerTube, 12);
  assert.strictEqual(fiber.tubeCount(216, part), 18, '216 / 12 = 18 tubes');
  assert.strictEqual(part.construction, 'loose-tube');
  assert.strictEqual(part.fiberStandard, 'G.652.D');
  // A duct or direct-buried feeder is feeder plant; cableForSpan's 300 m drop rule reads this field.
  assert.deepStrictEqual(part.use, ['feeder'], 'feeder only, never drop');
  // The family typical row; the G.652.D maxima are 0.40 / 0.30 dB/km at 1310-1625 / 1530-1565 nm.
  assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
  assert.strictEqual(part.drumM, 2000, 'a typical stranded putup, stated as typical in notes');
  assert.strictEqual(part.vendor, 'Prysmian', 'a cable vendor, not the "generic" placeholder it carried');
  assert.ok(part.sourceUrl.indexOf('H07a') !== -1,
    'the row cites the cable sheet that prints a 216 column, not the ITU-T G.652 fibre recommendation: ' + part.sourceUrl);
  // 18 tubes against H07a's printed "up to 22 tubes in two layers" - 4 spare positions at 216.
  assert.ok(fiber.tubeCount(216, part) <= 22, 'H07a: up to 22 tubes in two layers');
  assert.ok(/H09/.test(part.notes) && /216/.test(part.notes),
    'notes say why this row cites H07a and its neighbours cite H09');
  assert.ok(/replace/i.test(part.notes), 'notes carry the replacement caveat');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'g652d-loose-216 validates: ' + check.errors.join('; '));
  // The last strand is addressed, not inferred: 216 = T18-F12.
  assert.strictEqual(fiber.addressFor(216, part).label, 'T18-F12');
});

// This row used to claim 24 tubes of 12 and address to T24-F12. That is not the build its sheet
// offers: Prysmian H09 prints "24 fibres/tube for > 144 fibres" and "up to 12 tubes in 1 layer", and
// its physical table gives 288 as 12x24f. A 24-tube layout named tubes the bought cable does not
// have, and the splice diagram reads fibersPerTube off the row, so it drew the wrong tray plan.
test('the 288F loose-tube row is 12 tubes of 24 and addresses to T12-F24', function () {
  const part = registry.get('cable', 'g652d-loose-288');
  assert.strictEqual(part.fiberCount, 288);
  assert.strictEqual(part.fibersPerTube, 24, 'H09: 24 fibres/tube above 144 fibres');
  assert.strictEqual(fiber.tubeCount(288, part), 12, '288 / 24 = 12 tubes, within the 12-tube limit');
  assert.strictEqual(fiber.addressFor(288, part).label, 'T12-F24');
  assert.strictEqual(fiber.addressFor(25, part).label, 'T02-F01', 'tube 2 starts at strand 25');
  assert.deepStrictEqual(part.use, ['feeder']);
  assert.ok(part.sourceUrl.indexOf('H09_e.pdf') !== -1, 'the row cites the cable sheet, not a fibre recommendation: ' + part.sourceUrl);
  assert.ok(/replace/i.test(part.notes), 'notes carry the replacement caveat');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'g652d-loose-288 validates: ' + check.errors.join('; '));
});

// The duct ladder before and after the rows: the stranded rungs that existed, then the new tops.
const BASE = ['g652d-loose-144', 'g652d-loose-96', 'g652d-loose-48', 'g652d-loose-24', 'g652d-loose-12',
  'g657a2-drop-2', 'g657a2-drop-1'];

function estate(houses, ladder) {
  const points = [];
  for (let i = 0; i < houses; i++) {
    points.push({ label: 'H' + (i + 1), lat: 51.5 + Math.floor(i / 12) * 0.0008, lon: -0.1 + (i % 12) * 0.001 });
  }
  const out = design.synthesise(points, {
    headEnd: { lat: 51.49, lon: -0.1 }, technology: 'active', ladder: ladder, includeAllPlants: true
  }, registry);
  assert.ok(out.ok, 'the estate is feasible');
  const tree = out.candidates.filter(function (c) { return c.technology === 'active-tree' && c.feasible; })[0];
  assert.ok(tree, 'an active-tree candidate');
  const widest = Math.max.apply(null, tree.plant.spans.map(function (s) { return s.strands.length; }));
  const span = tree.plant.spans.filter(function (s) { return s.strands.length === widest; })[0];
  const bom = length.billOfMaterials(tree.plant, registry);
  let fibreMetres = 0;
  for (const r of bom.byCable) fibreMetres += r.purchaseM * r.fiberCount;
  return { span: span, bom: bom, fibreMetres: fibreMetres };
}

function row(bom, model) {
  return bom.byCable.filter(function (r) { return r.model === model; })[0];
}

test('without the row a 216-strand duct span is bought as two 144F cables, silently', function () {
  const before = estate(108, BASE);
  assert.strictEqual(before.span.strands.length, 216, 'the widest span carries 216 strands');
  assert.strictEqual(before.span.cable, 'g652d-loose-144', 'the largest rung, not a refusal');
  assert.strictEqual(before.span.bundles, 2, 'ceil(216 / 144) = 2 cables in parallel');
  assert.strictEqual(Math.round(before.span.lengthM * 10) / 10, 1334.3, 'span length: ' + before.span.lengthM);
  const served = row(before.bom, 'g652d-loose-144');
  assert.strictEqual(served.drums, 2, '2 x 2,000 m drums: ' + JSON.stringify(served));
  assert.strictEqual(served.purchaseM, 4000, '4,000 m bought');
});

test('with the row the same span is one 216F cable and the drum floors add 144,000', function () {
  const before = estate(108, BASE);
  const after = estate(108, ['g652d-loose-216'].concat(BASE));
  assert.strictEqual(after.span.cable, 'g652d-loose-216', 'the trunk bought ' + after.span.cable);
  assert.strictEqual(after.span.bundles, 1, 'one cable carries 216 of 216 fibres');
  assert.strictEqual(Math.round(after.span.lengthM * 10) / 10, 1334.3, 'same route, same length');
  const served = row(after.bom, 'g652d-loose-216');
  assert.strictEqual(served.drums, 1, '1 x 2,000 m drum: ' + JSON.stringify(served));
  assert.strictEqual(served.purchaseM, 2000, '2,000 m bought');
  // The trunk is one cable instead of two, and each model rounds its own 2,000 m drum: 2,000 x 216
  // on the new row plus 2,000 x 144 on the 219.8 m the 144 rung still serves, against 4,000 x 144
  // when the pair of 144s was the only trunk model. 1,155,200 - 1,011,200 = 144,000 = 2,000 x 72.
  // The drop line is unchanged: two 800 m reels of g657a2-drop-2 for 881.55 m.
  assert.strictEqual(before.fibreMetres, 1011200, 'before: 1,011,200 purchased fibre-metres');
  assert.strictEqual(after.fibreMetres, 1155200, 'after: 1,155,200 purchased fibre-metres');
});

test('a 288-strand span is one 288F cable instead of two 144F cables', function () {
  const before = estate(144, BASE);
  assert.strictEqual(before.span.strands.length, 288, 'the widest span carries 288 strands');
  assert.strictEqual(before.span.cable, 'g652d-loose-144', 'largest rung');
  assert.strictEqual(before.span.bundles, 2, 'ceil(288 / 144) = 2');
  const after = estate(144, ['g652d-loose-288', 'g652d-loose-216'].concat(BASE));
  assert.strictEqual(after.span.cable, 'g652d-loose-288', 'the trunk bought ' + after.span.cable);
  assert.strictEqual(after.span.bundles, 1, 'one cable carries 288 of 288 fibres');
});

test('a ladder that names a cable the catalogue lacks is refused, not quietly replaced', function () {
  const points = [{ label: 'H1', lat: 51.5, lon: -0.1 }, { label: 'H2', lat: 51.5002, lon: -0.1 }];
  assert.throws(function () {
    design.synthesise(points, {
      headEnd: { lat: 51.49, lon: -0.1 }, technology: 'active', ladder: ['g652d-loose-576'], includeAllPlants: true
    }, registry);
  }, /not in the cable catalogue/);
});

done();
