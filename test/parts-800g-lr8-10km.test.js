'use strict';
// The 800G ladder stocked DR8 500 m and FR4 2 km and stopped there, so 802.3df's 10 km rung had no row:
// a 10 km site-to-site circuit had to be designed at 400G. Two rows now stock it, and they are not
// interchangeable - one is 8 x 100G over 16 strands, the other 2 x 400G-LR4 over 4 - which the pair check
// cannot see, because it compares speed and wavelength only. This suite is the driven evidence for both
// rows' notes, not a second reading of their prose.
// Figures: Proficium Q800-LR8-MP-P (launch -1.4..+4.5, receive -7.7..+4.5 dBm per lane) and Smartoptics
// TD8004-SC4C-SO 6.4 (launch -2.7..+5.1, receive -9.8..+4.1, budget 0-7.1 dB per lane).
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const LR8 = 'qsfp-dd-800g-lr8-10km';
const X4 = 'qsfp-dd-800g-2xlr4-10km';

function run(head, cpe, lengthM, connector) {
  return engine.budget.pointToPoint({
    headEnd: { model: head },
    cpe: { model: cpe },
    spans: [{ cable: 'g652d-loose-24', lengthM: lengthM }],
    connectors: { model: connector, count: 2 }
  }, registry);
}

test('both rows are the 800G 10 km rung their sheets describe', function () {
  const lr8 = registry.get('transceiver', LR8);
  assert.strictEqual(lr8.speedMbps, 800000);
  assert.strictEqual(lr8.wavelengthNm, 1310);
  assert.strictEqual(lr8.reachM, 10000);
  assert.strictEqual(lr8.polish, 'apc', 'MPO-16/APC, not UPC');
  // 6.3 dB is -1.4 - (-7.7): the average receive minimum, never the OMAouter -6.1.
  close(lr8.txPowerDbmMin - lr8.rxSensitivityDbm, 6.3, 0.001);
  assert.ok(/manuals\.plus\/m\//.test(lr8.sourceUrl), 'the mirror the figures were read from: ' + lr8.sourceUrl);

  const x4 = registry.get('transceiver', X4);
  assert.strictEqual(x4.speedMbps, 800000);
  assert.strictEqual(x4.wavelengthNm, 1310);
  assert.strictEqual(x4.reachM, 10000);
  assert.strictEqual(x4.polish, 'upc', 'dual duplex LC/UPC');
  // 7.1 dB is -2.7 - (-9.8), which is also the sheet's own "power budget 0 - 7.1 dB".
  close(x4.txPowerDbmMin - x4.rxSensitivityDbm, 7.1, 0.001);
  assert.ok(/smartoptics\.com\/.*2xlr4.*\.pdf$/.test(x4.sourceUrl), x4.sourceUrl);
});

test('10 km at 1310 nm reads fail on the parallel-lane optic and marginal on the CWDM one', function () {
  // 10 km x 0.35 dB/km = 3.50 dB of fibre; 2 x mpo-16-apc-lowloss = 0.30 dB, so ODN 3.80 and
  // headroom 6.30 - 3.80 = 2.50 dB, under the 3 dB margin.
  const lr8 = run(LR8, LR8, 10000, 'mpo-16-apc-lowloss');
  close(lr8.odnLossDb, 3.8, 0.01);
  close(lr8.headroomDb, 2.5, 0.01);
  assert.strictEqual(lr8.verdict, 'fail');

  // The same 10 km plus 2 x lc-upc at 0.25 dB = 4.00 dB of ODN and 7.10 - 4.00 = 3.10 dB of headroom:
  // past the margin, short of the margin + 2 dB band, so marginal rather than ok.
  const x4 = run(X4, X4, 10000, 'lc-upc');
  close(x4.odnLossDb, 4.0, 0.01);
  close(x4.headroomDb, 3.1, 0.01);
  assert.strictEqual(x4.verdict, 'marginal');

  // 2,870 m, not 2,880: at 2.87 km the ODN is 1.3045 dB and the launch rounds to -2.70 dBm, which is
  // exactly 5.00 dB of headroom - the last length that reads ok.
  assert.strictEqual(run(LR8, LR8, 2870, 'mpo-16-apc-lowloss').verdict, 'ok');
  assert.strictEqual(run(LR8, LR8, 2880, 'mpo-16-apc-lowloss').verdict, 'marginal');
});

test('the 2xLR4 pair needs a 1 dB pad back to back; the parallel-lane pair does not', function () {
  // Launch ceiling +5.1 dBm against a +4.1 dBm receiver maximum: 0.5 dB of matings leaves it 0.5 dB
  // over, and the pad that fixes it still fits the 3 dB margin.
  const x4 = run(X4, X4, 0, 'lc-upc');
  assert.ok(x4.launchWindowPad, 'a pad is suggested');
  close(x4.launchWindowPad.overDb, 0.5, 0.01);
  assert.strictEqual(x4.launchWindowPad.padDb, 1);
  assert.strictEqual(x4.launchWindowPad.fits, true);
  assert.ok(x4.warnings.some(function (w) { return /overload/.test(w); }), JSON.stringify(x4.warnings));

  // +4.5 dBm launch ceiling equals the +4.5 dBm receive maximum, so 0.3 dB of MPO matings lands 0.3 dB
  // under the point: no pad, no warning.
  const lr8 = run(LR8, LR8, 0, 'mpo-16-apc-lowloss');
  assert.strictEqual(lr8.launchWindowPad, null);
  assert.strictEqual(lr8.warnings.length, 0);
});

test('reach is refused by name one metre past 10 km', function () {
  const r = run(LR8, LR8, 10001, 'mpo-16-apc-lowloss');
  assert.strictEqual(r.verdict, 'fail');
  assert.ok(r.reasons.some(function (s) { return /the route is 10001 m but the shorter optic reaches 10000 m/.test(s); }),
    JSON.stringify(r.reasons));
});

test('the engine accepts a mixed 800G pair, which is the interop gap both notes name', function () {
  // Same speed, same window: 8 x 100G parallel against 2 x 400G-LR4 is not a link, and the budget says
  // nothing about it. If this ever starts throwing, the notes have to be rewritten with it.
  const mixed = run(LR8, X4, 1000, 'lc-upc');
  assert.strictEqual(mixed.ok, true);
  // The 16-strand order is the optic's, and the link model only knows it when it is told.
  const link = engine.link.design({
    sites: { a: { lat: 51.5, lon: -0.1 }, b: { lat: 51.5, lon: 0.0 } },
    optics: { a: LR8, b: LR8 }, protection: 'single', fibres: 16, connectorModel: 'mpo-16-apc-lowloss'
  }, registry);
  assert.strictEqual(link.bom.cable[0].model, 'g652d-loose-24', '16 strands reach the 24F rung');
  assert.strictEqual(link.bom.connectors.model, 'mpo-16-apc-lowloss');
});

done();
