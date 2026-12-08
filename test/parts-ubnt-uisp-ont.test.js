'use strict';
// The Ubiquiti UISP Fiber XG/XGS ONUs. Two holes, one family:
//   - the catalogue's Ubiquiti rows were all GPON (uf-olt, uf-gp-b-plus-1, uf-instant, uf-loco,
//     uf-nano-g, uf-wifi, uf-splitter-*), so a Ubiquiti plant could not be built at 10G; and
//   - every XG-PON customer end here was `generic` (xg-pon-ont-1xge, xg-pon-ont-n2b-1xge), so an
//     XG-PON plant - which has vendor roots, zte-c320-gtxo-xgpon-n2-16 among them - had no vendor CPE
//     to end on. This row is the first named XG-PON ONU in the catalogue.
// The optical window is the vendor's own "Normal TX/RX range of optical module", not an ITU class
// table, and that is the point of these assertions: one row lands exactly on class N1 and the other
// sits 1 dB inside class N2, and the engine must read each as the figure it publishes.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

function close(actual, expected, tolerance, label) {
  assert.ok(Math.abs(actual - expected) <= tolerance,
    label + ': expected ' + expected + ', got ' + actual);
}

test('the UISP Fiber XG ONU publishes the sheet window and a 2.5GE host port', function () {
  const ont = registry.get('ont', 'uisp-fiber-xg');
  assert.strictEqual(ont.pon, 'xg-pon', 'ITU-G.987 is XG-PON');
  assert.strictEqual(ont.txPowerDbmMin, 2, 'normal TX range starts at +2 dBm');
  assert.strictEqual(ont.txPowerDbmMax, 7, 'normal TX range ends at +7 dBm');
  assert.strictEqual(ont.rxSensitivityDbm, -27, 'normal RX range floor is -27 dBm');
  assert.strictEqual(ont.rxOverloadDbm, -9, 'normal RX range ceiling is -9 dBm');
  assert.deepStrictEqual(ont.ports, { '2.5ge': 1 }, 'one 100/1000/2500 MbE RJ45 LAN port');
  assert.ok(/^https:\/\/techspecs\.ui\.com\//.test(ont.sourceUrl), 'cites Ubiquiti: ' + ont.sourceUrl);
  // G.987.2 class N1 is 29 dB with the ONT launching from +2 dBm, so 2 - (-27) = 29 is the class
  // exactly - this ONU asks for no more than N1 sells, which is why it is a 26 dB CPE under the 3 dB
  // margin and not a 29 dB one.
  assert.strictEqual(ont.txPowerDbmMin - ont.rxSensitivityDbm, 29, '2 - (-27) = 29 dB of receiver');
  // Upstream against the N1 card's own receiver (xg-pon-n1-16, -27.5 dBm): 2 - (-27.5) = 29.5, half a
  // decibel of slack, the same half-decibel the generic N2b row records against its class.
  const n1 = registry.get('olt', 'xg-pon-n1-16');
  close(ont.txPowerDbmMin - n1.rxSensitivityDbm, 29.5, 0.001, 'ONT launch floor into the N1 receiver');
});

test('the UISP Fiber XGS ONU is 1 dB inside class N2, and the receiver says so first', function () {
  const ont = registry.get('ont', 'uisp-fiber-xgs');
  assert.strictEqual(ont.pon, 'xgs-pon', 'ITU-G.9807 is XGS-PON');
  assert.strictEqual(ont.txPowerDbmMin, 4, 'normal TX range starts at +4 dBm');
  assert.strictEqual(ont.txPowerDbmMax, 9, 'normal TX range ends at +9 dBm');
  assert.strictEqual(ont.rxSensitivityDbm, -26, 'normal RX range floor is -26 dBm');
  assert.strictEqual(ont.rxOverloadDbm, -9, 'normal RX range ceiling is -9 dBm');
  assert.deepStrictEqual(ont.ports, { '10ge': 1 }, 'one 100/1G/2.5G/5G/10G RJ45 LAN port');
  assert.ok(/^https:\/\/techspecs\.ui\.com\//.test(ont.sourceUrl), 'cites Ubiquiti: ' + ont.sourceUrl);
  // G.9807.1 class N2 is 31 dB: 4 - (-26) = 30 dB downstream, 1 dB short of it. The class verdict is
  // the OLT's class, so this row cannot make the class read 30 - the receiver verdict is what binds.
  assert.strictEqual(ont.txPowerDbmMin - ont.rxSensitivityDbm, 30, '4 - (-26) = 30 dB of receiver');
  const n2 = registry.get('olt', 'xgs-pon-n2-16');
  assert.strictEqual(n2.budgetDb - (ont.txPowerDbmMin - ont.rxSensitivityDbm), 1,
    '31 dB class - 30 dB row = the 1 dB the ONU is short of the class receiver');
  // Upstream keeps the decibel of slack every N2 row here carries: 4 - (-28) = 32 against 31.
  assert.strictEqual(ont.txPowerDbmMin - n2.rxSensitivityDbm, 32, '4 - (-28) = 32 dB upstream');
  // Ubiquiti's own LED thresholds corroborate the window ("signal too low (< -27 dBm)", "signal too
  // strong (>= -9 dBm)"), and the sheet disagrees with itself by 1 dB between that table and the RX
  // window - which is what the row's note records rather than picking the friendlier figure.
  assert.ok(/-26 dBm/.test(ont.notes), 'the note names the sensitivity it carries');
  assert.ok(/LED/.test(ont.notes), 'and the check that corroborates it');
});

test('one 18.2 dB ODN reads a different headroom on every row, one decibel at a time', function () {
  // 20 km of g652d-loose-12 at 1490 nm = 4.40 dB, one plc-1x16-sca = 13.80 dB, no splices or matings:
  // ODN 18.20 dB, the splitter's own note arithmetic (12.04 + 1.76).
  const plant = function (olt, ont) {
    return budget.opticalBudget({
      olt: { model: olt }, ont: { model: ont }, wavelength: '1490', direction: 'down',
      spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
      splitters: [{ model: 'plc-1x16-sca' }], splices: 0, connectors: 0
    }, registry);
  };
  const xg = plant('xg-pon-n1-16', 'uisp-fiber-xg');
  close(xg.odnLossDb, 18.2, 0.001, '4.40 fibre + 13.80 splitter');
  close(xg.headroomDb, 10.8, 0.001, '29 dB receiver - 18.2 dB ODN');
  close(xg.classHeadroomDb, 10.8, 0.001, 'N1 29 dB - 18.2 dB ODN');
  const xgGeneric = plant('xg-pon-n1-16', 'xg-pon-ont-1xge');
  close(xgGeneric.headroomDb, 11.8, 0.001, 'the -28 dBm generic row holds 1 dB more');
  assert.strictEqual(xgGeneric.headroomDb - xg.headroomDb, 1, 'one decibel, the receiver difference');

  const xgs = plant('xgs-pon-n2-16', 'uisp-fiber-xgs');
  close(xgs.headroomDb, 11.8, 0.001, '30 dB row - 18.2 dB ODN');
  close(xgs.classHeadroomDb, 12.8, 0.001, 'N2 31 dB - 18.2 dB ODN');
  assert.strictEqual(xgs.classHeadroomDb - xgs.headroomDb, 1,
    'the receiver binds 1 dB before the class does - the shortfall this row carries');
  assert.strictEqual(xgs.verdict, 'ok', 'a short ODN still passes both verdicts');
});

test('a 1 km tail overdrives the XGS ONU and the pad is 16 dB', function () {
  // 1 km x 0.22 = 0.22 dB ODN, so the +4 dBm launch floor arrives at +3.78 dBm into a -9 dBm
  // overload point. The pad is set from the OLT's 7 dBm ceiling: 7 - (-9) = 16 dB, which is exactly
  // G.9807.1's minimum ODN loss for class N2 - window and class agree at the loud end.
  const r = budget.opticalBudget({
    olt: { model: 'xgs-pon-n2-16' }, ont: { model: 'uisp-fiber-xgs' },
    wavelength: '1490', direction: 'down',
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }], splices: 0, connectors: 0
  }, registry);
  close(r.odnLossDb, 0.22, 0.001, '1.0 km x 0.22 dB/km');
  close(r.rxPowerDbm, 3.78, 0.001, '4 dBm - 0.22 dB');
  assert.strictEqual(r.verdict, 'fail', '3.78 dBm is 12.78 dB above a -9 dBm overload point');
  assert.ok(r.attenuator && r.attenuator.padDb === 16, '7 - (-9) = 16 dB: ' + JSON.stringify(r.attenuator));
});

test('the XG ONU cannot terminate an XGS-PON plant, by name', function () {
  assert.throws(function () {
    budget.opticalBudget({
      olt: { model: 'xgs-pon-n2-16' }, ont: { model: 'uisp-fiber-xg' },
      wavelength: '1490', spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }], splices: 0
    }, registry);
  }, /the OLT is xgs-pon and the ONT is xg-pon - they cannot share a PON/);
});

done();
