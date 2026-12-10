'use strict';
// The direct-buried family's own ecatalog page prints 12 through 288 F in OS2, but the catalogue stopped
// at 72 and g652d-armoured-72's note said so was the family ceiling. It was not: 096EU5-T4101D20 and
// 144EU5-T4101D20 are the same ALTOS gel-free, double-jacket, single-armored family, and cableFor answers
// with the SMALLEST cable that fits and bundles only when nothing does, so every buried span above 72
// strands was bought as 2 x 72 - two reels, two joints and 144 fibres of armoured glass for a live count
// the route already knew. This suite is the driven evidence for the two rows' notes.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;

// The armoured ladder before these rows, and after them.
const BEFORE = ['g652d-armoured-72', 'g652d-armoured-60', 'g652d-armoured-48',
  'g652d-armoured-36', 'g652d-armoured-24', 'g652d-armoured-12'];
const LADDER = ['g652d-armoured-144', 'g652d-armoured-96'].concat(BEFORE);

// Houses on one line, `step` degrees of latitude apart; an active tree puts two strands per house on
// the root span. 45 houses at 10 m keeps the longest run inside a 10GBASE-LR budget.
function estate(n, step) {
  const points = [];
  for (let i = 0; i < n; i++) points.push({ label: 'H' + (i + 1), lat: 51.5 + i * step, lon: -0.1 });
  return points;
}
const HEAD_END = { lat: 51.4998, lon: -0.1002, name: 'PoP' };

function tree(out) {
  return (out.candidates || []).filter(function (c) { return c.technology === 'active-tree' && c.feasible; })[0];
}
function widest(t) {
  return t.plant.spans.slice().sort(function (a, b) { return b.strands.length - a.strands.length; })[0];
}
function bundledSpans(t) {
  return t.plant.spans.filter(function (s) { return (s.bundles || 1) > 1; });
}

test('the two rows are the sheet: 96 F in eight tubes, 144 F in twelve', function () {
  // Corning ALTOS double-jacket single-armored: 096EU5-T4101D20 is 8 active tubes of 12 at 16.0 mm and
  // 219 kg/km, 144EU5-T4101D20 is 12 tubes at 19.7 mm and 318 kg/km; both publish MAXIMUM attenuation
  // 0.4 / 0.4 / 0.3 dB/km at 1310 / 1383 / 1550 nm, so the row charges the catalogue typicals like
  // every other G.652.D cable here.
  [['g652d-armoured-96', 96, 8, /096EU5-T4101D20$/],
    ['g652d-armoured-144', 144, 12, /144EU5-T4101D20$/]].forEach(function (row) {
    const part = registry.get('cable', row[0]);
    assert.strictEqual(part.fiberCount, row[1], row[0] + ' fibre count');
    assert.strictEqual(part.fibersPerTube, 12, row[0] + ' is 12 fibres a tube');
    assert.strictEqual(fiber.tubeCount(row[1], part), row[2], row[1] + ' / 12 = ' + row[2] + ' tubes');
    assert.strictEqual(part.construction, 'loose-tube', row[0] + ' construction');
    assert.strictEqual(part.fiberStandard, 'G.652.D', row[0] + ' fibre standard');
    assert.strictEqual(part.vendor, 'Corning', row[0] + ' vendor');
    assert.deepStrictEqual(part.use, ['feeder', 'distribution'], row[0] + ' is feeder and distribution, never drop');
    assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 },
      row[0] + ' attenuation row');
    assert.strictEqual(part.drumM, 2000, row[0] + ' carries the catalogue reel, not a Corning put-up');
    assert.ok(row[3].test(part.sourceUrl), row[0] + ' cites its own Corning part number: ' + part.sourceUrl);
    const check = engine.parts.validateSpec(part);
    assert.ok(check.ok, row[0] + ' validates: ' + check.errors.join('; '));
  });
});

test('a 73-96 strand buried span is one 96, not two 72s', function () {
  assert.strictEqual(design.cableForSpan(96, 600, BEFORE, registry).model, 'g652d-armoured-72',
    'the rung the family had, and it does not fit: 96 > 72, so the build bundles it');
  assert.strictEqual(design.cableForSpan(73, 600, LADDER, registry).model, 'g652d-armoured-96',
    '73 strands are seven 12-fibre tubes, so the 96 is the smallest that fits');
  assert.strictEqual(design.cableForSpan(96, 600, LADDER, registry).model, 'g652d-armoured-96',
    '96 strands are all eight tubes');
  assert.strictEqual(design.cableForSpan(97, 600, LADDER, registry).model, 'g652d-armoured-144',
    '97 strands do not fit eight tubes');
  assert.strictEqual(design.cableForSpan(144, 600, LADDER, registry).model, 'g652d-armoured-144',
    '144 strands are all twelve tubes');
  assert.strictEqual(design.cableForSpan(72, 600, LADDER, registry).model, 'g652d-armoured-72',
    'the new rungs do not hijack a span the 72 already fits');
});

