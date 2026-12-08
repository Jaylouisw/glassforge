'use strict';
// The catalogue's Fiberhome XGS-PON row is an ONU with no root: fiberhome-an5221-f8upx is an XGS-PON
// box ONU, and the only Fiberhome OLT row is the GPON C+ AN6001-GF16. `budget.opticalBudget` refuses
// that pair - "the OLT is gpon and the ONT is xgs-pon - they cannot share a PON" - so the ONU could be
// specified and never designed with. Measured over the whole catalogue, it is the only vendor the
// matrix leaves open: every other non-generic ONT has a root of its own vendor and PON.
//
// The row is the GPON twin's shelf - Fiberhome AN6001-GF16, 1U mini box, 16 Agile-PON ports, 2048
// ONUs, 60 km maximum PON distance (datasheet en.fiberhome.com/u/cms/fhgj/202602/27165400rcdf.pdf,
// whose module table lists "XGS/GP-COMBO enhanced" for PON 1-16 and prints no per-module optics) - with
// Fiberhome's XGS-PON COMBO SFP+ in every port. The optics come from Fiberhome's own module table,
// AN6000 Series Hardware Description Version B (03/2021) section 6.2.4, module code
// "10/10G: 10/2.5G: 2.5/1.25G-20km-XGS-PON: XG-PON: GPON OLT-SFP+ (C+ ODN CLASS)".
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const budget = engine.budget;

const XGS = 'fiberhome-an6001-gf16-xgs-n2';
const GPON = 'fiberhome-an6001-gf16-cplus';
const ONU = 'fiberhome-an5221-f8upx';

test('the row carries Fiberhome XGS combo module figures, and class N2 is the class it meets', function () {
  const row = registry.get('olt', XGS);
  // AN6000 Series Hardware Description (Version B), 6.2.4 GPON & XGS-PON Combo Optical Module:
  // output 5 to 8 dBm, receiving sensitivity -29 dBm, overload -8 dBm at 9.953 Gbit/s.
  assert.strictEqual(row.txPowerDbmMin, 5, 'the module launches at +5 dBm at its floor');
  // The sheet prints 5..8 dBm; the row carries 7 as its ceiling, because class N2 allows an ODN as
  // short as 16 dB and an XGS-PON ONU overloads at -9 dBm: 7 - (-9) = 16 dB is exactly that floor,
  // while the sheet's 8 would be 17 dB - 1 dB of overdrive on a legal plant (parts-xgs-optics).
  assert.strictEqual(row.txPowerDbmMax, 7, 'the class-compatible ceiling, not the sheet 8 dBm top');
  assert.strictEqual(row.txPowerDbmMax - (-9), 16, 'the ceiling is exactly the N2 16 dB ODN floor');
  assert.strictEqual(8 - (-9), 17, 'the sheet 8 dBm would sit 1 dB past that floor');
  assert.strictEqual(row.rxSensitivityDbm, -29, 'XGS-PON sensitivity at 9.953 Gbit/s');
  assert.strictEqual(row.rxOverloadDbm, -8, 'XGS-PON overload at 9.953 Gbit/s');
  // 5 - (-29) = 34 dB of span, and the class budgets 31: the class figure, not the optics, is the verdict.
  assert.strictEqual(row.txPowerDbmMin - row.rxSensitivityDbm, 34, 'raw span the module publishes');
  assert.strictEqual(row.budgetDb, 31, 'ITU-T G.9807.1 class N2 budget');
  assert.strictEqual(row.pon, 'xgs-pon');
  assert.strictEqual(row.class, 'N2');
  // One box, one port count: the GPON twin's 16 ports and the datasheet's 2048 ONUs.
  assert.strictEqual(row.ports, 16);
  assert.strictEqual(row.maxSplitRatio, 128);
  assert.strictEqual(row.ports * row.maxSplitRatio, 2048, 'the sheet 2048 ONUs');
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published N2 figure, not a variant');
  assert.ok(/replace[\s\S]{0,300}?purchased/i.test(row.notes), 'the note tells the buyer to replace it');
});

