'use strict';
// The direct-buried family stopped at 48F while its own spec sheet prints a 12-72 F band (the family
// page prints 12-288 F; these three rungs are the six-tube build), so the two
// counts above 48 - and the count between 24 and 48 - were bought wrong rather than refused loudly:
//
//   36 strands buried  -> g652d-armoured-48   (12 fibres of armoured glass and 12 splice seats spare)
//   60 strands buried  -> 2 x g652d-armoured-48 (96 fibres of cable, two reels, two joints)
//   72 strands buried  -> 2 x g652d-armoured-48 (the largest armoured rung there was)
//
// cableFor answers with the SMALLEST cable that fits and bundles only when nothing fits, so each of
// those is a silent overbuy or a parallel pull - not an error a user sees. The duct and aerial
// families already carry their 36F and 60F rungs for the same reason (g652d-loose-36/60,
// g652d-adss-36/60); this suite is the driven evidence for the three armoured rows' notes, not a
// second reading of their prose.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;

// An armoured ladder as a buried-only caller would stock it before these rows, and with them.
const BEFORE = ['g652d-armoured-48', 'g652d-armoured-24', 'g652d-armoured-12'];
const LADDER = ['g652d-armoured-72', 'g652d-armoured-60', 'g652d-armoured-48',
  'g652d-armoured-36', 'g652d-armoured-24', 'g652d-armoured-12'];

// Houses 20 m apart on one line; every house is two strands in an active tree, so n houses put
// 2n strands on the root span.
function estate(n) {
  const points = [];
  for (let i = 0; i < n; i++) points.push({ label: 'H' + (i + 1), lat: 51.5 + i * 0.00018, lon: -0.1 });
  return points;
}
const HEAD_END = { lat: 51.4998, lon: -0.1002, name: 'PoP' };

function treeOf(out) {
  return (out.candidates || []).filter(function (c) { return c.technology === 'active-tree'; })[0];
}

// Named for the six-tube build of the family page; g652d-armoured-96/144 are the same family's
// eight- and twelve-tube rungs and are checked in test/parts-armoured-96-144.test.js.
test('the armoured rows are 12-fibre tubes inside the printed 12-72 F six-tube band', function () {
  // Corning 036/060/072EU5-T4101D20: 3, 5 and 6 active tubes of 12 in six tube positions, 14.3 mm,
  // 179 kg/km, maximum attenuation 0.4 / 0.4 / 0.3 dB/km at 1310 / 1383 / 1550 nm.
  [['g652d-armoured-36', 36, 3], ['g652d-armoured-60', 60, 5], ['g652d-armoured-72', 72, 6]].forEach(function (row) {
    const model = row[0], count = row[1], tubes = row[2];
    const part = registry.get('cable', model);
    assert.strictEqual(part.fiberCount, count, model + ' fibre count');
    assert.strictEqual(part.fibersPerTube, 12, model + ' is 12 fibres a tube');
    assert.strictEqual(part.construction, 'loose-tube', model + ' construction');
    assert.strictEqual(part.fiberStandard, 'G.652.D', model + ' fibre standard');
    assert.deepStrictEqual(part.use, ['feeder', 'distribution'], model + ' is feeder and distribution, never drop');
    assert.strictEqual(part.vendor, 'Corning', model + ' vendor');
    // The sheet publishes MAXIMA (0.4 / 0.4 / 0.3 at 1310 / 1383 / 1550); the row charges the
    // catalogue typical installed row, exactly as g652d-armoured-12/24/48 do.
    assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 },
      model + ' attenuation row');
    assert.strictEqual(fiber.tubeCount(count, part), tubes, count + ' / 12 = ' + tubes + ' tubes');
    assert.ok(/^0(36|60|72)EU5-T4101D20$/.test(part.sourceUrl.split('/').pop()),
      model + ' cites its own Corning part number: ' + part.sourceUrl);
    const check = engine.parts.validateSpec(part);
    assert.ok(check.ok, model + ' validates: ' + check.errors.join('; '));
  });
});

