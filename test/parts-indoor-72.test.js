'use strict';
// The indoor family stocked 12, 24 and 48 fibres and stopped there, and design.cableFor answers the
// LARGEST rung when nothing fits rather than refusing. So a 49-72 fibre riser was answered by
// g657a2-indoor-48 and the builder set bundles = ceil(fibres / 48): two 48F cables on every span that
// carried it, and twice the length on that BOM line, with no indoor product above 48 in the catalogue
// at all. Belden's GIMTF family prints the 72F member (six subunits of twelve, 20.9 mm, 384 kg/km,
// CPR Dca), so this suite is the driven evidence for g657a2-indoor-72's note, not a second reading of
// its prose.
// Figures: Belden GIMTF72 technical data sheet, rev 0.88 (2024-09-17) - 0.40 dB/km max at 1310 nm and
// 0.30 dB/km max at 1550/1625 nm; the row carries the catalogue's typical installed 0.35 / 0.22 / 0.21,
// 1490 nm interpolated.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const RUNG = 'g657a2-indoor-72';
const BELOW = ['g657a2-indoor-48', 'g657a2-indoor-24', 'g657a2-indoor-12'];
const LADDER = [RUNG].concat(BELOW);

test('the 72F row is the cable its sheet describes', function () {
  const cable = registry.get('cable', RUNG);
  assert.strictEqual(cable.fiberCount, 72);
  // GIMTF72 is six active subunits of twelve, so the strands are T01..T06, not one tube of 72.
  assert.strictEqual(cable.fibersPerTube, 12);
  assert.strictEqual(cable.construction, 'tight-buffer');
  assert.strictEqual(cable.fiberStandard, 'G.657.A2');
  assert.deepStrictEqual(cable.use, ['indoor'], 'Dca is not a water or UV rating');
  assert.ok(/catalog\.belden\.com\/techdata\/EN\/GIMTF72_techdata\.pdf/.test(cable.sourceUrl), cable.sourceUrl);
  assert.ok(cable.label.indexOf('GIMTF72') !== -1, 'the label names the part: ' + cable.label);
  // The sheet publishes no putup, so the row must not borrow a reel nobody sells.
  assert.strictEqual(cable.drumM, undefined, 'no drumM: the BOM charges the engine default and prints it');
  // 0.40/0.30 are the sheet's maxima; the row carries the catalogue's typicals under them.
  assert.strictEqual(cable.attenuationDbPerKm['1310'], 0.35);
  assert.strictEqual(cable.attenuationDbPerKm['1490'], 0.22, '1490 nm is interpolated, not cited');
  assert.strictEqual(cable.attenuationDbPerKm['1550'], 0.21);
});

test('a 49-72 fibre span stops buying two 48F cables', function () {
  // 48 is the top of the family below this row: the smallest rung that fits, so 48 still answers 48.
  assert.strictEqual(engine.design.cableForSpan(48, 200, BELOW, registry).model, 'g657a2-indoor-48');
  assert.strictEqual(engine.design.cableForSpan(48, 200, LADDER, registry).model, 'g657a2-indoor-48');
  // Above 48 the ladder with no 72 falls through to its LARGEST rung (engine/design.js) and the
  // builder bundles it; with this row the span is one cable.
  for (const fibres of [49, 60, 72]) {
    assert.strictEqual(engine.design.cableForSpan(fibres, 200, BELOW, registry).model, 'g657a2-indoor-48',
      fibres + ' fibres answers the 48F without the rung');
    assert.strictEqual(engine.design.cableForSpan(fibres, 200, LADDER, registry).model, RUNG,
      fibres + ' fibres answers the 72F with it');
  }
  // 73 fibres is past the rung: still the 72F, and the builder bundles 2 x 72 = 144.
  assert.strictEqual(engine.design.cableForSpan(73, 200, LADDER, registry).model, RUNG);
});

