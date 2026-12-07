'use strict';
// The stranded loose-tube family here ran 12, 24, 36, 48, 60, 72, 96, 144 and stopped, while the
// ribbon family next to it runs to 432 and the aerial ADSS line to 288. Above 144 strands a duct span
// had no stranded product to name, and the engine does not refuse it: cableFor answers with the
// LARGEST rung of the ladder (design.js) and the builder bills bundles = ceil(fibres / fiberCount),
// so the shortfall becomes parallel cables and nothing is said - the ladder warning in design.js only
// inspects spans that landed on a DROP row.
//
// Measured on main at 7de0123 with the duct ladder below: a 108-house active tree's widest span is
// 216 strands at 1334.3 m and it bills TWO g652d-loose-144 in parallel (4 x 2 km drums, 8000 m
// bought). With g652d-loose-216 ahead of 144 the same span is ONE cable, 2 drums, 4000 m, and the
// total purchased fibre-metres do not move: 1,587,200 either way (the drop line below moves both).
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;
const length = engine.length;

test('the 216F loose-tube row is 18 tubes of 12 and names its provenance', function () {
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
  assert.deepStrictEqual(part.attenuationDbPerKm, { '1310': 0.35, '1490': 0.22, '1550': 0.21 });
  assert.strictEqual(part.drumM, 2000, 'a typical stranded putup, stated as typical in notes');
  assert.ok(part.sourceUrl.indexOf('T-REC-G.652') !== -1, part.sourceUrl);
  assert.ok(/replace/i.test(part.notes), 'notes carry the replacement caveat');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'g652d-loose-216 validates: ' + check.errors.join('; '));
  // The last strand is addressed, not inferred: 216 = T18-F12.
  assert.strictEqual(fiber.addressFor(216, part).label, 'T18-F12');
});

test('the 288F loose-tube row is 24 tubes of 12 and addresses to T24-F12', function () {
  const part = registry.get('cable', 'g652d-loose-288');
  assert.strictEqual(part.fiberCount, 288);
  assert.strictEqual(fiber.tubeCount(288, part), 24, '288 / 12 = 24 tubes');
  assert.strictEqual(fiber.addressFor(288, part).label, 'T24-F12');
  assert.deepStrictEqual(part.use, ['feeder']);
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
  assert.strictEqual(served.drums, 4, '4 x 2,000 m drums: ' + JSON.stringify(served));
  assert.strictEqual(served.purchaseM, 8000, '8,000 m bought');
});

test('with the row the same span is one 216F cable and the bought fibre-metres do not move', function () {
  const before = estate(108, BASE);
  const after = estate(108, ['g652d-loose-216'].concat(BASE));
  assert.strictEqual(after.span.cable, 'g652d-loose-216', 'the trunk bought ' + after.span.cable);
  assert.strictEqual(after.span.bundles, 1, 'one cable carries 216 of 216 fibres');
  assert.strictEqual(Math.round(after.span.lengthM * 10) / 10, 1334.3, 'same route, same length');
  const served = row(after.bom, 'g652d-loose-216');
  assert.strictEqual(served.drums, 2, '2 x 2,000 m drums: ' + JSON.stringify(served));
  assert.strictEqual(served.purchaseM, 4000, '4,000 m bought');
  // One 216F cable replaces two 144F cables for the same live strands, so the whole-BOM total is
  // unchanged - this is a product and drum-count fix, not a cost or ranking change.
  // The total carries a drop line too: 881.55 m of g657a2-drop-2 needs two 800 m reels (1,600 m,
  // 3,200 fibre-metres), where the row's old 1,000 m drum bought one reel (2,000 fibre-metres).
  // Both totals sit 1,200 higher and the 144 -> 216 comparison below is untouched.
  assert.strictEqual(before.fibreMetres, 1587200, 'before: 1,587,200 purchased fibre-metres');
  assert.strictEqual(after.fibreMetres, 1587200, 'after: 1,587,200 purchased fibre-metres');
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
