'use strict';
// The aerial figure-8 ladder in this catalogue runs 12 / 24 / 48 and stops. The Prysmian AeroLink
// sheet every one of those rows cites prints its fibre-count table to 216: a 6-tube 72 F build, an
// 8-tube 84..96 build, a 12-tube 108..144 build and an 18-tube 156..216 build, each with its own
// outside diameter, mass, maximum reel length and sag row. g652d-fig8-aerial-48's own note says the
// 60-fibre ceiling of the 5-tube build is where "a route that outgrows 48 F changes cable section and
// reel, not only glass" - and nothing followed it, so a self-supporting aerial route above 48 strands
// bought parallel cables: two reels, two pulls, two sets of dead ends for a live count the route knew.
//
// Measured before the rows existed: design.synthesise on 36 houses 12 m apart on a straight street
// (two fibres a terminal = 72 strands on the widest span), an active tree over an aerial-only ladder,
// reads the widest span as 2 x g652d-fig8-aerial-48 with 12 spans bundled, and the plant bills
// 932.6 m of cable and 38,187.8 fibre-metres over a 960.62 m design length.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;

const HEAD_END = { lat: 51.499, lon: -0.1006 };

// Deterministic demand: no RNG in the design path, so this street is the same on every run.
function street(n, stepDeg) {
  const points = [];
  for (let i = 0; i < n; i++) points.push({ label: 'H' + i, lat: 51.5 + i * stepDeg, lon: -0.1 });
  return points;
}

// The aerial ladder as it was: three rungs, richest first. Order is a preference, never a match.
const AERIAL = ['g652d-fig8-aerial-48', 'g652d-fig8-aerial-24', 'g652d-fig8-aerial-12', 'g657a2-fig8-drop-2'];
const AERIAL_WITH = ['g652d-fig8-aerial-216', 'g652d-fig8-aerial-144', 'g652d-fig8-aerial-96',
  'g652d-fig8-aerial-72'].concat(AERIAL);

function tree(ladder, houses) {
  const out = design.synthesise(street(houses, 0.0001), {
    headEnd: HEAD_END,
    technology: 'active',
    ladder: ladder,
    includeAllPlants: true
  }, registry);
  const trees = out.candidates.filter(function (c) { return c.technology === 'active-tree'; });
  assert.strictEqual(trees.length > 0, true, 'the estate must produce an active tree to read');
  return trees[0];
}
function widestSpan(plant) {
  return plant.spans.reduce(function (a, s) { return !a || s.strands.length > a.strands.length ? s : a; }, null);
}

// The four rows the sheet prints, with the sheet's own build: fibre count, tubes of twelve, and the
// 12/24/48 rows' construction and use. 72 = 6 x 12, 96 = 8 x 12, 144 = 12 x 12, 216 = 18 x 12.
const SHEET = [
  { model: 'g652d-fig8-aerial-72', count: 72, tubes: 6, od: '10.9 x 22.6', weight: 293, reelM: 9749 },
  { model: 'g652d-fig8-aerial-96', count: 96, tubes: 8, od: '12.6 x 24.3', weight: 315, reelM: 7989 },
  { model: 'g652d-fig8-aerial-144', count: 144, tubes: 12, od: '15.9 x 27.6', weight: 374, reelM: 5768 },
  { model: 'g652d-fig8-aerial-216', count: 216, tubes: 18, od: '15.9 x 27.6', weight: 374, reelM: 5615 }
];

test('the aerial ladder carries the four rungs the AeroLink sheet prints', function () {
  SHEET.forEach(function (row) {
    const part = registry.get('cable', row.model);
    assert.ok(part, row.model + ' must be a catalogue row');
    assert.strictEqual(part.kind, 'cable');
    assert.strictEqual(part.vendor, 'Prysmian');
    assert.strictEqual(part.fiberCount, row.count, row.model + ' carries the sheet count');
    assert.strictEqual(part.fibersPerTube, 12, row.model + ' is twelve fibres a tube');
    assert.strictEqual(fiber.tubeCount(row.count, part), row.tubes, row.model + ' is ' + row.tubes + ' tubes');
    assert.strictEqual(part.construction, 'loose-tube');
    assert.strictEqual(part.fiberStandard, 'G.652.D');
    assert.deepStrictEqual(part.use, ['feeder', 'distribution'], row.model + ' is aerial plant, never a drop');
    ['1310', '1490', '1550'].forEach(function (nm) {
      assert.ok(part.attenuationDbPerKm[nm] > 0, row.model + ' publishes ' + nm + ' nm attenuation');
    });
    assert.ok(/figure-8/i.test(part.label), row.model + ' names the product: ' + part.label);
    const check = engine.parts.validateSpec(part);
    assert.ok(check.ok, row.model + ' validates: ' + (check.errors || []).join('; '));
    // The sheet's figures are in the note with their kind, and the replacement caveat is there.
    ['AeroLink', String(row.count), row.od, String(row.weight), 'drumM', 'purchased'].forEach(function (needle) {
      assert.ok(part.notes.indexOf(needle) !== -1, row.model + ' note must name "' + needle + '"');
    });
    assert.ok(part.sourceUrl.indexOf('AeroLink') !== -1, row.model + ' cites the AeroLink sheet');
  });
});