test('the module beats N2 by 1 dB a side and misses E1 by 1 dB a side, so it is an N2 row', function () {
  const row = registry.get('olt', XGS);
  const n2 = registry.get('olt', 'xgs-pon-n2-16');
  const e1 = registry.get('olt', 'xgs-pon-e1-16');
  // G.9807.1 N2: launch 4..7, -28 dBm sensitivity, -7 dBm overload. E1: launch 6..9, -30, -9.
  assert.strictEqual(row.txPowerDbmMin - n2.txPowerDbmMin, 1, '1 dB over the N2 launch floor');
  assert.strictEqual(n2.rxSensitivityDbm - row.rxSensitivityDbm, 1, '1 dB more sensitive than N2');
  assert.strictEqual(n2.rxOverloadDbm - row.rxOverloadDbm, 1, '1 dB more overload than N2');
  // E1 is the other side of the same line: 1 dB short on each axis, so the row must not claim E1 33 dB.
  assert.strictEqual(e1.txPowerDbmMin - row.txPowerDbmMin, 1, '1 dB under the E1 launch floor');
  assert.strictEqual(row.rxSensitivityDbm - e1.rxSensitivityDbm, 1, '1 dB short of E1 sensitivity');
  assert.strictEqual(row.rxOverloadDbm - e1.rxOverloadDbm, 1, '1 dB short of E1 overload');
  assert.notStrictEqual(row.budgetDb, e1.budgetDb, 'the E1 33 dB is not this row budget');
});

test('a Fiberhome XGS-PON plant budgets, where the GPON root of the same box refuses the pair', function () {
  function plant(olt) {
    // 20 km of g652d-loose-12 at 1490 nm: 20 x 0.22 = 4.40; plc-1x64-sca 18.06 + 2.44 = 20.50;
    // 4 fusion splices x 0.10 = 0.40; 2 SC/APC matings x 0.30 = 0.60  ->  ODN 25.90 dB.
    return budget.opticalBudget({
      olt: { model: olt }, ont: { model: ONU }, wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
      splitters: [{ model: 'plc-1x64-sca' }], splices: 4, connectors: 2
    }, registry);
  }
  throws(function () { plant(GPON); }, 'cannot share a PON',
    'the GPON twin cannot carry an XGS-PON ONU');
  const r = plant(XGS);
  close(r.odnLossDb, 25.9, 0.001, 'ODN loss');
  close(r.rxPowerDbm, 5 - 25.9, 0.001, 'receive power at the module +5 dBm launch floor');
  close(r.headroomDb, 7.1, 0.001, 'headroom above the ONU -28 dBm receiver: -20.90 + 28');
  close(r.classHeadroomDb, 31 - 25.9, 0.001, 'class headroom against the 31 dB N2 budget');
  assert.strictEqual(r.verdict, 'ok', r.reasons.join(' / '));
  assert.strictEqual(r.technology, 'pon');
  // The GPON twin on the same glass: same ODN, and 2.00 dB less received power because it launches at +3.
  const twin = budget.opticalBudget({
    olt: { model: GPON }, ont: { model: 'gpon-ont-4ge' }, wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
    splitters: [{ model: 'plc-1x64-sca' }], splices: 4, connectors: 2
  }, registry);
  close(twin.odnLossDb, 25.9, 0.001, 'the glass does not care which PON is on it');
  close(r.rxPowerDbm - twin.rxPowerDbm, 2, 0.001, 'the 2 dB between the twins is the module launch floor');
});

test('the shelf designs a small XGS-PON estate, and its 1:8 site is refused for overload, not for the pair', function () {
  const points = [];
  for (let i = 0; i < 12; i++) points.push({ name: 'H' + i, lat: 51.5 + i * 0.0009, lon: -0.1 });
  function run(ratio) {
    return engine.design.synthesise(points, {
      headEnd: { lat: 51.499, lon: -0.1006, name: 'PoP' },
      technology: 'pon',
      pon: { olt: XGS, ont: ONU, ratios: [ratio], maxDropM: 400 }
    }, registry).candidates[0];
  }
  // 1:8 is 10.50 dB of splitter and the tails are tens of metres, so the ONU sees about 5 - 11 = -6 dBm
  // against its -9 dBm overload: a true refusal, and it names the ONU rather than the root.
  const small = run(8);
  assert.strictEqual(small.feasible, false);
  assert.ok(small.reasons.some(function (r) { return /overload/i.test(r) && r.indexOf(ONU) !== -1; }),
    'an overload refusal naming the ONU: ' + small.reasons.join(' / '));
  assert.ok(!small.reasons.some(function (r) { return /cannot share a PON|unknown .* model/.test(r); }),
    'the pair itself is never the refusal: ' + small.reasons.join(' / '));
  // 1:32 is 16.5 dB of splitter, which is past the same overload, so the same estate designs.
  const big = run(32);
  assert.strictEqual(big.feasible, true, big.reasons.join(' / '));
  assert.deepStrictEqual(big.reasons, []);
  assert.strictEqual(big.metrics.splitters, 2, 'twelve houses at 1:32 cluster into two sites');
  assert.ok(big.metrics.cableM > 0, 'the BOM buys cable');
});

done();
