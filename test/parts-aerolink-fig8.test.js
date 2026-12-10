'use strict';
// The aerial DISTRIBUTION rung the catalogue did not have. Aerial plant here was ADSS
// (g652d-adss-12 through -288, all-dielectric, for long spans and HV corridors) or a figure-8 DROP
// (g657a2-fig8-drop-1/2/4/6, six fibres and 300 m at most), so the common pole-route build - a
// self-supporting figure-8 cable with an integral 1/4 in EHS messenger, twelve to forty-eight fibres
// - had no row a BOM could name. These rows add the Prysmian AeroLink Figure-8 family (sheet
// TLS-DS-A-504-1024); this suite is the driven evidence for their notes, not a second reading of the
// prose.
//
// The arithmetic the assertions below expect:
//   2 km of 0.22 dB/km at 1490 nm = 0.44 dB   (the PON downstream default window)
//   2 km of 0.35 dB/km at 1310 nm = 0.70 dB   (upstream)
//   24 / 12 = 2 buffer tubes, 48 / 12 = 4     (fibres per tube is the sheet's twelve)
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const cableClass = require('../engine/cable-class');

const registry = engine.createRegistry();
const budget = engine.budget;
const design = engine.design;
const fiber = engine.fiber;

const MODELS = ['g652d-fig8-aerial-12', 'g652d-fig8-aerial-24', 'g652d-fig8-aerial-36', 'g652d-fig8-aerial-48'];

test('the figure-8 aerial family is one construction at four counts', function () {
  for (const model of MODELS) {
    const part = registry.get('cable', model);
    assert.strictEqual(part.model, model, 'model equals the file name');
    assert.strictEqual(part.fiberCount, Number(model.split('-').pop()), 'count from the model');
    assert.strictEqual(part.fibersPerTube, 12, 'twelve fibres a tube, per the sheet');
    assert.strictEqual(part.construction, 'loose-tube', 'dry buffer tubes are loose tube');
    assert.strictEqual(part.fiberStandard, 'G.652.D', 'HB is G.652.C/D on the ordering guide');
    assert.deepStrictEqual(part.use, ['feeder', 'distribution'], 'aerial distribution, never drop');
    assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 },
      'the catalogue G.652.D typical row; the sheet prints maxima as codes (E3 = 0.35/0.35/0.25)');
    assert.ok(part.sourceUrl.indexOf('AeroLink') !== -1, part.sourceUrl);
    assert.ok(/replace/i.test(part.notes), 'the replacement caveat travels with the row');
    const check = engine.parts.validateSpec(part);
    assert.ok(check.ok, model + ' validates: ' + check.errors.join('; '));
  }
});

test('the tube arithmetic is the sheet build: 24 F is two tubes, 36 F is three, 48 F is four', function () {
  assert.strictEqual(fiber.tubeCount(12, registry.get('cable', 'g652d-fig8-aerial-12')), 1, '12 / 12 = 1');
  assert.strictEqual(fiber.tubeCount(24, registry.get('cable', 'g652d-fig8-aerial-24')), 2, '24 / 12 = 2');
  assert.strictEqual(fiber.tubeCount(36, registry.get('cable', 'g652d-fig8-aerial-36')), 3, '36 / 12 = 3');
  assert.strictEqual(fiber.tubeCount(48, registry.get('cable', 'g652d-fig8-aerial-48')), 4, '48 / 12 = 4');
  assert.strictEqual(fiber.addressFor(36, registry.get('cable', 'g652d-fig8-aerial-36')).label, 'T03-F12',
    'the 36th strand is the last of the third tube');
  assert.strictEqual(fiber.addressFor(13, registry.get('cable', 'g652d-fig8-aerial-24')).label, 'T02-F01');
  assert.strictEqual(fiber.addressFor(48, registry.get('cable', 'g652d-fig8-aerial-48')).label, 'T04-F12',
    'the last strand is addressed, not inferred');
});