test('96 fibres address as eight tubes of twelve, 216 as eighteen', function () {
  const p96 = registry.get('cable', 'g652d-fig8-aerial-96');
  const last = fiber.addressFor(96, p96);
  assert.strictEqual(last.tube, 8, '96 / 12 = 8 tube positions');
  assert.strictEqual(last.fiber, 12);
  assert.strictEqual(last.label, 'T08-F12');
  const p216 = registry.get('cable', 'g652d-fig8-aerial-216');
  assert.strictEqual(fiber.addressFor(216, p216).label, 'T18-F12', '216 = eighteen tubes of twelve');
});

test('a 72-strand aerial span buys one 72, not two 48s', function () {
  const beforeTree = tree(AERIAL, 36);
  const before = widestSpan(beforeTree.plant);
  assert.strictEqual(before.strands.length, 72, 'the widest span carries 72 strands');
  assert.strictEqual(before.cable, 'g652d-fig8-aerial-48');
  assert.strictEqual(before.bundles, 2, 'two 48s carry the span before the rung exists');

  const after = widestSpan(tree(AERIAL_WITH, 36).plant);
  assert.strictEqual(after.strands.length, 72);
  assert.strictEqual(after.cable, 'g652d-fig8-aerial-72', 'one 72-fibre cable carries it');
  assert.strictEqual(after.bundles, 1, 'no parallel pull');

  const t = tree(AERIAL_WITH, 36);
  const bundled = t.plant.spans.filter(function (s) { return (s.bundles || 1) > 1 && s.cable.indexOf('drop') === -1; });
  assert.strictEqual(bundled.length, 0, 'no aerial span bundles any more: ' +
    JSON.stringify(bundled.map(function (s) { return s.id + ' ' + s.cable + ' x' + s.bundles; })));
  // The second 48 was a whole cable of glass on the same span: cable metres and fibre-metres fall.
  // Measured on this estate: 932.6 m of cable and 38,187.8 fibre-metres before the rung, 643.9 m and
  // 31,259.0 after it. Compared against the same estate run without the rung, so an unrelated change
  // to the route or the taper moves both figures rather than failing this assertion for the wrong reason.
  assert.ok(t.metrics.cableM < beforeTree.metrics.cableM, 'cable metres fall: ' + t.metrics.cableM +
    ' against ' + beforeTree.metrics.cableM);
  assert.ok(t.metrics.fibreMetres < beforeTree.metrics.fibreMetres, 'fibre-metres fall: ' + t.metrics.fibreMetres +
    ' against ' + beforeTree.metrics.fibreMetres);
});

test('cableFor answers each band with the smallest rung that fits', function () {
  const pick = function (n) { return design.cableFor(n, AERIAL_WITH, registry).model; };
  assert.strictEqual(pick(48), 'g652d-fig8-aerial-48', '48 fits 48 - the rung displaces nothing smaller');
  assert.strictEqual(pick(49), 'g652d-fig8-aerial-72', '49 overflows 48');
  assert.strictEqual(pick(72), 'g652d-fig8-aerial-72');
  assert.strictEqual(pick(84), 'g652d-fig8-aerial-96', 'the sheet prints 84..96');
  assert.strictEqual(pick(108), 'g652d-fig8-aerial-144', 'the sheet prints 108..144');
  assert.strictEqual(pick(156), 'g652d-fig8-aerial-216', 'the sheet prints 156..216');
  assert.strictEqual(pick(216), 'g652d-fig8-aerial-216', '216 is the sheet top count');
  // Above 216 the sheet prints nothing, so the builder bundles the largest rung - and warns.
  assert.strictEqual(pick(217), 'g652d-fig8-aerial-216', '217 bundles 2 x 216');
});

test('the new rungs re-rank no default design: DEFAULT_LADDER names no aerial cable', function () {
  const ladder = design.DEFAULTS.ladder;
  SHEET.forEach(function (row) {
    assert.strictEqual(ladder.indexOf(row.model), -1, row.model + ' must not enter the default ladder');
  });
});

done();