test('a thirty-customer building bills 1,396.8 fewer fibre-metres on its trunk', function () {
  const demand = [];
  for (let i = 0; i < 30; i++) {
    demand.push({ id: 'h' + i, lat: 51.5000 + (i % 6) * 0.00002, lon: -0.1 + Math.floor(i / 6) * 0.00002,
      model: 'sfp-plus-10g-lr-10km' });
  }
  const opts = { technology: 'active', routeFactor: 1, headEnd: { id: 'he', lat: 51.4995, lon: -0.1001 } };

  function trunk(ladder) {
    const out = engine.design.synthesise(demand, Object.assign({}, opts, { ladder: ladder }), registry);
    const candidate = out.candidates[0];
    const spans = candidate.plant.spans.slice();
    // The shared trunk is the span carrying the most strands: 30 customers x 2 fibres = 60.
    spans.sort(function (a, b) { return (b.strands || []).length - (a.strands || []).length; });
    return { candidate: candidate, trunk: spans[0] };
  }

  const before = trunk(BELOW);
  const after = trunk(LADDER);

  assert.strictEqual(before.trunk.strands.length, 60);
  assert.strictEqual(before.trunk.cable, 'g657a2-indoor-48');
  assert.strictEqual(before.trunk.bundles, 2, 'ceil(60 / 48) = 2 cables on one 56 m trunk');

  assert.strictEqual(after.trunk.strands.length, 60);
  assert.strictEqual(after.trunk.cable, RUNG);
  assert.strictEqual(after.trunk.bundles, 1, '60 strands fit one 72F cable');

  // Measured on these coordinates, straight-line routing: 6,640.8 -> 5,244.0 fibre-metres, the
  // 56 m trunk's second 48F cable and its unused fibres gone. (Before the coordinate tie-break behind
  // gh#479 the building branched differently and quoted 6,892.8 -> 5,428.8, a saving of 1,464; the
  // trunk and its two-cables-to-one move are the same.)
  close(before.candidate.metrics.fibreMetres, 6640.8, 0.1, '60 strands on 2 x 48F');
  close(after.candidate.metrics.fibreMetres, 5244.0, 0.1, '60 strands on 1 x 72F');
  close(before.candidate.metrics.fibreMetres - after.candidate.metrics.fibreMetres, 1396.8, 0.1,
    'the saving is the trunk second cable');
});

test('the BOM charges the engine drum default because the sheet publishes no putup', function () {
  const demand = [
    { id: 'a', lat: 51.5009, lon: -0.1, model: 'gpon-ont-1ge' },
    { id: 'b', lat: 51.5011, lon: -0.0999, model: 'gpon-ont-1ge' }
  ];
  const out = engine.design.synthesise(demand, {
    technology: 'pon', routeFactor: 1, headEnd: { id: 'he', lat: 51.5, lon: -0.1 },
    pon: { ratios: [8], olt: 'gpon-b-plus-8', ont: 'gpon-ont-1ge' },
    ladder: [RUNG]
  }, registry);
  const line = out.candidates[0].bom.lines.filter(function (l) { return l.model === RUNG; })[0];
  assert.ok(line, 'a caller who names the indoor rung gets it');
  assert.strictEqual(line.drumM, 2000, 'engine/length.js default, not a Belden putup');
  assert.strictEqual(line.purchaseM, 2000, 'one default drum for a short riser');
});

test('named beside its outdoor twin, the indoor rung loses the tie on model id', function () {
  // Not a defect in the row - the ladder resolves on smallest fibre count, then on model id, and
  // g652d- sorts before g657a2-. notes tells the reader to name the indoor row alone; this pins the
  // behaviour so nobody adds it to DEFAULT_LADDER expecting it to be chosen for a shaft.
  assert.strictEqual(engine.design.cableForSpan(60, 200, [RUNG, 'g652d-loose-72'], registry).model,
    'g652d-loose-72');
});

done();
