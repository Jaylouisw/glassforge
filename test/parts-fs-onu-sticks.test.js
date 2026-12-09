'use strict';
// FS's two SFP ONU sticks are the catalogue's only FS customer ends, and the pair exists for one
// reason: an FS plant could be rooted (fs-gsfp-43-20c, fs-xg-sfp-52-20n2i) and split (fourteen FS
// PLCs) in FS and had to end on another vendor's CPE. What these assertions pin is the printed
// receiver, because that is the figure the headroom moves with, and the one place the print changes
// a verdict rather than a number: the GPON stick's -28 dBm turns the 25.90 dB ODN below from 'fail'
// on the class row into 'marginal' here, while the XGS stick's -28.5 dBm flips no verdict at all.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const budget = engine.budget;

function pon(olt, ont, lengthM, splitter, direction, wavelength) {
  return budget.opticalBudget({
    olt: { model: olt },
    ont: { model: ont },
    direction: direction,
    wavelength: wavelength,
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: splitter ? [{ model: splitter }] : [],
    splices: splitter ? 4 : 0,
    connectors: splitter ? 2 : 0
  }, registry);
}

test('the FS GPON stick carries the printed B+ figures, not the class window', function () {
  const ont = registry.get('ont', 'fs-gpon-onu-34-20bi');
  assert.strictEqual(ont.kind, 'ont', 'a customer end, not a transceiver: the link budget reads transceiver rows only');
  assert.strictEqual(ont.pon, 'gpon', 'it terminates a PON');
  assert.strictEqual(ont.txPowerDbmMin, 0.5, 'launch floor +0.5 dBm, the class floor');
  assert.strictEqual(ont.txPowerDbmMax, 5, 'launch ceiling +5 dBm, the class ceiling');
  assert.strictEqual(ont.rxSensitivityDbm, -28, 'sensitivity -28 dBm, 1 dB better than class B+ -27');
  assert.strictEqual(ont.rxOverloadDbm, -8, 'overload -8 dBm, the class point');
  assert.deepStrictEqual(ont.ports, { sgmii: 1 }, 'the SFP cage host interface, as uf-instant carries it');
  assert.strictEqual(ont.sourceUrl, 'https://img-en.fs.com/file/datasheet/gpon-stick-datasheet.pdf');
  assert.ok(/Replace every figure here/i.test(ont.notes), 'the row says its figures must be replaced by the unit bought');
  assert.ok(/SC\/UPC/.test(ont.notes), 'the notes warn that the FS OLT row is UPC while this stick is APC');
});

test('one extra decibel of receiver flips the 20 km 1:64 plant from fail to marginal', function () {
  // 20 km x 0.22 = 4.40, 1:64 = 18.06 split + 2.44 excess = 20.50, 4 splices = 0.40, 2 matings = 0.60.
  // ODN 25.90 dB. Launch floor 1.5 dBm: receive 1.50 - 25.90 = -24.40 dBm on both rows, so the only
  // thing that moves is sensitivity: -24.40 - (-28.00) = 3.60 dB here, -24.40 - (-27.00) = 2.60 dB
  // on the class row, and the 3 dB margin sits between the two. Class headroom 28 - 25.90 = 2.10 dB.
  const fs = pon('gpon-b-plus-16', 'fs-gpon-onu-34-20bi', 20000, 'plc-1x64-sca', 'down', '1490');
  const cls = pon('gpon-b-plus-16', 'gpon-ont-b-plus-4ge', 20000, 'plc-1x64-sca', 'down', '1490');
  close(fs.odnLossDb, 25.9, 0.001, '20 x 0.22 + 20.50 + 0.40 + 0.60');
  close(fs.rxPowerDbm, -24.4, 0.001, '1.50 - 25.90');
  close(fs.headroomDb, 3.6, 0.001, '-24.40 - (-28.00)');
  close(cls.headroomDb, 2.6, 0.001, '-24.40 - (-27.00)');
  assert.strictEqual(fs.verdict, 'marginal', 'over the 3 dB margin, inside the marginal band');
  assert.strictEqual(cls.verdict, 'fail', 'under the margin on the class pair');
  close(fs.classHeadroomDb, 2.1, 0.001, '28.00 - 25.90');
  close(cls.classHeadroomDb, 2.1, 0.001, 'the class budget passes the ODN either way: it is the receiver that parts them');
});

