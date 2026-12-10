'use strict';
// The Corning ALTOS armoured family page prints 192, 216 and 288 F in OS2; the catalogue carried 216 and
// 288 and skipped 192, while its own notes said the count was unclaimed. cableFor answers with the
// SMALLEST cable that fits, so every buried span from 145 to 192 strands bought a 216 - between 24 and
// 71 fibres of glass the route never uses - and a span above 144 bundled 2 x 144 and billed the shared
// length twice. This suite is the driven evidence for the 192 row notes and for the corrected sentences
// in g652d-armoured-72 / -144 / -216.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const fiber = engine.fiber;

// The armoured ladder as it stood, and with the 192 rung in it.
const BEFORE = ['g652d-armoured-216', 'g652d-armoured-288', 'g652d-armoured-144', 'g652d-armoured-96',
  'g652d-armoured-72', 'g652d-armoured-60', 'g652d-armoured-48', 'g652d-armoured-36',
  'g652d-armoured-24', 'g652d-armoured-12'];
const LADDER = ['g652d-armoured-192'].concat(BEFORE);

// A grid keeps the tree shallow enough for an active tree to stay inside the 3 dB margin at this count.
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

test('the row is the sheet: 192 F as sixteen live tubes plus two fillers in eighteen positions', function () {
  // Corning 192EU5-T4101D20, ALTOS gel-free double-jacket single-armored, OS2 performance option 01:
  // 16 active 12-fibre tubes + 2 filling elements in 18 tube positions, 19.9 mm, 312 kg/km - the same
  // jacket as 216EU5-T4101D20, which fills all eighteen positions with live tubes. Maxima 0.4 / 0.4 /
  // 0.3 dB/km at 1310 / 1383 / 1550 nm, so the row charges the catalogue typicals like its siblings.
  const part = registry.get('cable', 'g652d-armoured-192');
  assert.ok(part, 'g652d-armoured-192 is in the catalogue');
  assert.strictEqual(part.fiberCount, 192, 'fibre count');
  assert.strictEqual(part.fibersPerTube, 12, '12 fibres a tube, not the duct ladder 8 x 24 build');
  assert.strictEqual(fiber.tubeCount(192, part), 16, '192 / 12 = 16 live tubes, two of eighteen positions are fillers');
  assert.strictEqual(part.construction, 'loose-tube', 'construction');
  assert.strictEqual(part.fiberStandard, 'G.652.D', 'fibre standard');
  assert.strictEqual(part.vendor, 'Corning', 'vendor');
  assert.deepStrictEqual(part.use, ['feeder', 'distribution'], 'feeder and distribution, never drop');
  assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 },
    'the catalogue typical row, not the sheet maxima (0.4 / 0.4 / 0.3)');
  assert.strictEqual(part.drumM, 2000, 'the catalogue reel, not a Corning put-up');
  assert.ok(/192EU5-T4101D20$/.test(part.sourceUrl), 'cites its own Corning part number: ' + part.sourceUrl);
  assert.ok(part.notes.indexOf('replace this row with the cable actually purchased') !== -1,
    'carries the replacement caveat');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'validates: ' + check.errors.join('; '));
  assert.strictEqual(check.warnings.length, 0, 'validates without a warning: ' + check.warnings.join('; '));
});

test('145-192 strands is one 192, and the rung does not hijack a span the 144 fits', function () {
  // cableFor answers with the SMALLEST cable that fits: 145 strands do not fit 144, and before this row
  // the next rung up was 216 - 71 spare fibres on a 145-strand span.
  assert.strictEqual(design.cableForSpan(144, 600, LADDER, registry).model, 'g652d-armoured-144',
    '144 still buys the 144');
  assert.strictEqual(design.cableForSpan(145, 600, BEFORE, registry).model, 'g652d-armoured-216',
    'before: 145 strands buy the next rung the catalogue had');
  assert.strictEqual(design.cableForSpan(145, 600, LADDER, registry).model, 'g652d-armoured-192',
    '145 strands are thirteen tubes');
  assert.strictEqual(design.cableForSpan(192, 600, LADDER, registry).model, 'g652d-armoured-192',
    '192 strands are all sixteen live tubes');
  assert.strictEqual(design.cableForSpan(193, 600, LADDER, registry).model, 'g652d-armoured-216',
    '193 strands do not fit sixteen tubes');
  assert.strictEqual(design.cableForSpan(217, 600, LADDER, registry).model, 'g652d-armoured-288',
    'the 192 does not disturb the 216/288 boundary');
});

test('81 houses (162 strands) buy one 192 where the 216 rung was 24 fibres too wide', function () {
  // Measured on this engine: the widest span of nine by nine houses is 162 strands. Before this row that
  // span took g652d-armoured-216 - 24 spare fibres - and after it takes g652d-armoured-192. The cable
  // bill is the same route length either way, 1,172.4 m; what moves is the glass bought for it,
  // 35,654.4 -> 34,900.8 fibre-metres, i.e. 31.4 m of span x 24 fibres no longer purchased.
  // (The 2 x 144 bundle this count used to draw belongs to gh#387's suite: it was closed by the 216 rung.)
  const before = tree(design.synthesise(grid(9, 9, 0.00015), { headEnd: HEAD_END, technology: 'active', ladder: BEFORE }, registry));
  assert.ok(before, 'the 81-house active tree is feasible on the old ladder');
  assert.strictEqual(widest(before).strands.length, 162, '81 houses x 2 strands');
  assert.strictEqual(widest(before).cable, 'g652d-armoured-216', 'before: the smallest rung above 144');
  assert.strictEqual(before.metrics.cableM, 1172.4, 'cable bill before, metres (' + before.metrics.cableM + ')');
  assert.strictEqual(before.metrics.fibreMetres, 35654.4, 'fibre-metres before (' + before.metrics.fibreMetres + ')');

  const after = tree(design.synthesise(grid(9, 9, 0.00015), { headEnd: HEAD_END, technology: 'active', ladder: LADDER }, registry));
  assert.ok(after, 'the same estate is feasible on the completed ladder');
  assert.strictEqual(widest(after).cable, 'g652d-armoured-192', '162 strands are thirteen and a half tubes');
  assert.strictEqual(widest(after).bundles || 1, 1, 'one cable, not a parallel pull');
  assert.strictEqual(after.metrics.cableM, 1172.4, 'the route length is unchanged (' + after.metrics.cableM + ')');
  // 35,654.4 - 34,900.8 = 753.6 fibre-metres: 31.4 m of that span x the 24 spare fibres the 216 carried.
  assert.strictEqual(after.metrics.fibreMetres, 34900.8, 'fibre-metres (' + after.metrics.fibreMetres + ')');
  assert.ok(after.metrics.fibreMetres < before.metrics.fibreMetres, 'fewer purchased fibre-metres');
});

test('the family notes no longer say 192 is unclaimed', function () {
  // g652d-armoured-72 / -144 / -216 each argued the count away, and -72 and -216 argued it because the
  // stranded loose-tube ladder skipped it too - which stopped being true when g652d-loose-192 landed.
  ['g652d-armoured-72', 'g652d-armoured-144', 'g652d-armoured-216'].forEach(function (model) {
    const notes = registry.get('cable', model).notes;
    assert.ok(notes.indexOf('g652d-armoured-192') !== -1, model + ' names the rung that claims 192');
    assert.ok(notes.indexOf('192 is not claimed') === -1, model + ' no longer says 192 is unclaimed');
  });
  assert.ok(registry.get('cable', 'g652d-loose-192'), 'the duct ladder claims 192 too, so the old excuse is gone');
});

done();
