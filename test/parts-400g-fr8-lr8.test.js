'use strict';
// The 400G single-mode ladder ran 500 m (400GBASE-DR4), 2 km (400GBASE-FR4, 802.3cu) and 40 km
// (400GBASE-ER8, 802.3cn), so the two PMDs the first 400G ports were built around - the 802.3bs
// eight-lane 50G pair, 400GBASE-FR8 at 2 km and 400GBASE-LR8 at 10 km - had no row at all: a
// designer holding QDD-400G-FR8 or QDD-400G-LR8 modules had to declare them as a different PMD.
// Figures: GIGALIGHT GQD-SPO401-FR8C (FR8) and NADDOD QDD-400G-LR8 (LR8), the per-lane average
// launch and average receive windows, as every other 400G row in this catalogue is stored - not the
// OMAouter sensitivity line those same sheets also print.
//
// What the rows do NOT buy is margin, and that is the point worth pinning: FR8's window is 4.0 dB,
// 0.1 dB TIGHTER than the 400GBASE-FR4 row, and LR8's 6.3 dB merely equals 400GBASE-LR4's by
// coincidence of two different lane plans. And because all four rows are 400G at 1310 nm, the engine
// accepts a mixed pair - it refuses a pair on speed and wavelength, nothing finer - so the rule
// against mixing PMDs lives in the notes, not in a refusal.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const FR8 = 'qsfp-dd-400g-fr8-2km';
const LR8 = 'qsfp-dd-400g-lr8-10km';

