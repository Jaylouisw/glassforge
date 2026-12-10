'use strict';
// The ALTOS gel-free, double-jacket, single-armored family page prints 192, 216 and 288 F in OS2, and the
// armoured ladder here stopped at 144 - g652d-armoured-96's note said the rungs above 144 were deliberately
// not claimed. cableFor answers with the SMALLEST cable that fits and the builder bills a bundle per cable
// only when nothing fits, so every buried span above 144 strands was bought as 2 x 144 and the same span's
// metres were billed twice. This suite is the driven evidence for the 216 and 288 rows' notes.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;

// The armoured ladder before these rows, and after them.
const BEFORE = ['g652d-armoured-144', 'g652d-armoured-96', 'g652d-armoured-72', 'g652d-armoured-60',
  'g652d-armoured-48', 'g652d-armoured-36', 'g652d-armoured-24', 'g652d-armoured-12'];
const LADDER = ['g652d-armoured-288', 'g652d-armoured-216'].concat(BEFORE);

// A grid keeps the tree shallow enough for an active tree to stay inside the 3 dB margin at these counts;
// a straight line of the same houses is a cascade of splices and fails on headroom, not on cable.
function grid(cols, rows, step) {
  const points = [];
  let n = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) points.push({ label: 'H' + (++n), lat: 51.5 + r * step, lon: -0.1 + c * step });
  }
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

test('the two rows are the sheet: 216 F in eighteen tubes, 288 F in twenty-four', function () {
  // Corning ALTOS double-jacket single-armored, single-mode OS2, performance option 01: 216EU5-T4101D20 is
  // 18 active tubes of 12 at 19.9 mm and 312 kg/km, 288EU5-T4101D20 is 24 tubes at 22.2 mm and 384 kg/km;
  // both publish MAXIMUM attenuation 0.4 / 0.4 / 0.3 dB/km at 1310 / 1383 / 1550 nm, so the row charges the
  // catalogue typicals like every other G.652.D cable here.
  [['g652d-armoured-216', 216, 18, /216EU5-T4101D20$/],
    ['g652d-armoured-288', 288, 24, /288EU5-T4101D20$/]].forEach(function (row) {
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
    assert.ok(part.notes.indexOf('must be replaced') !== -1 || part.notes.indexOf('Replace this row') !== -1,
      row[0] + ' carries the replacement caveat');
    const check = engine.parts.validateSpec(part);
    assert.ok(check.ok, row[0] + ' validates: ' + check.errors.join('; '));
  });
});

test('145-216 strands is one 216, 217-288 is one 288, and 144 still buys the 144', function () {
  // cableFor answers with the SMALLEST cable that fits, so the new rungs must not hijack a smaller span.
  assert.strictEqual(design.cableForSpan(144, 600, BEFORE, registry).model, 'g652d-armoured-144',
    'the top rung before these rows');
  assert.strictEqual(design.cableForSpan(145, 600, BEFORE, registry).model, 'g652d-armoured-144',
    'before: 145 strands do not fit 144, so the build bundles the largest rung');
  assert.strictEqual(design.cableForSpan(200, 600, LADDER, registry).model, 'g652d-armoured-216',
    '200 strands are seventeen tubes');
  assert.strictEqual(design.cableForSpan(216, 600, LADDER, registry).model, 'g652d-armoured-216',
    '216 strands are all eighteen tubes');
  assert.strictEqual(design.cableForSpan(217, 600, LADDER, registry).model, 'g652d-armoured-288',
    '217 strands do not fit eighteen tubes');
  assert.strictEqual(design.cableForSpan(288, 600, LADDER, registry).model, 'g652d-armoured-288',
    '288 strands are all twenty-four tubes');
  assert.strictEqual(design.cableForSpan(144, 600, LADDER, registry).model, 'g652d-armoured-144',
    'the new rungs do not hijack a span the 144 already fits');
});

