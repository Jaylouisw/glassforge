'use strict';
// The 760GX line of Calix MDU/SBU ONTs: the catalogue's first multi-dwelling terminal. Every ONT
// row before these was a single-family unit with 1..4 GE and at most 2 POTS, so a block of flats had
// no CPE to name - the closest row, calix-813g, is a 2-POTS gateway per dwelling.
//
// What these rows are: one vendor sheet's port load, and the class B+ ONU windows from ITU-T G.984.2
// Table A.1 that the sheet restates. What they are NOT: a decibel the class does not promise, so the
// optical verdict on a plant is the one gpon-ont-b-plus-4ge returns, and a design that picked between
// the three models on loss would be inventing a difference.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

const MDU_ROWS = ['calix-760gx', 'calix-762gx', 'calix-766gx-r'];

test('the 760GX line carries the class B+ ONU windows of G.984.2 Table A.1', function () {
  // ONU class B+: mean launched power +0.5..+5 dBm, sensitivity -27 dBm, overload -8 dBm.
  const reference = registry.get('ont', 'gpon-ont-b-plus-4ge');
  for (const model of MDU_ROWS) {
    const ont = registry.get('ont', model);
    assert.strictEqual(ont.pon, 'gpon', model + ' is a GPON ONT');
    assert.strictEqual(ont.txPowerDbmMin, 0.5, model + ' launch floor is +0.5 dBm');
    assert.strictEqual(ont.txPowerDbmMax, 5, model + ' launch ceiling is +5 dBm');
    assert.strictEqual(ont.rxSensitivityDbm, reference.rxSensitivityDbm,
      model + ' does not claim a receiver the B+ 4-port row does not have');
    assert.strictEqual(ont.rxSensitivityDbm, -27, model + ' sensitivity is the B+ -27 dBm, not the C+ -30');
    assert.strictEqual(ont.rxOverloadDbm, -8, model + ' overload is -8 dBm');
  }
});

test('each model carries the port load its ordering code prints', function () {
  // 100-01485 '8 POTS, 4 Gigabit Ethernet, 4 RF Video, 1 High-Power RF Video' -> ge 4, pots 8, rf 5.
  const base = registry.get('ont', 'calix-760gx');
  assert.strictEqual(base.ports.ge, 4, '760GX: four GE');
  assert.strictEqual(base.ports.pots, 8, '760GX: eight POTS lines - the figure no earlier ONT row carried');
  assert.strictEqual(base.ports.rf, 5, '760GX: four discrete RF video ports plus the shared high-power port');

  // 762GX: 'all the features of the 760GX, with four additional GE ports' -> ge 8.
  const eight = registry.get('ont', 'calix-762gx');
  assert.strictEqual(eight.ports.ge, 8, '762GX: eight GE, four more than the 760GX');
  assert.strictEqual(eight.ports.pots, 8);
  assert.strictEqual(eight.ports.rf, 5);

  // 100-01693 '766GX-R Rack Mount ONT, 8 POTS, 4 GE, 8 DS1, 4 RF, 1 RFX'.
  const rack = registry.get('ont', 'calix-766gx-r');
  assert.strictEqual(rack.ports.ge, 4);
  assert.strictEqual(rack.ports.pots, 8);
  assert.strictEqual(rack.ports.ds1, 8, '766GX-R: the eight T1/E1 lines the sheet orders as 8 DS1');
  assert.strictEqual(rack.ports.rf, 5);

  // The catalogue's other ONTs top out at two POTS: this line is the MDU row, not another gateway.
  const widestOther = Math.max.apply(null, registry.all('ont')
    .filter(function (ont) { return MDU_ROWS.indexOf(ont.model) === -1; })
    .map(function (ont) { return (ont.ports && ont.ports.pots) || 0; }));
  assert.strictEqual(widestOther, 2, 'no other ONT row carries more than two voice lines');
});

test('the MDU rows move no optical verdict: same plant, same decibels as the B+ 4-port row', function () {
  // g652d-loose-12 at 0.22 dB/km over 20 km = 4.40, plc-1x64-sca = 10*log10(64) 18.06 + excess 2.44,
  // 4 fusion splices = 0.40, 2 SC/APC matings = 0.60 -> ODN 25.90 dB.
  // B+ receiver: 1.5 dBm launch - (-27) = 28.5, minus 25.90 = 2.60 dB, under the 3 dB margin.
  // Class: 28 - 25.90 = 2.10 dB, still inside the class - the two verdicts disagree, on purpose.
  const spans = [{ cable: 'g652d-loose-12', lengthM: 20000 }];
  function read(ontModel) {
    return budget.opticalBudget({
      olt: { model: 'gpon-b-plus-8' }, ont: { model: ontModel },
      wavelength: '1490', spans: spans, splitters: [{ model: 'plc-1x64-sca' }], splices: 4, connectors: 2
    }, registry);
  }
  const reference = read('gpon-ont-b-plus-4ge');
  assert.strictEqual(reference.odnLossDb, 25.9, 'ODN 4.40 + 20.50 + 0.40 + 0.60 = 25.90 dB');
  assert.strictEqual(reference.headroomDb, 2.6, '1.5 + 27 - 25.90 = 2.60 dB of headroom');
  assert.strictEqual(reference.verdict, 'fail', '2.60 dB is under the default 3 dB margin');

  for (const model of MDU_ROWS) {
    const r = read(model);
    assert.strictEqual(r.odnLossDb, reference.odnLossDb, model + ' reads the same ODN');
    assert.strictEqual(r.headroomDb, reference.headroomDb, model + ' reads the same headroom');
    assert.strictEqual(r.classHeadroomDb, reference.classHeadroomDb, model + ' reads the same class headroom');
    assert.strictEqual(r.verdict, reference.verdict, model + ' reads the same verdict');
  }

  // The 3 dB a C+ CPE buys on the identical plant: a receiver, not a class. 1.5 + 30 - 25.90 = 5.60.
  const cPlus = read('gpon-ont-4ge');
  assert.strictEqual(cPlus.headroomDb, 5.6, '1.5 + 30 - 25.90 = 5.60 dB against a -30 dBm receiver');
  assert.strictEqual(cPlus.verdict, 'ok', 'the same plant passes on the C+ receiver');
  assert.strictEqual(cPlus.classHeadroomDb, reference.classHeadroomDb,
    'the class verdict is the OLT 28 dB either way: a better CPE does not widen the class');
});

test('an MDU row is a port count the engine reports, not a figure it budgets', function () {
  // The one thing the three rows change is what a BOM prints: one terminal for eight voice lines and
  // four or eight GE ports, instead of eight gateways behind eight drops. Nothing in the loss maths
  // reads `ports`, which is why the identical-ODN assertion above holds.
  const rack = registry.get('ont', 'calix-766gx-r');
  assert.strictEqual(rack.ports.ds1, 8, 'the eight DS1 lines are counted');
  assert.strictEqual(typeof rack.sourceUrl, 'string', 'a port load this specific names its document');
  assert.ok(/replace/i.test(rack.notes), 'the note says the figures must be replaced with the part purchased');
  assert.ok(/T1\/E1/.test(rack.notes), 'the note says what the DS1 ports are, since the engine models no circuit');
});

done();