test('the FS XGS stick carries a printed receiver the class rows do not have', function () {
  const ont = registry.get('ont', 'fs-xgs-onu-25-20ni');
  assert.strictEqual(ont.pon, 'xgs-pon');
  assert.strictEqual(ont.txPowerDbmMin, 4, 'launch floor +4 dBm, the class floor');
  assert.strictEqual(ont.txPowerDbmMax, 9, 'launch ceiling +9 dBm, the class ceiling');
  assert.strictEqual(ont.rxSensitivityDbm, -28.5, 'sensitivity -28.5 dBm, 0.5 dB better than G.9807.1 -28');
  assert.strictEqual(ont.rxOverloadDbm, -8, 'overload -8 dBm, 1 dB more tolerant than -9');
  assert.deepStrictEqual(ont.ports, { '10ge': 1 }, '10GE into the host cage');
  assert.strictEqual(ont.sourceUrl, 'https://resource.fs.com/mall/resource/xgs-onu-25-20ni-datasheet.pdf');
  assert.ok(/SKU 185594/.test(ont.notes), 'the N1 in the label is the vendor page word, and the notes say so');
  assert.ok(/Replace every figure/i.test(ont.notes));
});

test('half a decibel at 5 km on 1:32: 13.30 dB against the class row 12.80', function () {
  // 5 km x 0.22 = 1.10, 1:32 = 15.05 split + 2.05 excess = 17.10, 4 splices = 0.40, 2 matings = 0.60.
  // ODN 19.20 dB, receive 4.00 - 19.20 = -15.20 dBm, headroom -15.20 - (-28.50) = 13.30 here and
  // -15.20 - (-28.00) = 12.80 on xgs-pon-ont-1xge. Class headroom 31 - 19.20 = 11.80 on both.
  const fs = pon('xgs-pon-n2-16', 'fs-xgs-onu-25-20ni', 5000, 'plc-1x32-sca', 'down', '1490');
  const cls = pon('xgs-pon-n2-16', 'xgs-pon-ont-1xge', 5000, 'plc-1x32-sca', 'down', '1490');
  close(fs.odnLossDb, 19.2, 0.001, '1.10 + 17.10 + 0.40 + 0.60');
  close(fs.headroomDb, 13.3, 0.001, '-15.20 - (-28.50)');
  close(cls.headroomDb, 12.8, 0.001, '-15.20 - (-28.00)');
  close(fs.classHeadroomDb, 11.8, 0.001, '31.00 - 19.20');
  assert.strictEqual(fs.verdict, 'ok');
  assert.strictEqual(cls.verdict, 'ok', 'the half decibel flips no verdict on a plant the class row already passes');
});

test('upstream both XGS rows launch from the class window: 5 km at 1310 gives 19.85 dB', function () {
  // 5 km x 0.35 = 1.75, splitter 17.10, 0.40 + 0.60: ODN 19.85 dB, receive 4.00 - 19.85 = -15.85 dBm,
  // headroom -15.85 - (-28.00) = 12.15 dB on either row, because +4..+9 is the class launch window.
  const up = pon('xgs-pon-n2-16', 'fs-xgs-onu-25-20ni', 5000, 'plc-1x32-sca', 'up', '1310');
  close(up.odnLossDb, 19.85, 0.001, '1.75 + 17.10 + 0.40 + 0.60');
  close(up.headroomDb, 12.15, 0.001, '-15.85 - (-28.00)');
});

test('a 1 km tail fails on overload, and the pad the engine names is sized from -8, not -9', function () {
  // 1 km x 0.22 = 0.22 dB, 4.00 - 0.22 = 3.78 dBm at the receiver, over both overload points.
  // Pad sized at the OLT's 7 dBm ceiling: 7 - (-8) = 15 dB here, 7 - (-9) = 16 dB on the class row.
  // overDb is how far over the receiver is: 14.78 = (7 - 0.22) - (-8), 15.78 = (7 - 0.22) - (-9).
  const fs = pon('xgs-pon-n2-16', 'fs-xgs-onu-25-20ni', 1000, null, 'down', '1490');
  const cls = pon('xgs-pon-n2-16', 'xgs-pon-ont-1xge', 1000, null, 'down', '1490');
  close(fs.rxPowerDbm, 3.78, 0.001, '4.00 - 0.22');
  assert.strictEqual(fs.verdict, 'fail', 'a short tail needs a pad, not more reach');
  assert.ok(fs.attenuator, 'the engine answers with a pad, not a bare fail: ' + fs.reasons);
  assert.strictEqual(fs.attenuator.padDb, 15, '7 - (-8)');
  assert.strictEqual(cls.attenuator.padDb, 16, '7 - (-9) on the class row');
  close(fs.attenuator.overDb, 14.78, 0.001, '(7 - 0.22) - (-8)');
  close(cls.attenuator.overDb, 15.78, 0.001, '(7 - 0.22) - (-9)');
});

test('a plant cannot pair an XGS-PON stick with a GPON OLT', function () {
  assert.throws(function () {
    pon('gpon-b-plus-16', 'fs-xgs-onu-25-20ni', 1000, null, 'down', '1490');
  }, /xgs-pon.*gpon|gpon.*xgs-pon/, 'the refusal names both technologies');
});

done();
