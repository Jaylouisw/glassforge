'use strict';
// The one-port GPON class C++ root. The catalogue priced class C++ only as cards -
// gpon-c-plus-plus-16 (16 ports) and huawei-ma5800-x7-gpsf-cpp (112) - so a village or a single
// building that needs the 35 dB class bought ports nobody lights. Huawei's
// SFP-GPON-SMF-UPC-Class C++ (part 34060841, model OSG002008) is a single-port SFP whose sheet
// prints the class pair: launch 6..10 dBm, receiver -35 dBm, overload -15 dBm. This suite holds the
// row to those figures, to the class it declares, and to what it is worth on a plant.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// 20 km of G.652.D loose tube, one 1:32 spliced PLC, 4 joints, 2 SC/APC matings.
//   down  fibre 20 x 0.22 = 4.40, chip 15.05 + 2.05 = 17.10, joints 0.40, matings 0.60 -> ODN 22.50
//         6.0 - 22.50 = -16.50 dBm into a -30 dBm ONT: headroom 13.50, class 35 - 22.50 = 12.50
//   up    fibre 20 x 0.35 = 7.00 -> ODN 25.10; 0.5 - 25.10 = -24.60 into -35: 10.40 and 9.90 class
function plant(overrides) {
  return Object.assign({
    olt: { model: 'huawei-sfp-gpon-smf-cpp' },
    ont: { model: 'gpon-ont-c-plus-1ge' },
    direction: 'down',
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
    splitters: [{ model: 'plc-1x32-sca' }],
    splices: 4,
    connectors: 2
  }, overrides || {});
}

function run(overrides) {
  return budget.opticalBudget(plant(overrides), registry);
}

test('the row is the class C++ pair on a single SFP port', function () {
  const part = registry.get('olt', 'huawei-sfp-gpon-smf-cpp');
  assert.ok(part, 'the row loads');
  assert.strictEqual(part.kind, 'olt');
  assert.strictEqual(part.class, 'C++');
  assert.strictEqual(part.budgetDb, 35, 'ITU-T G.984.2 Amd 2 / G.9805: the reach-extended class is 35 dB');
  assert.strictEqual(part.txPowerDbmMin, 6, 'Huawei MA5801 sheet, OSG002008: minimum Tx 6 dBm');
  assert.strictEqual(part.txPowerDbmMax, 10, 'maximum Tx 10 dBm');
  assert.strictEqual(part.rxSensitivityDbm, -35, 'receiver sensitivity -35 dBm');
  assert.strictEqual(part.rxOverloadDbm, -15, 'overload -15 dBm');
  assert.strictEqual(part.ports, 1, 'one port is one splitter site');
  assert.strictEqual(part.maxSplitRatio, 128);
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
});

test('a -33 dBm receiver sold as C++ cannot reach the class', function () {
  // The rule test/parts-registry.test.js enforces: an OLT row must reach its own budgetDb from the
  // lowest ONU launch in the catalogue (0 dBm, vsol-v2802gw). 0 - (-35) = 35 >= 35.
  const part = registry.get('olt', 'huawei-sfp-gpon-smf-cpp');
  assert.ok(0 - part.rxSensitivityDbm >= part.budgetDb,
    'launch floor - receiver = ' + (0 - part.rxSensitivityDbm) + ' dB against a ' + part.budgetDb + ' dB class');
  assert.ok(0 - (-33) < part.budgetDb, 'a module printing -33 dBm is 2 dB short of the class');
});

test('the single port reads the card figures to the millibel', function () {
  const one = run({});
  const card = run({ olt: { model: 'gpon-c-plus-plus-16' } });
  close(one.odnLossDb, 22.5, 0.001, '4.40 fibre + 17.10 chip + 0.40 joints + 0.60 matings');
  close(one.headroomDb, 13.5, 0.001, '36.00 - 22.50');
  close(one.classHeadroomDb, 12.5, 0.001, '35 - 22.50');
  assert.strictEqual(one.verdict, 'ok');
  close(card.odnLossDb, one.odnLossDb, 0.001, 'the 16-port card budgets the same glass');
  close(card.headroomDb, one.headroomDb, 0.001);
  close(card.classHeadroomDb, one.classHeadroomDb, 0.001);
});

test('upstream at 1310 nm is the tighter direction on the same glass', function () {
  const up = run({ direction: 'up', wavelength: '1310' });
  close(up.odnLossDb, 25.1, 0.001, '20 x 0.35 = 7.00 + 17.10 + 0.40 + 0.60');
  close(up.headroomDb, 10.4, 0.001, '0.5 dBm ONT launch into -35 dBm = 35.5 - 25.10');
  close(up.classHeadroomDb, 9.9, 0.001, '35 - 25.10');
  assert.strictEqual(up.verdict, 'ok');
  assert.ok(up.odnLossDb > run({}).odnLossDb, 'the 1310 nm window costs more than the 1490 nm one');
});

test('a short plant is refused with the pad named, not passed', function () {
  const short = run({ spans: [{ cable: 'g652d-loose-12', lengthM: 200 }], splitters: [{ model: 'plc-1x8-sca' }] });
  // 0.044 fibre + 10.50 chip + 0.40 + 0.60 = 11.544; 6.0 - 11.544 = -5.544 against -8 dBm overload.
  close(short.odnLossDb, 11.544, 0.001);
  close(short.rxPowerDbm, -5.54, 0.001, '6.0 - 11.544, reported to 2 dp');
  assert.strictEqual(short.verdict, 'fail');
  assert.ok(short.attenuator, 'the budget sizes a pad');
  assert.strictEqual(short.attenuator.padDb, 7, '6.46 dB over overload, sold in 1 dB steps');
  assert.ok(String(short.reasons.join(' ')).indexOf('inline pad') !== -1, 'the refusal names the pad');
});

test('35 dB is a loss figure, not a distance: 60 km of 1:64 still refuses', function () {
  const far = { spans: [{ cable: 'g652d-loose-12', lengthM: 60000 }], splitters: [{ model: 'plc-1x64-sca' }] };
  const down = run(far);
  // 13.20 fibre + 20.50 chip + 1.00 = 34.70, inside 35 by 0.30; -28.70 into -30 is 1.30 of headroom.
  close(down.odnLossDb, 34.7, 0.001);
  close(down.classHeadroomDb, 0.3, 0.001, '35 - 34.70');
  close(down.headroomDb, 1.3, 0.001, '36.00 - 34.70, under the 3 dB margin');
  assert.strictEqual(down.verdict, 'fail', 'the margin refuses what the class allows');
  const up = run(Object.assign({ direction: 'up', wavelength: '1310' }, far));
  close(up.odnLossDb, 42.5, 0.001, '60 x 0.35 = 21.00 + 20.50 + 1.00');
  assert.ok(up.classHeadroomDb < 0, 'the 1310 nm window is what ends the run');
  const cplus = run(Object.assign({ olt: { model: 'gpon-c-plus-8' } }, far));
  assert.ok(cplus.classHeadroomDb < 0, 'the C+ card is outside the 32 dB class on the same glass');
});

done();