test('45 houses (90 strands) bury one 96 instead of nine parallel 72s', function () {
  // Measured before: the widest span is 2 x g652d-armoured-72 for 90 live strands, NINE of the ninety
  // spans bundle, and the plant bills 799.4 m of cable / 40,492.8 fibre-metres.
  // After: one g652d-armoured-96, no span bundles, 661.6 m / 33,878.4 fibre-metres.
  const before = tree(design.synthesise(estate(45, 0.0001), { headEnd: HEAD_END, technology: 'active', ladder: BEFORE }, registry));
  assert.ok(before, 'the 45-house active tree is feasible on the old ladder');
  assert.strictEqual(widest(before).strands.length, 90, '45 houses x 2 strands');
  assert.strictEqual(widest(before).cable, 'g652d-armoured-72', 'the old ladder bundles its largest rung');
  assert.strictEqual(bundledSpans(before).length, 9, 'nine spans exceeded 72 strands');

  const after = tree(design.synthesise(estate(45, 0.0001), { headEnd: HEAD_END, technology: 'active', ladder: LADDER }, registry));
  assert.ok(after, 'the same estate is feasible on the completed ladder');
  assert.strictEqual(bundledSpans(after).length, 0, 'no span is bought as parallel cables');
  assert.strictEqual(widest(after).cable, 'g652d-armoured-96', '90 strands are seven and a half tubes');
  assert.ok(after.metrics.cableM < before.metrics.cableM, 'fewer metres of cable: ' +
    after.metrics.cableM + ' against ' + before.metrics.cableM);
  assert.ok(after.metrics.fibreMetres < before.metrics.fibreMetres, 'fewer fibre-metres: ' +
    after.metrics.fibreMetres + ' against ' + before.metrics.fibreMetres);
});

test('60 houses (120 strands) bury one 144 instead of twenty-four parallel 72s', function () {
  // Measured before: the widest span is 2 x g652d-armoured-72 for 120 live strands, TWENTY-FOUR of the
  // hundred and twenty spans bundle, and the plant bills 1,213.4 m / 69,400.8 fibre-metres.
  // After: one g652d-armoured-144, no span bundles, 876.1 m / 61,740 fibre-metres.
  const before = tree(design.synthesise(estate(60, 0.0001), { headEnd: HEAD_END, technology: 'active', ladder: BEFORE }, registry));
  assert.ok(before, 'the 60-house active tree is feasible on the old ladder');
  assert.strictEqual(widest(before).strands.length, 120, '60 houses x 2 strands');
  assert.strictEqual(bundledSpans(before).length, 24, 'twenty-four spans exceeded 72 strands');

  const after = tree(design.synthesise(estate(60, 0.0001), { headEnd: HEAD_END, technology: 'active', ladder: LADDER }, registry));
  assert.ok(after, 'the same estate is feasible on the completed ladder');
  assert.strictEqual(bundledSpans(after).length, 0, 'no span is bought as parallel cables');
  assert.strictEqual(widest(after).cable, 'g652d-armoured-144', '120 strands are ten tubes');
  assert.ok(after.metrics.cableM < before.metrics.cableM, 'fewer metres of cable: ' +
    after.metrics.cableM + ' against ' + before.metrics.cableM);
});

test('above 144 the design still bundles and says so, and the 72 no longer claims the ceiling', function () {
  // 73 houses x 2 = 146 strands, on the ladder this suite passes - which stops at 144 by construction, so
  // 146 strands are 2 x 144 and a warning. That is the scenario the LADDER here names, not a claim about
  // the catalogue: g652d-armoured-216 and g652d-armoured-288 were added later and carry this span as one
  // cable (test/parts-armoured-216-288.test.js drives that). The 7.8 m spacing keeps the far house inside
  // the 3 dB margin - at 10 m the same estate fails on headroom, not on cable.
  const t = tree(design.synthesise(estate(73, 0.00007), { headEnd: HEAD_END, technology: 'active', ladder: LADDER }, registry));
  assert.ok(t, 'the 73-house active tree is feasible');
  assert.strictEqual(widest(t).strands.length, 146, '73 houses x 2 strands');
  assert.strictEqual(widest(t).cable, 'g652d-armoured-144', 'the largest rung this catalogue claims');
  assert.ok((widest(t).bundles || 1) > 1, '146 strands over 144 fibres is a parallel pull');
  assert.ok((t.warnings || []).some(function (w) { return w.indexOf('parallel cables') !== -1; }),
    'the design names the parallel pull: ' + (t.warnings || []).join(' | '));

  // The sentence this pair of rows corrects, checked so it cannot come back.
  const seventyTwo = registry.get('cable', 'g652d-armoured-72');
  assert.strictEqual(seventyTwo.notes.indexOf('the largest single armoured cable that band is published in'), -1,
    'g652d-armoured-72 no longer claims 72 is the family ceiling');
  assert.ok(seventyTwo.notes.indexOf('g652d-armoured-96') !== -1, 'and names the rungs that correct it');
});

done();
