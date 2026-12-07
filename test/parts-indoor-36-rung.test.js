'use strict';
// The indoor family stocked 12, 24, 48 and 72 fibres, so the rung between 24 and 48 was missing - and
// design.cableFor answers the SMALLEST rung of the caller's ladder that fits, so a 25-36 strand riser
// was answered by g657a2-indoor-48: twelve fibres bought, terminated and never used on every span that
// carried them. Belden's GIMTF family prints the 36F member (three subunits of twelve, 17.3 mm and
// 249 kg/km - the same jacket figures as the 48F sheet, see the row's notes), so this suite is the
// driven evidence for g657a2-indoor-36's note, not a second reading of its prose.
// Figures: Belden GIMTF36 technical data sheet, rev 0.96 (2026-11-12) - 0.40 dB/km max at 1310 nm and
// 0.30 dB/km max at 1550/1625 nm; the row carries the catalogue's typical installed 0.35 / 0.22 / 0.21,
// 1490 nm interpolated.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const RUNG = 'g657a2-indoor-36';
const BELOW = ['g657a2-indoor-48', 'g657a2-indoor-24', 'g657a2-indoor-12'];
const LADDER = [RUNG].concat(BELOW);

test('the 36F row is the cable its sheet describes', function () {
  const cable = registry.get('cable', RUNG);
  assert.strictEqual(cable.fiberCount, 36);
  // GIMTF36 is three active subunits of twelve, so the strands are T01..T03, not one tube of 36.
  assert.strictEqual(cable.fibersPerTube, 12);
  assert.strictEqual(cable.construction, 'tight-buffer');
  assert.strictEqual(cable.fiberStandard, 'G.657.A2');
  assert.deepStrictEqual(cable.use, ['indoor'], 'Dca is not a water or UV rating');
  assert.ok(/catalog\.belden\.com\/techdata\/EN\/GIMTF36_techdata\.pdf/.test(cable.sourceUrl), cable.sourceUrl);
  assert.ok(cable.label.indexOf('GIMTF36') !== -1, 'the label names the part: ' + cable.label);
  // The sheet publishes no putup, so the row must not borrow a reel nobody sells.
  assert.strictEqual(cable.drumM, undefined, 'no drumM: the BOM charges the engine default and prints it');
  // 0.40/0.30 are the sheet's maxima; the row carries the catalogue's typicals under them.
  assert.strictEqual(cable.attenuationDbPerKm['1310'], 0.35);
  assert.strictEqual(cable.attenuationDbPerKm['1490'], 0.22, '1490 nm is interpolated, not cited');
  assert.strictEqual(cable.attenuationDbPerKm['1550'], 0.21);
});

test('a 25-36 fibre span buys the 36F, and 24 and 37 still land on their own rungs', function () {
  // 24 fibres is the 24F rung's job on either ladder: the new rung must not steal it.
  assert.strictEqual(engine.design.cableForSpan(24, 200, BELOW, registry).model, 'g657a2-indoor-24');
  assert.strictEqual(engine.design.cableForSpan(24, 200, LADDER, registry).model, 'g657a2-indoor-24');
  // 25 is one fibre past the 24F: without the rung the next rung up is 48, with it 36.
  for (const fibres of [25, 30, 36]) {
    assert.strictEqual(engine.design.cableForSpan(fibres, 200, BELOW, registry).model, 'g657a2-indoor-48',
      fibres + ' fibres answers the 48F without the rung');
    assert.strictEqual(engine.design.cableForSpan(fibres, 200, LADDER, registry).model, RUNG,
      fibres + ' fibres answers the 36F with it');
  }
  // 37 fibres is past the rung: the 48F is the smallest that fits again.
  assert.strictEqual(engine.design.cableForSpan(37, 200, LADDER, registry).model, 'g657a2-indoor-48');
});

test('a 240 m riser on the 36F rung budgets 0.053 dB at 1490 nm', function () {
  // 0.24 km x 0.22 dB/km = 0.0528 dB of fibre, plus nothing else.
  const out = engine.budget.opticalBudget({
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    direction: 'down',
    spans: [{ cable: RUNG, lengthM: 240 }],
    splices: 0,
    connectors: 0
  }, registry);
  close(out.odnLossDb, 0.0528, 0.001, '0.24 km x 0.22 dB/km');
  assert.strictEqual(out.wavelength, '1490', 'a PON is budgeted downstream at 1490 nm');
});

test('a sixteen-customer building stops buying twelve dead fibres on its trunk', function () {
  // 16 active customers x 2 fibres = 32 strands on the shared trunk, so the trunk is a 25-36 span.
  const demand = [];
  for (let i = 0; i < 16; i++) {
    demand.push({
      id: 'h' + i,
      lat: 51.5000 + (i % 4) * 0.00002,
      lon: -0.1 + Math.floor(i / 4) * 0.00002,
      model: 'sfp-plus-10g-lr-10km'
    });
  }
  const opts = { technology: 'active', routeFactor: 1, headEnd: { id: 'he', lat: 51.4995, lon: -0.1001 } };

  function trunk(ladder) {
    const out = engine.design.synthesise(demand, Object.assign({}, opts, { ladder: ladder }), registry);
    const candidate = out.candidates[0];
    const spans = candidate.plant.spans.slice();
    // The shared trunk is the span carrying the most strands.
    spans.sort(function (a, b) { return (b.strands || []).length - (a.strands || []).length; });
    return { candidate: candidate, trunk: spans[0] };
  }

  const before = trunk(BELOW);
  const after = trunk(LADDER);

  assert.strictEqual(before.trunk.strands.length, 32, '16 customers x 2 fibres');
  assert.strictEqual(before.trunk.cable, 'g657a2-indoor-48');
  assert.strictEqual(before.trunk.bundles, 1);

  assert.strictEqual(after.trunk.strands.length, 32, 'the same plant, the same 32 live strands');
  assert.strictEqual(after.trunk.cable, RUNG);
  assert.strictEqual(after.trunk.bundles, 1);

  // Measured on this engine: 3,213.6 fibre-metres before the rung, 2,541.6 after - 672.0 fewer, which
  // is the 12 dead fibres on the 56 m trunk that carries all 32 strands. (Before the coordinate
  // tie-break behind gh#479 this 4 x 4 estate branched differently and quoted 3,381.6 / 2,659.2; the
  // trunk span and the 12-fibre saving are the same.)
});

test('the default ladder is an outdoor plant and does not name the indoor rung', function () {
  assert.strictEqual(engine.design.DEFAULT_LADDER.indexOf(RUNG), -1,
    'indoor cable is for a caller who names it, not for every design');
});

done();