function link(model, lengthM, cpe) {
  return budget.pointToPoint({
    headEnd: { model: model },
    cpe: { model: cpe || model },
    spans: lengthM === 0 ? [] : [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    connectors: { model: 'sc-apc', count: 2 }
  }, registry);
}

test('the 400GBASE-FR8 row publishes its sheet per-lane window', function () {
  const fr8 = registry.get('transceiver', FR8);
  assert.strictEqual(fr8.vendor, 'gigalight');
  assert.strictEqual(fr8.speedMbps, 400000, 'a 400G optic: 8 lanes x 50G');
  assert.strictEqual(fr8.wavelengthNm, 1310, 'eight LAN-WDM lanes 1272.55-1310.19, budgeted at 1310');
  assert.strictEqual(fr8.reachM, 2000, 'GQD-SPO401-FR8C is 2 km of G.652 with KP-FEC');
  assert.strictEqual(fr8.txPowerDbmMin, -3.5, 'average launch power MIN, each lane');
  assert.strictEqual(fr8.txPowerDbmMax, 5.3, 'average launch power MAX, each lane');
  assert.strictEqual(fr8.rxSensitivityDbm, -7.5, 'average receive power MIN, each lane');
  assert.strictEqual(fr8.rxOverloadDbm, 5.3, 'average receive power MAX, each lane');
  assert.notStrictEqual(fr8.rxSensitivityDbm, -5.3, 'the -5.3 OMAouter sensitivity line is not the average minimum');
  assert.ok(/^https:\/\//.test(fr8.sourceUrl), fr8.sourceUrl);
  assert.ok(/4\.0 dB/.test(fr8.notes), 'the note states the 4.0 dB window');
  assert.ok(/Replace these figures/.test(fr8.notes), 'the note carries the replacement caveat');
  assert.ok(engine.parts.validateSpec(fr8).ok, engine.parts.validateSpec(fr8).errors.join('; '));
});

test('the 400GBASE-LR8 row publishes its sheet per-lane window', function () {
  const lr8 = registry.get('transceiver', LR8);
  assert.strictEqual(lr8.vendor, 'naddod');
  assert.strictEqual(lr8.speedMbps, 400000);
  assert.strictEqual(lr8.wavelengthNm, 1310);
  assert.strictEqual(lr8.reachM, 10000, 'QDD-400G-LR8 declares 10 km');
  assert.strictEqual(lr8.txPowerDbmMin, -2.8);
  assert.strictEqual(lr8.txPowerDbmMax, 5.3);
  assert.strictEqual(lr8.rxSensitivityDbm, -9.1);
  assert.strictEqual(lr8.rxOverloadDbm, 5.3);
  assert.notStrictEqual(lr8.rxSensitivityDbm, -7.1, 'the -7.1 OMAouter sensitivity line is not the average minimum');
  assert.ok(/^https:\/\//.test(lr8.sourceUrl), lr8.sourceUrl);
  assert.ok(/6\.3 dB/.test(lr8.notes), 'the note states the 6.3 dB window');
  assert.ok(engine.parts.validateSpec(lr8).ok, engine.parts.validateSpec(lr8).errors.join('; '));
});

test('a 2 km FR8 run fails the default margin, and 1.14 km is the last length inside it', function () {
  // Budget -3.5 - (-7.5) = 4.0 dB. 2 km x 0.35 = 0.70 dB of fibre + 2 SC/APC matings at 0.3 = 1.3 dB.
  // Received -3.5 - 1.3 = -4.8 dBm; headroom -4.8 - (-7.5) = 2.7 dB, under the 3 dB default -> fail.
  const at2km = link(FR8, 2000);
  close(at2km.budgetDb, 4.0, 0.001, 'the class window, and no more');
  close(at2km.odnLossDb, 1.3, 0.001, '0.70 dB fibre + 0.6 dB connectors');
  close(at2km.rxPowerDbm, -4.8, 0.001, 'receive power at the declared 2 km');
  close(at2km.headroomDb, 2.7, 0.001, 'headroom against -7.5 dBm');
  assert.strictEqual(at2km.verdict, 'fail', 'the declared reach does not clear the default margin');

  // (4.0 - 0.6 - 3.0) / 0.35 = 1.14 km: 0.399 + 0.6 = 0.999 dB, headroom 3.001 dB -> marginal.
  const at1140 = link(FR8, 1140);
  close(at1140.odnLossDb, 0.999, 0.001);
  close(at1140.headroomDb, 3.001, 0.001);
  assert.strictEqual(at1140.verdict, 'marginal');

  // 1.2 km: 0.42 + 0.6 = 1.02 dB, headroom 2.98 dB - under the margin.
  const at1200 = link(FR8, 1200);
  close(at1200.headroomDb, 2.98, 0.001);
  assert.strictEqual(at1200.verdict, 'fail', '1.2 km is over the margin: ' + at1200.headroomDb);
});

test('FR8 needs no pad at either end of its window - the ceiling equals the overload point', function () {
  // 0 m at the launch floor: -3.5 - 0.6 = -4.1 dBm, 3.4 dB of headroom, no attenuator.
  const bare = link(FR8, 0);
  close(bare.rxPowerDbm, -4.1, 0.001, 'two matings at the launch floor');
  close(bare.headroomDb, 3.4, 0.001);
  assert.strictEqual(bare.verdict, 'marginal', '3.4 dB: inside the margin, short of the 5 dB ok line');
  assert.strictEqual(bare.attenuator, null, 'no pad: the near end cannot overdrive the far one here');
  // 0 m at the +5.3 dBm ceiling: 5.3 - 0.6 = 4.7 dBm against a 5.3 dBm receive maximum - still clear.
  const loud = budget.pointToPoint({ headEnd: { model: FR8 }, cpe: { model: FR8 }, spans: [],
    connectors: { model: 'sc-apc', count: 2 }, txDbm: 5.3 }, registry);
  close(loud.rxPowerDbm, 4.7, 0.001);
  assert.strictEqual(loud.attenuator, null);
  assert.strictEqual(loud.verdict, 'ok', 'the window is wide enough at both ends on a bare patch');
});

test('a 10 km LR8 run fails; 7.71 km clears the margin and 2.0 km is the last ok length', function () {
  // Budget -2.8 - (-9.1) = 6.3 dB. 10 km x 0.35 = 3.5 dB + 0.6 dB matings = 4.1 dB, headroom 2.2 dB.
  const at10km = link(LR8, 10000);
  close(at10km.budgetDb, 6.3, 0.001, '6.3 dB - the same number as LR4, from a different lane plan');
  close(at10km.odnLossDb, 4.1, 0.001, '3.5 dB fibre + 0.6 dB connectors');
  close(at10km.headroomDb, 2.2, 0.001);
  assert.strictEqual(at10km.verdict, 'fail', 'the declared 10 km does not clear the default margin');

  // (6.3 - 0.6 - 3.0) / 0.35 = 7.71 km: 2.699 + 0.6 = 3.299 dB, headroom 3.001 dB -> marginal.
  const at7710 = link(LR8, 7710);
  close(at7710.headroomDb, 3.001, 0.001);
  assert.strictEqual(at7710.verdict, 'marginal');
  const at7800 = link(LR8, 7800);
  assert.ok(at7800.headroomDb < 3, '7.8 km is over the margin: ' + at7800.headroomDb);

  // (6.3 - 0.6 - 5.0) / 0.35 = 2.0 km is the last length the 5 dB ok band allows.
  const at2000 = link(LR8, 2000);
  close(at2000.headroomDb, 5.0, 0.001);
  assert.strictEqual(at2000.verdict, 'ok');
  const at2100 = link(LR8, 2100);
  close(at2100.headroomDb, 4.97, 0.001);
  assert.strictEqual(at2100.verdict, 'marginal', '2.1 km is inside the margin but outside the ok band');
});

test('the engine cannot tell the 8-lane PMDs from the 4-lane ones, so the notes must', function () {
  // All four 400G single-mode rows are 400000 Mb/s at 1310 nm, and pointToPoint refuses a pair on
  // those two fields only. An FR8 head end into an LR8 customer end is therefore budgeted, not refused:
  // -3.5 - (-9.1) = 5.6 dB, a link neither module can run.
  const mixed = link(FR8, 1000, LR8);
  close(mixed.budgetDb, 5.6, 0.001, 'the head end launch floor against the customer end sensitivity');
  // 1 km x 0.35 = 0.35 dB of fibre + 0.6 dB matings; -3.5 - 0.95 = -4.45 dBm, 4.65 dB of headroom.
  close(mixed.headroomDb, 4.65, 0.001, 'above the 3 dB margin and short of the 5 dB ok line');
  assert.strictEqual(mixed.verdict, 'marginal', 'accepted at 1 km - the model sees two 400G 1310 nm optics');
  // The rule lives where a planner reads it: both rows say the PMDs do not interoperate.
  const mix = /not interoperate/;
  assert.ok(mix.test(registry.get('transceiver', FR8).notes), 'FR8 notes carry the mixing warning');
  assert.ok(mix.test(registry.get('transceiver', LR8).notes), 'LR8 notes carry it too');
});

done();
