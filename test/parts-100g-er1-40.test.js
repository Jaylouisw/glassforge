'use strict';
// The single-lambda 100G family stopped at ER1-30, and the next rung up was ER4: four LAN-WDM carriers and
// four EMLs for a 32-36 km crossing one carrier carries. The 100G Lambda MSA Rev 1.1 defines 100G-ER1-40 in
// the same document as LR1-20 and ER1-30 (max channel insertion loss 18 dB, min 10.5 dB), and this row
// carries the class as the informative averages the engine subtracts. These assertions pin the figures and
// the three verdicts a designer gets wrong on it: its own 40 km reads MARGINAL, not ok; a short span is
// OVERLOADED at the floor launch and needs a pad, not more reach; and the pad that closes at exactly 30 km
// is the MSA 10.5 dB minimum channel loss, not a coincidence.
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const budget = engine.budget;
const ER40 = { model: 'qsfp28-100g-er1-40km' };
const ER30 = { model: 'qsfp28-100g-er1-30km' };
const ER4 = { model: 'qsfp28-100g-er4-40km' };

// G.652.D at 0.35 dB/km: the row's 1310 nm window is a key every cable here publishes.
function link(optic, lengthM, connectors, splices) {
  return budget.pointToPoint({
    headEnd: optic,
    cpe: optic,
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    connectors: connectors === undefined ? 0 : connectors,
    splices: splices === undefined ? 0 : splices
  }, registry);
}

