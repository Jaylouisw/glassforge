'use strict';
// The catalogue had a Huawei XGS-PON root (ma5800-x7-xshf-n2, 112 ports at class N2) and a Huawei
// GPON CPE family, but no Huawei XGS-PON ONT: an XGS plant on the Huawei shelf had to end in a
// Nokia, an Adtran, a Fiberhome or the generic row - the vendor mix the Iskratel, Calix and Zyxel
// runs were each added to stop. The HN8255Ws is Huawei's own print for that plant. This suite holds
// the row to the two things a class-only CPE row can get wrong: it must carry no decibel Huawei did
// not print (its launch and overload are G.9807.1's class figures, and the note says so), and it must
// budget exactly as the class row it replaces, so choosing the product buys a name and ports, never
// headroom.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const ONT = 'huawei-hn8255ws';
const GENERIC = 'xgs-pon-ont-1xge';

// 20 km of g652d-loose-12 at 0.22 dB/km = 4.40 dB, one plc-1x32-sca spliced 15.05 + 2.05 = 17.10,
// 4 fusion splices = 0.40, 2 SC/APC matings = 0.60: ODN = 4.40 + 17.10 + 0.40 + 0.60 = 22.50 dB.
function plant(ont, lengthM, splitter) {
  return {
    olt: { model: 'xgs-pon-n2-8' },
    ont: { model: ont },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: splitter ? [{ model: splitter }] : [],
    splices: 4,
    connectors: 2
  };
}

test('the HN8255Ws loads as a Huawei XGS-PON ONT and validates clean', function () {
  const row = registry.get('ont', ONT);
  assert.ok(row, ONT + ' loads');
  assert.strictEqual(row.vendor, 'Huawei');
  assert.strictEqual(row.pon, 'xgs-pon');
  assert.strictEqual(row.rxSensitivityDbm, -28, 'the datasheet prints -28 dBm, and that is the floor');
  // G.9807.1 Table B.9.3/B.9.4 class ONU figures: the sheet prints no launch window and no overload.
  assert.strictEqual(row.txPowerDbmMin, 4, 'ONU launch floor is the class figure, not a measurement');
  assert.strictEqual(row.txPowerDbmMax, 9, 'ONU launch ceiling is the class figure');
  assert.strictEqual(row.rxOverloadDbm, -9, 'overload is the class figure');
  assert.deepStrictEqual(row.ports, { ge: 4, '10ge': 1 }, '4 GE + 1 10GE, the sheet UNI');
  const check = engine.parts.validateSpec(row);
  assert.ok(check.ok, ONT + ' validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], ONT + ' raises no warning');
  assert.ok(/^https:\/\//.test(row.sourceUrl), 'names the document the figures came from');
  assert.ok(/HN8255Ws/.test(row.notes), 'names the datasheet by model');
  assert.ok(/Replace/.test(row.notes), 'tells the buyer to replace it with the unit bought');
});

test('a 22.50 dB plant reads 9.50 dB of headroom and 8.50 dB of class', function () {
  const r = budget.opticalBudget(plant(ONT, 20000, 'plc-1x32-sca'), registry);
  close(r.odnLossDb, 22.5, 0.001, 'ODN 20 km, 1:32, 4 splices, 2 matings');
  close(r.rxPowerDbm, -18.5, 0.001, 'rx at the 4 dBm floor: 4 - 22.50');
  close(r.headroomDb, 9.5, 0.001, 'headroom: -18.50 - (-28)');
  close(r.classHeadroomDb, 8.5, 0.001, 'class headroom: 31 - 22.50');
  assert.strictEqual(r.verdict, 'ok', r.reasons.join(' | '));
});

test('the product row is the class row: same plant, same decibel', function () {
  // The 0.5/1 dB that separates the two Nokia XGS rows in this catalogue is a receiver figure a
  // vendor printed. Huawei printed none, so there is nothing to move: if these differ, the row
  // invented a decibel.
  const a = budget.opticalBudget(plant(ONT, 20000, 'plc-1x32-sca'), registry);
  const b = budget.opticalBudget(plant(GENERIC, 20000, 'plc-1x32-sca'), registry);
  for (const k of ['odnLossDb', 'rxPowerDbm', 'headroomDb', 'classHeadroomDb', 'verdict']) {
    assert.deepStrictEqual(a[k], b[k], k + ' matches the class row it replaces');
  }
  assert.strictEqual(a.ont, ONT, 'the answer names the row asked for');
  assert.strictEqual(b.ont, GENERIC, 'and the class row names itself');
});

test('an xg-pon root refuses it by name, because it is a 10G-symmetric CPE', function () {
  const design = plant(ONT, 20000, 'plc-1x32-sca');
  design.olt = { model: 'xg-pon-n2-16' };
  let err = null;
  try { budget.opticalBudget(design, registry); } catch (e) { err = e; }
  assert.ok(err, 'the pair is refused');
  assert.ok(/the OLT is xg-pon and the ONT is xgs-pon/.test(err.message), err.message);
});

test('a one-kilometre tail is an overload, and the pad is sized from the card', function () {
  // 1 km, no splitter: 0.22 + 0.40 + 0.60 = 1.22 dB. 9 dBm at the launch ceiling arrives at 7.78,
  // 16.78 dB above the -9 dBm overload point; the pad is taken at the OLT's 7 dBm top (7 - 1.22 =
  // 5.78), so 5.78 + 9 = 14.78 and sold in 1 dB steps: 15 dB.
  const r = budget.opticalBudget(plant(ONT, 1000, null), registry);
  close(r.odnLossDb, 1.22, 0.001, 'ODN 1 km, 4 splices, 2 matings');
  assert.strictEqual(r.verdict, 'fail');
  const reasons = r.reasons.join(' | ');
  assert.ok(reasons.indexOf('at the ONT ' + ONT + ' is above its overload point -9 dBm') !== -1, reasons);
  assert.strictEqual(r.attenuator.padDb, 15, 'ceil(5.78 + 9)');
  assert.strictEqual(r.attenuator.fits, true);
});

done();