test('a 25-36 strand buried span buys 36, not 48 - and 37 still buys 48', function () {
  // Before: 36 fibres over 600 m answered the 48 (the only rung above 24). 12 fibres of armoured
  // cable and 12 splice seats are what "smallest that fits" cost when the rung was missing.
  assert.strictEqual(design.cableForSpan(36, 600, BEFORE, registry).model, 'g652d-armoured-48',
    'the rung the family had for a 36-strand buried span');
  assert.strictEqual(design.cableForSpan(36, 600, LADDER, registry).model, 'g652d-armoured-36',
    '36 strands are three 12-fibre tubes');
  // The band boundary is arithmetic, not a preference: 37 strands need a fourth tube, so 48.
  assert.strictEqual(design.cableForSpan(37, 600, LADDER, registry).model, 'g652d-armoured-48',
    '37 strands do not fit three tubes');
});

test('49-60 and 61-72 strands bury one cable, not two 48s', function () {
  assert.strictEqual(design.cableForSpan(60, 600, BEFORE, registry).model, 'g652d-armoured-48',
    '60 strands answered by the 48 before the rows existed');
  assert.strictEqual(design.cableForSpan(60, 600, LADDER, registry).model, 'g652d-armoured-60',
    '60 strands are five 12-fibre tubes');
  assert.strictEqual(design.cableForSpan(72, 600, BEFORE, registry).model, 'g652d-armoured-48');
  assert.strictEqual(design.cableForSpan(72, 600, LADDER, registry).model, 'g652d-armoured-72',
    '72 strands are all six tube positions');
  assert.strictEqual(design.cableForSpan(73, 600, LADDER, registry).model, 'g652d-armoured-72',
    '73 strands still answer the largest rung and bundle - the band has no 84 F cable');
});

test('a 25-house buried design pulls one 60 F cable instead of 2 x 48', function () {
  // 25 houses x 2 strands = 50 strands on the root span. Measured: BEFORE answers
  // s-root-d1 as 2 x g652d-armoured-48; LADDER answers it as one g652d-armoured-60 with no bundled
  // span at all, and the 25-36 strand spans below it on g652d-armoured-36.
  const before = treeOf(design.synthesise(estate(25), { headEnd: HEAD_END, technology: 'active', ladder: BEFORE }, registry));
  assert.ok(before && before.feasible, 'the 25-house active tree is feasible');
  const beforeBundled = before.plant.spans.filter(function (s) { return (s.bundles || 1) > 1; });
  assert.strictEqual(beforeBundled.length, 1, 'the old ladder bundled exactly the root span');
  assert.strictEqual(beforeBundled[0].cable, 'g652d-armoured-48');

  const after = treeOf(design.synthesise(estate(25), { headEnd: HEAD_END, technology: 'active', ladder: LADDER }, registry));
  assert.ok(after && after.feasible, 'the same estate is feasible on the completed ladder');
  const bundled = after.plant.spans.filter(function (s) { return (s.bundles || 1) > 1; });
  assert.strictEqual(bundled.length, 0, 'no span is bought as parallel cables');
  const root = after.plant.spans.slice().sort(function (a, b) { return b.strands.length - a.strands.length; })[0];
  assert.ok(root.strands.length > 48, 'the widest span carries more than 48 strands: ' + root.strands.length);
  assert.strictEqual(root.cable, 'g652d-armoured-60', '50 strands are five tubes');
});

test('above the band the design still bundles and says which rung to add', function () {
  // 37 houses x 2 = 74 strands: more than this ladder's largest rung, so 2 x 72 and a warning. This
  // suite said 'more than the family's 72 F ceiling' until 2026-12-07; the family prints 96, 144, 192,
  // 216 and 288 as well, and with g652d-armoured-96 in the ladder the same 74 strands are one cable
  // (parts-armoured-96-144). The LADDER below is deliberately the pre-96 one, so this stays a test of
  // what bundling looks like when no rung fits.
  const tree = treeOf(design.synthesise(estate(37), { headEnd: HEAD_END, technology: 'active', ladder: LADDER }, registry));
  assert.ok(tree && tree.feasible, 'the 37-house active tree is feasible');
  const widest = tree.plant.spans.slice().sort(function (a, b) { return b.strands.length - a.strands.length; })[0];
  assert.strictEqual(widest.strands.length, 74, '37 houses x 2 strands');
  assert.strictEqual(widest.cable, 'g652d-armoured-72', 'the band ceiling is the cable');
  assert.ok((widest.bundles || 1) > 1, '74 strands over 72 fibres is a parallel pull');
  const warned = (tree.warnings || []).some(function (w) { return w.indexOf('parallel cables') !== -1; });
  assert.ok(warned, 'the design names the parallel pull: ' + (tree.warnings || []).join(' | '));
});

done();
