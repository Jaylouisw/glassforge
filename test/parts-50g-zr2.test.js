'use strict';
// 50GBASE-ZR2 is the 80 km rung 50G did not have. The catalogue went FR (2 km) to LR (10 km) to ER
// (40 km) and stopped, while 1G (ZX), 10G (ZR), 25G (ZR), 40G (ZR4), 100G (ZR4) and 400G (ZR) each
// carried an 80 km row, so a 50G hop past 40 km had no part to name. The figures are FS's
// QSFP28-ZR2-50G sheet with HiSilicon's OM9380ZS100 databrief agreeing on the launch window and a
// -28 dBm sensitivity, and the row charges ZTE's stricter -26.9 dBm line-card figure - the
// pessimistic choice, as the 25G-ZR row makes. This suite pins the arithmetic the engine derives
// from those numbers rather than the marketing reach.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

function link(lengthM, extra) {
  return Object.assign({
    headEnd: { model: 'qsfp28-50g-zr2-80km' },
    cpe: { model: 'qsfp28-50g-zr2-80km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    connectors: { model: 'sc-apc', count: 2 }
  }, extra || {});
}

test('the 50GBASE-ZR2 row publishes the launch and receive figures of its datasheet', function () {
  // FS QSFP28-ZR2-50G, section III: average launch +2.0..+6.5 dBm per lane, average receive
  // -29..+4.5 dBm per lane, sensitivity -28 dBm per lane (-26.4 dBm OMA), OMA overload -1.8,
  // damage +5.5; ZTE's 50GBASE-ZR interface table prints below -26.9 dBm, which this row charges.
  const zr = registry.get('transceiver', 'qsfp28-50g-zr2-80km');
  assert.strictEqual(zr.speedMbps, 50000, '50GBASE-ZR2 is a 50G optic');
  assert.strictEqual(zr.wavelengthNm, 1310, 'the row names a window the cables publish, not the 1304 nm lane');
  assert.strictEqual(zr.reachM, 80000, 'the vendor reach is 80 km with KP4 FEC in the host, not 40');
  assert.strictEqual(zr.txPowerDbmMin, 2, 'average launch power MIN is +2.0 dBm');
  assert.strictEqual(zr.txPowerDbmMax, 6.5, 'average launch power MAX is +6.5 dBm');
  assert.strictEqual(zr.rxSensitivityDbm, -26.9, 'the strictest published sensitivity, not FS -28');
  assert.strictEqual(zr.rxOverloadDbm, 4.5, 'average receive maximum is +4.5 dBm per lane');
  assert.strictEqual(zr.polish, 'upc', 'the module is a UPC LC part, so the UPC connector rows mate it');
});

test('the pair can afford 28.9 dB (2.0 dBm launch floor minus a -26.9 dBm sensitivity)', function () {
  const r = budget.pointToPoint(link(60000), registry);
  assert.strictEqual(r.budgetDb, 28.9, '2.0 - (-26.9) = 28.9 dB');
  assert.strictEqual(r.reachM, 80000, 'the vendor reach is carried, and does not decide the verdict');
});

test('80 km of fibre is 28.0 dB of ODN and the link fails before it runs out of reach', function () {
  // 80 km x 0.35 dB/km = 28.0 dB, 0.9 dB inside the 28.9 dB budget;
  // two SC/APC matings add 0.6 dB, so 28.6 dB and 0.3 dB of headroom against -26.9 dBm.
  const bare = budget.pointToPoint({ headEnd: { model: 'qsfp28-50g-zr2-80km' }, cpe: { model: 'qsfp28-50g-zr2-80km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 80000 }] }, registry);
  assert.strictEqual(bare.odnLossDb, 28, '80 x 0.35 = 28.0 dB of fibre alone');
  assert.strictEqual(bare.rxPowerDbm, -26, '2.0 dBm launched into 28.0 dB');
  assert.strictEqual(bare.headroomDb, 0.9, '-26.0 minus -26.9');
  assert.strictEqual(bare.verdict, 'fail', '0.9 dB is inside the 3 dB margin, so the 80 km label is not a link');

  const r = budget.pointToPoint(link(80000), registry);
  assert.strictEqual(r.odnLossDb, 28.6, '28.0 dB fibre + 0.6 dB of matings');
  assert.strictEqual(r.rxPowerDbm, -26.6, '2.0 dBm launched into 28.6 dB');
  assert.strictEqual(r.headroomDb, 0.3, '-26.6 minus -26.9');
  assert.strictEqual(r.verdict, 'fail', 'the reach says 80 km and the loss says no');
});

test('the last length inside the default margin is 72.3 km, and it is marginal, not ok', function () {
  // (28.9 - 3 - 0.6) / 0.35 = 72.286 km: budget, less the 3 dB margin, less two matings.
  const last = budget.pointToPoint(link(72286), registry);
  assert.strictEqual(last.headroomDb, 3, '28.9 - 25.9 = 3.0 dB, exactly the margin');
  assert.strictEqual(last.verdict, 'marginal', 'the margin is a floor, not a clean sign-off');

  const near = budget.pointToPoint(link(70000), registry);
  assert.strictEqual(near.headroomDb, 3.8, '70 km x 0.35 = 24.5 dB + 0.6 leaves 3.8 dB');

  // 60 km x 0.35 = 21.0 dB + 0.6 = 21.6 dB of ODN leaves 7.3 dB, past the 5 dB marginal band.
  const ok = budget.pointToPoint(link(60000), registry);
  assert.strictEqual(ok.headroomDb, 7.3, '60 km is the length this rung actually buys over 40 km');
  assert.strictEqual(ok.verdict, 'ok', 'a 60 km 50G hop the ER row cannot carry');
});

test('the launch floor can never overload the receiver, and the ceiling can', function () {
  // +2.0 dBm into 1.3 dB of ODN is +0.7 dBm, 3.8 dB below the +4.5 dBm receive maximum.
  const floor = budget.pointToPoint(link(2000), registry);
  assert.strictEqual(floor.rxPowerDbm, 0.7, '2.0 dBm launched into 1.3 dB');
  assert.strictEqual(floor.verdict, 'ok', 'no length is too loud at the floor');
  assert.strictEqual(floor.attenuator, null, 'and the engine asks for no pad');

  // The top of the window is 2.0 dB above the receiver maximum: 6.5 - 1.3 = 5.2 dBm at 2 km.
  const hot = budget.pointToPoint(link(2000, { txDbm: 6.5 }), registry);
  assert.strictEqual(hot.rxPowerDbm, 5.2, '6.5 dBm launched into 1.3 dB');
  assert.strictEqual(hot.verdict, 'fail', 'too much power is a failure, not a warning');
  assert.ok(hot.attenuator, 'the engine names a pad');
  assert.strictEqual(hot.attenuator.overDb, 0.7, '5.2 is 0.7 dB above +4.5');
  assert.strictEqual(hot.attenuator.padDb, 1, 'a 1 dB pad holds the 5.2 dBm inside 4.5 dBm');
});

test('an ER and a ZR2 at the same rate and window are accepted as a pair, and must not be', function () {
  // Both rows are 50000 Mb/s and 1310 nm, so pointToPoint cannot tell them apart: it assembles
  // 27.3 dB (the ER row +0.4 dBm floor into this -26.9 dBm receiver) and holds the link to the
  // ER row 40 km reach. Pinning the behaviour is the only way the trap stays documented.
  const mixed = budget.pointToPoint({ headEnd: { model: 'qsfp28-50g-er-40km' }, cpe: { model: 'qsfp28-50g-zr2-80km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 5000 }], connectors: { model: 'sc-apc', count: 2 } }, registry);
  assert.strictEqual(mixed.budgetDb, 27.3, '+0.4 minus -26.9: a figure neither sheet publishes');
  assert.strictEqual(mixed.reachM, 40000, 'the link is held to the ER optic reach');
});

done();
