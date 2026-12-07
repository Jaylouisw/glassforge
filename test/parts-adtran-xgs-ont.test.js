'use strict';
// The catalogue's XGS-PON customer ends were class rows or vendor rows without a printed optical
// block: xgs-pon-ont-1xge carries G.9807.1 Table B.9.4's ONU window (+4.0..+9.0 dBm launch, -28.0 dBm
// sensitivity, -9.0 dBm overload). A class window is what the recommendation allows any ONU to do; a
// data sheet is what the box in the van guarantees. Adtran's SDX 630 sheet prints +4 to +8 dBm, one dB
// under the class ceiling, and the ceiling is the figure the launch-window (overload/pad) check reads.
// These assertions pin the datasheet figures and the two places the difference can and cannot show:
// a downstream budget cannot move (it is built on the floor, +4 on both rows), and a short upstream
// run must move by exactly the 1 dB the ceiling lost.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const budget = engine.budget;

function pon(ontModel, direction, lengthM, splitters) {
  return budget.opticalBudget({
    olt: { model: 'xgs-pon-n2-16' },
    ont: { model: ontModel },
    direction: direction,
    wavelength: direction === 'up' ? '1310' : '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: splitters,
    splices: 0,
    connectors: 2
  }, registry);
}

test('the SDX 630 row carries the launch and receive window its data sheet prints', function () {
  // adtran.com SDX 630 data sheet (7 Oct 2025), "Network interfaces": XGS-PON, single-fibre SC/APC,
  // 9.9532 Gbit/s symmetric, 1577/1270 nm, and "Power level(s) Transmit: +4 to +8dBm, Receive: -9 to
  // -28dBm". Receive -9..-28 is a window whose -9 upper bound is the overload point (a receiver is
  // blind above it) and whose -28 is the sensitivity; the class rows here read the same pair.
  const ont = registry.get('ont', 'adtran-sdx-630');
  assert.strictEqual(ont.pon, 'xgs-pon', 'an XGS-PON customer end');
  assert.strictEqual(ont.txPowerDbmMin, 4, 'launch floor is the class floor, +4.0 dBm');
  assert.strictEqual(ont.txPowerDbmMax, 8, 'launch ceiling is +8.0 dBm, 1 dB under the class +9');
  assert.strictEqual(ont.rxSensitivityDbm, -28, 'receiver sensitivity -28.0 dBm');
  assert.strictEqual(ont.rxOverloadDbm, -9, 'receiver overload -9.0 dBm');
  assert.deepStrictEqual(ont.ports, { '10ge': 1 }, 'the SFP+ cage is the host interface');
  assert.strictEqual(ont.sourceUrl, 'https://www.adtran.com/-/media/adtran/resources/data-sheets/pdfs/sdx-630.pdf');
  assert.ok(/Replace this row with the module actually purchased/i.test(ont.notes), ont.notes);
  const cls = registry.get('ont', 'xgs-pon-ont-1xge');
  assert.strictEqual(cls.txPowerDbmMin, 4, 'class floor is +4.0 dBm too');
  assert.strictEqual(cls.txPowerDbmMax, 9, 'class ceiling is +9.0 dBm');
});

test('a downstream budget is identical on both rows, because it is built on the floor launch', function () {
  // 5 km x 0.22 dB/km (G.652.D at 1490) = 1.10; 1:32 = 15.05 split + 2.05 excess = 17.10;
  // 2 connector pairs x 0.30 = 0.60  ->  ODN 18.80 dB. N2 class 31 - 18.80 = 12.20 dB of class
  // headroom, and +4.0 - 18.80 = -14.80 dBm into a -28 dBm receiver = 13.20 dB of headroom.
  const viaVendor = pon('adtran-sdx-630', 'down', 5000, [{ model: 'plc-1x32-sca' }]);
  const viaClass = pon('xgs-pon-ont-1xge', 'down', 5000, [{ model: 'plc-1x32-sca' }]);
  close(viaVendor.odnLossDb, 18.8, 0.001, 'ODN loss');
  close(viaVendor.rxPowerDbm, -14.8, 0.001, 'receive power');
  close(viaVendor.headroomDb, 13.2, 0.001, 'headroom');
  close(viaVendor.classHeadroomDb, 12.2, 0.001, 'class headroom');
  assert.strictEqual(viaVendor.verdict, 'ok');
  assert.strictEqual(viaVendor.odnLossDb, viaClass.odnLossDb, 'same floor launch, so the ODN does not move');
  assert.strictEqual(viaVendor.headroomDb, viaClass.headroomDb, 'nor does the headroom');
  assert.strictEqual(viaVendor.verdict, viaClass.verdict);
});

test('a short upstream run overshoots the OLT overload by 1 dB less on the data-sheet row', function () {
  // 100 m x 0.35 dB/km (1310) = 0.035; 1:2 = 3.01 split + 0.59 excess = 3.60; 2 connectors = 0.60
  // -> ODN 4.235 dB, so at the floor launch the receiver reads 4.0 - 4.235 = -0.24 dBm.
  // The launch-window check runs at the CEILING, where the module may sit: this row 8 - 4.235 = +3.765,
  // the class row 9 - 4.235 = +4.765. Against the N2 OLT's -7 dBm overload that is 10.76 and 11.76 dB
  // over, and the pad the engine names is that overshoot rounded up: 11 dB vs 12 dB. The higher class
  // ceiling is the one that needs the bigger pad - the data sheet is the gentler of the two.
  const vendor = pon('adtran-sdx-630', 'up', 100, [{ model: 'plc-1x2-sca' }]);
  const cls = pon('xgs-pon-ont-1xge', 'up', 100, [{ model: 'plc-1x2-sca' }]);
  close(vendor.odnLossDb, 4.235, 0.001, 'ODN loss');
  close(vendor.rxPowerDbm, -0.24, 0.001, 'receive power at the floor launch');
  assert.strictEqual(vendor.verdict, 'fail', 'a 100 m run is over the OLT overload point and needs a pad');
  assert.ok(vendor.attenuator, 'the engine answers with a pad, not a bare fail: ' + vendor.reasons);
  assert.strictEqual(vendor.overloadDbm, -7, 'the N2 OLT overload point is -7 dBm');
  close(vendor.attenuator.overDb, 10.76, 0.001, '10.76 = (8 - 4.235) + 7');
  close(cls.attenuator.overDb, 11.76, 0.001, 'the class row is 1 dB further over, from its +9 ceiling');
  assert.strictEqual(vendor.attenuator.padDb, 11, '11 dB of pad');
  assert.strictEqual(cls.attenuator.padDb, 12, '12 dB on the class row');
  assert.strictEqual(vendor.attenuator.atTxDbm, 8, 'sized at this row top of window');
  assert.strictEqual(cls.attenuator.atTxDbm, 9, 'and at the class row top of window');
});

done();