test('100 houses (200 strands) buy one 216 instead of two 144s billed for the same span', function () {
  // Measured before on this engine: the widest span is 2 x g652d-armoured-144 for 200 live strands,
  // THREE of the two hundred spans bundle, and the plant bills 1,507.8 m of cable over a 1,553.0 m
  // design length - the 71.4 m above the design is the second reel of those spans, billed twice.
  // After: one g652d-armoured-216, no span bundles, 1,436.4 m over 1,479.5 m. (Before the coordinate
  // tie-break behind gh#479 the same estate was a comb whose trunk bundled on twenty-one spans; the
  // 216 row answers the high-strand spans the same way, on a shorter list of them.)
  const before = tree(design.synthesise(grid(10, 10, 0.00015), { headEnd: HEAD_END, technology: 'active', ladder: BEFORE }, registry));
  assert.ok(before, 'the 100-house active tree is feasible on the old ladder');
  assert.strictEqual(widest(before).strands.length, 200, '100 houses x 2 strands');
  assert.strictEqual(widest(before).cable, 'g652d-armoured-144', 'the old ladder bundles its largest rung');
  assert.strictEqual(bundledSpans(before).length, 3, 'three spans exceeded 144 strands');

  const after = tree(design.synthesise(grid(10, 10, 0.00015), { headEnd: HEAD_END, technology: 'active', ladder: LADDER }, registry));
  assert.ok(after, 'the same estate is feasible on the completed ladder');
  assert.strictEqual(bundledSpans(after).length, 0, 'no span is bought as parallel cables');
  assert.strictEqual(widest(after).cable, 'g652d-armoured-216', '200 strands are sixteen and two thirds tubes');
  // 1,507.8 - 71.4 = 1,436.4 m: the duplicate length of the 3 bundled spans disappears with the bundle.
  assert.strictEqual(after.metrics.cableM, 1436.4, 'cable bill, metres (' + after.metrics.cableM + ')');
  assert.strictEqual(before.metrics.cableM, 1507.8, 'cable bill before, metres (' + before.metrics.cableM + ')');
  assert.ok(after.metrics.fibreMetres < before.metrics.fibreMetres, 'fewer purchased fibre-metres: ' +
    after.metrics.fibreMetres + ' against ' + before.metrics.fibreMetres);
});

test('144 houses (288 strands) buy one 288 instead of five parallel 144s', function () {
  // Measured before on this engine: the widest span is 2 x g652d-armoured-144 for 288 live strands, FIVE of
  // the 288 spans bundle, and the plant bills 2,768.2 m over 2,851.2 m of design length - the 83.0 m above
  // the design is the second reel, billed twice. After: one g652d-armoured-288, 2,630.0 m over 2,708.9 m.
  // (Before the coordinate tie-break behind gh#479 the same estate bundled on twenty-three spans.)
  const before = tree(design.synthesise(grid(16, 9, 0.0002), { headEnd: HEAD_END, technology: 'active', ladder: BEFORE }, registry));
  assert.ok(before, 'the 144-house active tree is feasible on the old ladder');
  assert.strictEqual(widest(before).strands.length, 288, '144 houses x 2 strands');
  assert.strictEqual(bundledSpans(before).length, 5, 'five spans exceeded 144 strands');

  const after = tree(design.synthesise(grid(16, 9, 0.0002), { headEnd: HEAD_END, technology: 'active', ladder: LADDER }, registry));
  assert.ok(after, 'the same estate is feasible on the completed ladder');
  assert.strictEqual(bundledSpans(after).length, 0, 'no span is bought as parallel cables');
  assert.strictEqual(widest(after).cable, 'g652d-armoured-288', '288 strands are all twenty-four tubes');
  assert.strictEqual(after.metrics.cableM, 2630, 'cable bill, metres (' + after.metrics.cableM + ')');
  assert.strictEqual(before.metrics.cableM, 2768.2, 'cable bill before, metres (' + before.metrics.cableM + ')');
});

test('above 288 the design still bundles 2 x 288 and says so', function () {
  // 145 houses x 2 = 290 strands: the family prints no 384 or 432 EU5, so the honest answer is 2 x 288 and a
  // warning rather than a third invented rung. The 15 m grid keeps the far house inside the 3 dB margin.
  const t = tree(design.synthesise(grid(29, 5, 0.00015), { headEnd: HEAD_END, technology: 'active', ladder: LADDER }, registry));
  assert.ok(t, 'the 145-house active tree is feasible');
  assert.strictEqual(widest(t).strands.length, 290, '145 houses x 2 strands');
  assert.strictEqual(widest(t).cable, 'g652d-armoured-288', 'the top rung this catalogue claims');
  assert.ok((widest(t).bundles || 1) > 1, '290 strands over 288 fibres is a parallel pull');
  assert.ok((t.warnings || []).some(function (w) { return w.indexOf('parallel cables') !== -1; }),
    'the design names the parallel pull: ' + (t.warnings || []).join(' | '));

  // The 146-strand span the 96/144 suite left bundling is one cable on the completed ladder: that suite's own
  // ladder stops at 144, so its assertion still holds - what changed is that the gap is now closeable.
  assert.strictEqual(design.cableForSpan(146, 600, LADDER, registry).model, 'g652d-armoured-216',
    '146 strands are thirteen tubes, so the 216 carries them');
});

done();