test('a figure-8 aerial span is never classified as a drop cable', function () {
  for (const model of MODELS) {
    assert.strictEqual(cableClass.isDropCable(registry.get('cable', model)), false, model);
  }
  // The only way to buy one on a short span is to name it in the ladder: the rule reads the
  // catalogue's word for the product, not the length of the span.
  assert.strictEqual(design.cableForSpan(2, 250, ['g652d-fig8-aerial-12'], registry).model,
    'g652d-fig8-aerial-12', 'a named ladder is honoured at 250 m');
});

test('the rows are not in the auto-design ladder, so no design or BOM total moves', function () {
  for (const model of MODELS) {
    assert.strictEqual(design.DEFAULT_LADDER.indexOf(model), -1, model + ' is hand-selected');
  }
});

test('a 25-36 strand aerial span buys the 36 rung, not a 48F cable', function () {
  // The hole this row closes. cableFor answers with the SMALLEST rung that fits, so with the
  // 12/24/48 rows alone a thirty-six strand span bought 48: at 900 m that is 48 x 900 = 43,200
  // fibre-metres against 36 x 900 = 32,400 - 10,800 fibre-metres of glass the design never lights,
  // and fibre-metres is the default design objective. 25 strands is the first span the 24 cannot
  // carry, so the band this row serves is 25 to 36.
  const without = ['g652d-fig8-aerial-48', 'g652d-fig8-aerial-24', 'g652d-fig8-aerial-12'];
  assert.strictEqual(design.cableFor(36, without, registry).model, 'g652d-fig8-aerial-48',
    'the row this rung replaces, measured rather than remembered');
  const with36 = ['g652d-fig8-aerial-48', 'g652d-fig8-aerial-36', 'g652d-fig8-aerial-24', 'g652d-fig8-aerial-12'];
  assert.strictEqual(design.cableFor(36, with36, registry).model, 'g652d-fig8-aerial-36', '36 fits 36');
  assert.strictEqual(design.cableFor(25, with36, registry).model, 'g652d-fig8-aerial-36',
    'the first span above 24')
  assert.strictEqual(design.cableFor(37, with36, registry).model, 'g652d-fig8-aerial-48',
    '37 is one strand over the rung, and still a 48');
  assert.strictEqual(36 * 900, 32400);
  assert.strictEqual(48 * 900 - 36 * 900, 10800, 'the fibre-metres this rung stops buying');
});

test('a 2 km aerial span budgets at both PON windows and refuses 1383 nm', function () {
  const part = registry.get('cable', 'g652d-fig8-aerial-24');
  // The sheet prints 1310/1383/1550; 1490 is the catalogue's typical for the window, and it is
  // present, so the default downstream budget runs instead of throwing 'publishes no attenuation'.
  assert.strictEqual(budget.cableAttenuation(part, 1490), 0.22, '1490 nm is 0.22 dB/km');
  assert.strictEqual(budget.cableAttenuation(part, 1310), 0.35, '1310 nm is 0.35 dB/km');
  assert.throws(function () { budget.cableAttenuation(part, 1383); },
    /publishes no attenuation at 1383 nm/, 'the water-peak window is refused, not defaulted');
  const base = {
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    spans: [{ cable: 'g652d-fig8-aerial-24', lengthM: 2000 }]
  };
  const down = budget.opticalBudget(base, registry);
  assert.strictEqual(down.wavelength, '1490');
  assert.strictEqual(down.breakdown[0].kind, 'fibre');
  assert.strictEqual(down.breakdown[0].db, 0.44, '2 km x 0.22 dB/km = 0.44 dB');
  assert.ok(/0\.22 dB\/km/.test(down.breakdown[0].label), down.breakdown[0].label);
  const up = budget.opticalBudget(Object.assign({}, base, { direction: 'up' }), registry);
  assert.strictEqual(up.wavelength, '1310');
  assert.strictEqual(up.breakdown[0].db, 0.7, '2 km x 0.35 dB/km = 0.70 dB');
});

done();