test('ER1-40 carries its class figures, not one module reading', function () {
  // Gigalight GQS-SPO101-ER1C: launch 1.7..+7.1 dBm, average receive -16.0..-3.4 dBm, OMAouter
  // sensitivity -13.8 dBm, 40 km with KP-FEC, duplex LC/UPC. FS, FiberStamp and ETULink print the
  // same 1.7 / 7.1 / -16 / -3.4 / -13.8 set, so these are the class and not one sheet's reading.
  const row = registry.get('transceiver', 'qsfp28-100g-er1-40km');
  assert.strictEqual(row.speedMbps, 100000, 'one 100G service, not two');
  assert.strictEqual(row.wavelengthNm, 1310, 'one carrier, rounded to the cable key every cable publishes');
  assert.strictEqual(row.reachM, 40000, 'ER1-40 is the 40 km rung');
  assert.strictEqual(row.txPowerDbmMin, 1.7, 'average launch MIN is +1.7 dBm');
  assert.strictEqual(row.txPowerDbmMax, 7.1, 'average launch MAX is +7.1 dBm');
  assert.strictEqual(row.rxSensitivityDbm, -16, 'average receive MIN, not the -13.8 dBm OMAouter figure');
  assert.strictEqual(row.rxOverloadDbm, -3.4, 'average receive MAX is -3.4 dBm');
  assert.strictEqual(row.polish, 'upc', 'duplex LC/UPC, so the UPC connector rows mate it');
  assert.ok(/^https:\/\//.test(row.sourceUrl), row.sourceUrl);
  assert.ok(row.notes.indexOf('KP-FEC') !== -1, 'FEC is part of the class, not an option: ' + row.notes);
  assert.ok(row.notes.indexOf('replace the row with the module actually purchased') !== -1, row.notes);
  // The arithmetic the engine uses: 1.7 - (-16.0) = 17.7 dB, 0.3 dB under the MSA 18 dB channel class,
  // because the class is measured at OMA/TDECQ and these are the informative averages.
  const probe = budget.pointToPoint({
    headEnd: ER40, cpe: ER40, spans: [{ cable: 'g652d-loose-12', lengthM: 10000 }], connectors: 0, splices: 0
  }, registry);
  assert.strictEqual(probe.budgetDb, 17.7);
});

test('ER1-40 is marginal at its own reach and ok only to 36.3 km', function () {
  // 40 km x 0.35 = 14.0 dB of glass; 17.7 - 14.0 = 3.7 dB of headroom, above the 3 dB margin and under
  // the 5 dB that ok needs.
  const forty = link(ER40, 40000);
  assert.strictEqual(forty.odnLossDb, 14);
  assert.strictEqual(forty.headroomDb, 3.7);
  assert.strictEqual(forty.verdict, 'marginal', 'a 17.7 dB budget is not a promise about 40 km');
  assert.ok(/0\.7 dB above the 3 dB design margin/.test(forty.marginalReason), forty.marginalReason);
  // 30 km x 0.35 = 10.5 dB; 17.7 - 10.5 = 7.2 dB, comfortably ok.
  const thirty = link(ER40, 30000);
  assert.strictEqual(thirty.odnLossDb, 10.5);
  assert.strictEqual(thirty.headroomDb, 7.2);
  assert.strictEqual(thirty.verdict, 'ok');
  // The last length that reads ok: 17.7 - 5 = 12.7 dB of loss, 12.7 / 0.35 = 36.28 km.
  assert.strictEqual(link(ER40, 36300).headroomDb, 5);
  assert.strictEqual(link(ER40, 36300).verdict, 'ok');
  assert.strictEqual(link(ER40, 36400).headroomDb, 4.96);
  assert.strictEqual(link(ER40, 36400).verdict, 'marginal');
  // Past 40 km the reach verdict refuses it by name rather than the receiver.
  const far = link(ER40, 40001);
  assert.strictEqual(far.verdict, 'fail');
  assert.ok(far.reasons.some(function (r) { return r.indexOf('shorter optic reaches 40000 m') !== -1; }),
    JSON.stringify(far.reasons));
});

test('ER1-40 overdrives the far end on a short span: the pad is not optional', function () {
  // Launch floor 1.7 dBm against a -3.4 dBm receive maximum: 1.7 - (-3.4) = 5.1 dB is the minimum loss,
  // so anything under 5.1 / 0.35 = 14.6 km is over at the floor launch. 1.7 dBm is also over the
  // sheet's -3 dBm damage threshold, which is why this is a fail and not a warning.
  const bare = link(ER40, 1);
  assert.strictEqual(bare.verdict, 'fail');
  assert.ok(bare.reasons.some(function (r) { return r.indexOf('overload') !== -1; }), JSON.stringify(bare.reasons));
  assert.ok(bare.attenuator, 'the verdict must name the pad, not more reach');
  // Sized at the top of the window: 7.1 - 0 + 3.4 = 10.5 dB, ceiled to a whole dB.
  assert.strictEqual(bare.attenuator.padDb, 11, 'ceil(7.1 + 3.4) = 11 dB');
  // 5 km x 0.35 = 1.75 dB; 7.1 - 1.75 + 3.4 = 8.75 dB, ceiled to 9.
  assert.strictEqual(link(ER40, 5000).attenuator.padDb, 9);
  // 14.6 km x 0.35 = 5.11 dB: 1.7 - 5.11 = -3.41 dBm, inside the -3.4 dBm ceiling, so no floor pad -
  // but at the +7.1 dBm ceiling it is still 6 dB over, and the budget says so instead of passing.
  const edge = link(ER40, 14600);
  assert.strictEqual(edge.verdict, 'ok');
  assert.strictEqual(edge.attenuator, null, 'the floor launch is inside the receiver, so no mandatory pad');
  assert.ok(edge.launchWindowPad, 'a hot module still overdrives it: ' + JSON.stringify(edge.launchWindowPad));
  assert.strictEqual(edge.launchWindowPad.padDb, 6);
});

test('the launch-window pad closes at 30 km, which is the MSA 10.5 dB minimum channel loss', function () {
  // 7.1 - (-3.4) = 10.5 dB is the least channel loss the class tolerates; at 0.35 dB/km that is
  // 30 km, and that is exactly where launchWindowPad goes from 2 dB at 25 km to none.
  assert.strictEqual(link(ER40, 25000).launchWindowPad.padDb, 2);
  assert.strictEqual(link(ER40, 30000).launchWindowPad, null);
});

test('ER1-40 is the rung ER1-30 cannot reach and ER4 over-buys', function () {
  // ER1-30 at 40 km: 14.7 - 14.0 = 0.7 dB of headroom, plus the 30 km reach refusal.
  const er30 = link(ER30, 40000);
  assert.strictEqual(er30.verdict, 'fail');
  assert.strictEqual(er30.headroomDb, 0.7);
  // ER4 costs four lanes and still reads 4.0 dB of headroom at 40 km: this row does not replace it,
  // it replaces four carriers on a span one carries.
  const er4 = link(ER4, 40000);
  assert.strictEqual(er4.headroomDb, 4);
  // 36 km with two fusion splices and two SC/APC matings: 12.6 + 0.2 + 0.6 = 13.4 dB of ODN,
  // 17.7 - 13.4 = 4.3 dB of headroom, marginal.
  const jointed = link(ER40, 36000, 2, 2);
  assert.strictEqual(jointed.odnLossDb, 13.4);
  assert.strictEqual(jointed.headroomDb, 4.3);
  assert.strictEqual(jointed.verdict, 'marginal');
});

done();
