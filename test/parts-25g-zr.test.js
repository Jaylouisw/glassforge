'use strict';
// 25GBASE-ZR is the 80 km rung 25G did not have. The catalogue went LR (10 km) to ER (40 km) and
// stopped, while 1G (ZX), 10G (ZR), 100G (ZR4) and 400G (ZR) each carried an 80 km row, so a 25G
// front-haul hop past 40 km had no part to name. The figures are one vendor sheet (FS SFP-25GZR-30),
// chosen as the pessimistic figure of each parameter against four other sheets, and this suite pins
// the arithmetic the engine derives from them rather than the marketing reach.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

function link(lengthM, extra) {
  return Object.assign({
    headEnd: { model: 'sfp28-25g-zr-80km' },
    cpe: { model: 'sfp28-25g-zr-80km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    connectors: { model: 'sc-apc', count: 2 }
  }, extra || {});
}

test('the 25GBASE-ZR row publishes the launch and receive figures of its datasheet', function () {
  // FS SFP-25GZR-30, sections III and IV: average launch +1.0..+6.0 dBm, average receive
  // -30.0..-7.0 dBm, sensitivity -25.5 dBm average, saturation -7 dBm, 80 km on 9/125 SMF.
  const zr = registry.get('transceiver', 'sfp28-25g-zr-80km');
  assert.strictEqual(zr.speedMbps, 25000, '25GBASE-ZR is a 25G optic');
  assert.strictEqual(zr.wavelengthNm, 1310, 'the row names a window the cables publish, not the 1300 nm laser');
  assert.strictEqual(zr.reachM, 80000, 'the vendor reach is 80 km, not 40');
  assert.strictEqual(zr.txPowerDbmMin, 1, 'average launch power MIN is +1.0 dBm');
  assert.strictEqual(zr.txPowerDbmMax, 6, 'average launch power MAX is +6.0 dBm');
  assert.strictEqual(zr.rxSensitivityDbm, -25.5, 'average receiver sensitivity is -25.5 dBm');
  assert.strictEqual(zr.rxOverloadDbm, -7, 'average receiver saturation is -7.0 dBm');
  assert.strictEqual(zr.polish, 'upc', 'the module is a UPC LC part, so the UPC connector rows mate it');
});

test('the pair can afford 26.5 dB (1.0 dBm launch floor minus a -25.5 dBm sensitivity)', function () {
  const r = budget.pointToPoint(link(80000), registry);
  assert.strictEqual(r.budgetDb, 26.5, '1.0 - (-25.5) = 26.5 dB');
});

test('80 km of fibre is 28.0 dB of ODN and the link fails before it runs out of reach', function () {
  // 80 km x 0.35 dB/km = 28.0 dB, which is already 1.5 dB past the 26.5 dB budget;
  // two SC/APC matings add 0.6 dB, so 28.6 dB and -2.1 dB of headroom against -25.5 dBm.
  const bare = budget.pointToPoint({ headEnd: { model: 'sfp28-25g-zr-80km' }, cpe: { model: 'sfp28-25g-zr-80km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 80000 }] }, registry);
  assert.strictEqual(bare.odnLossDb, 28, '80 x 0.35 = 28.0 dB of fibre alone');
  assert.strictEqual(bare.rxPowerDbm, -27, '1.0 dBm launched into 28.0 dB');
  assert.strictEqual(bare.headroomDb, -1.5, '-27.0 minus -25.5');
  assert.strictEqual(bare.verdict, 'fail', 'a span 1.5 dB past the loss budget is not a link');

  const r = budget.pointToPoint(link(80000), registry);
  assert.strictEqual(r.odnLossDb, 28.6, '28.0 dB fibre + 0.6 dB of matings');
  assert.strictEqual(r.rxPowerDbm, -27.6, '1.0 dBm launched into 28.6 dB');
  assert.strictEqual(r.headroomDb, -2.1, '-27.6 minus -25.5');
  assert.strictEqual(r.verdict, 'fail', 'the reach says 80 km and the loss says no');
});

test('the last length inside the default margin is 65.4 km, and it is marginal, not ok', function () {
  // (26.5 - 3 - 0.6) / 0.35 = 65.43 km: budget, less the 3 dB margin, less two matings.
  const last = budget.pointToPoint(link(65400), registry);
  assert.strictEqual(last.headroomDb, 3.01, '26.5 - 23.49 = 3.01 dB, just over the 3 dB margin');
  assert.strictEqual(last.verdict, 'marginal', '3.01 dB is inside the margin but under the 5 dB that reads ok');
  // 70 km x 0.35 = 24.5 dB + 0.6 = 25.1 dB of ODN leaves 1.4 dB.
  const over = budget.pointToPoint(link(70000), registry);
  assert.strictEqual(over.headroomDb, 1.4, '70 km is past the last length that clears the margin');
  assert.strictEqual(over.verdict, 'fail', 'a 70 km span on this row is a regeneration site');
});

test('a span shorter than 21.1 km is too loud and asks for a pad', function () {
  // Overload: 1.0 - (-7.0) = 8.0 dB of span the receiver can take at the launch floor; less the
  // 0.6 dB of matings that is 7.4 dB, and 7.4 / 0.35 = 21.14 km. 21 km x 0.35 = 7.35 dB + 0.6 dB of
  // matings leaves the receiver at -6.95 dBm, 0.05 dB above its -7 dBm maximum.
  const short = budget.pointToPoint(link(21000), registry);
  assert.strictEqual(short.rxPowerDbm, -6.95, '1.0 dBm launched into 7.95 dB');
  assert.strictEqual(short.verdict, 'fail', 'too much power is a failure, not a warning');
  assert.ok(short.attenuator, 'the engine names a pad');
  assert.strictEqual(short.attenuator.padDb, 6, 'a 6 dB pad holds the -6.95 dBm inside -7 dBm');

  // 21.15 km x 0.35 = 7.4025 dB + 0.6 = 8.0025 dB, so the receiver lands on -7.0 dBm exactly.
  const edge = budget.pointToPoint(link(21150), registry);
  assert.strictEqual(edge.rxPowerDbm, -7, 'the first length that is quiet at the launch floor');
  assert.strictEqual(edge.verdict, 'ok', 'no pad needed from here out');
});

test('an LR and a ZR at the same rate and window are accepted as a pair, and must not be', function () {
  // Both rows are 25000 Mb/s and 1310 nm, so pointToPoint cannot tell them apart: it assembles
  // 18.5 dB (the LR row's -7.0 dBm floor into this -25.5 dBm receiver) and holds the link to the
  // LR row's 10 km reach. Pinning the behaviour is the only way the trap stays documented.
  const mixed = budget.pointToPoint({ headEnd: { model: 'sfp28-25g-lr-10km' }, cpe: { model: 'sfp28-25g-zr-80km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 5000 }], connectors: { model: 'sc-apc', count: 2 } }, registry);
  assert.strictEqual(mixed.budgetDb, 18.5, '-7.0 minus -25.5: a figure neither sheet publishes');
  assert.strictEqual(mixed.reachM, 10000, 'the link is held to the LR optic\'s reach');
});

done();
