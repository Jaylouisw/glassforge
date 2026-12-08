'use strict';
// The catalogue could not design a ZTE 10G plant. ZTE's only 10G root was
// zte-c320-gtxo-xgpon-n2-16 (GTXO, XG-PON1 - 9.95 Gbit/s down but 2.49 Gbit/s up) and every ZTE
// customer end was GPON, so an operator selling symmetric 10G on a ZTE shelf rooted the plant on a
// Huawei, Nokia, Calix or DZS. GTTO is ZTE's XGS-PON board for the same chassis: the ZXA10
// C300/C350/C320 Hardware Description (xcombg.com/upload/ZTE.pdf, the source the GTXO row cites)
// lists it in Table 3-1 as the 8-port XGS-PON interface card and gives 8 interfaces at 9.953 Gbit/s
// both ways in section 3.3.6; the C320 is the 2U shelf with two service-card slots, so 16 ports is
// two boards. The CPE is the ZXHN F8648P, whose own datasheet prints interfaces and no dBm.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const budget = engine.budget;

const XGS = 'zte-c320-gtto-xgs-n2-16';
const XGPON = 'zte-c320-gtxo-xgpon-n2-16';
const GPON_ONU = 'zte-f660';
const ONT = 'zte-f8648p';

test('the root is two GTTO boards, and the class N2 optics are ZTE table and class at once', function () {
  const row = registry.get('olt', XGS);
  // ZTE's XGS-PON module table, N2a: +4..+7 dBm launch, -28 dBm sensitivity, -7 dBm saturation.
  assert.strictEqual(row.txPowerDbmMin, 4, 'N2a launch floor is +4 dBm');
  assert.strictEqual(row.txPowerDbmMax, 7, 'N2a launch ceiling is +7 dBm');
  assert.strictEqual(row.rxSensitivityDbm, -28, 'N2a receiver sensitivity is -28 dBm');
  assert.strictEqual(row.rxOverloadDbm, -7, 'N2a saturation is -7 dBm');
  // What makes this row honest: the vendor table and ITU-T G.9807.1 class N2 are the same four
  // figures, so no decibel had to be substituted for a measurement nobody printed.
  const n2 = registry.get('olt', 'xgs-pon-n2-16');
  assert.deepStrictEqual(
    [row.txPowerDbmMin, row.txPowerDbmMax, row.rxSensitivityDbm, row.rxOverloadDbm],
    [n2.txPowerDbmMin, n2.txPowerDbmMax, n2.rxSensitivityDbm, n2.rxOverloadDbm],
    'the ZTE module table is the class N2 row for row');
  assert.strictEqual(row.budgetDb, 31, 'class N2 is 31 dB of ODN');
  assert.strictEqual(row.pon, 'xgs-pon');
  assert.strictEqual(row.class, 'N2');
  // 16 ports = two 8-port GTTO boards in the C320's two service-card slots.
  assert.strictEqual(row.ports, 16);
  assert.strictEqual(row.maxSplitRatio, 128);
  assert.strictEqual(row.ports / 8, 2, 'two 8-port boards, not a 16-port card');
  assert.strictEqual(row.ports * row.maxSplitRatio, 2048, 'inside the 2048-ONU shelf capacity ZTE prints');
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published N2 figure');
  assert.ok(/replace[\s\S]{0,400}?purchased/i.test(row.notes), 'the note tells the buyer to replace it');
});

test('the CPE carries ZTE interfaces and the G.9807.1 ONU receiver, and says which is which', function () {
  const ont = registry.get('ont', ONT);
  assert.strictEqual(ont.pon, 'xgs-pon');
  // ZTE prints one SC/APC XGS-PON WAN port, 1x10GE + 4xGE, 2 POTS, USB 3.0 and Wi-Fi 6, and no dBm,
  // so the four optical figures are the class ONU row every xgs-pon ONT here carries
  // (G.9807.1 Table B.9.3/B.9.4: ONU launch 4..9, sensitivity -28, overload -9).
  assert.deepStrictEqual(ont.ports, { ge: 4, '10ge': 1 }, 'one 10GE and four GE LAN ports');
  assert.strictEqual(ont.txPowerDbmMin, 4, 'ONU mean launch floor');
  assert.strictEqual(ont.txPowerDbmMax, 9, 'ONU mean launch ceiling');
  assert.strictEqual(ont.rxSensitivityDbm, -28, 'ONU sensitivity');
  assert.strictEqual(ont.rxOverloadDbm, -9, 'ONU overload');
  assert.ok(/class/i.test(ont.notes) && /not a measurement/i.test(ont.notes),
    'the note says the optics are the class, not a measurement');
  const check = parts.validateSpec(ont);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.ok(/replace[\s\S]{0,400}?purchased/i.test(ont.notes), 'the note tells the buyer to replace it');
});

test('a ZTE XGS-PON plant budgets, where the ZTE XG-PON root and the ZTE GPON CPE refuse the pair', function () {
  function plant(olt, ont) {
    // 12 km of g652d-loose-12 at 1490 nm: 12 x 0.22 = 2.64; plc-1x32-sca 15.05 + 2.05 = 17.10;
    // 4 fusion splices x 0.10 = 0.40; 2 SC/APC matings x 0.30 = 0.60  ->  ODN 20.74 dB.
    return budget.opticalBudget({
      olt: { model: olt }, ont: { model: ont }, wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 12000 }],
      splitters: [{ model: 'plc-1x32-sca' }], splices: 4, connectors: 2
    }, registry);
  }
  throws(function () { plant(XGPON, ONT); }, 'cannot share a PON',
    'an XG-PON1 root cannot carry an XGS-PON gateway');
  throws(function () { plant(XGS, GPON_ONU); }, 'cannot share a PON',
    'an XGS-PON root cannot carry the GPON CPE that was all ZTE had here');

  const r = plant(XGS, ONT);
  close(r.odnLossDb, 20.74, 0.001, 'ODN loss (2.64 + 17.10 + 0.40 + 0.60)');
  // The budget runs from the +4 dBm launch floor, not the ceiling: 4 - 20.74 = -16.74 dBm.
  close(r.rxPowerDbm, -16.74, 0.001, 'receive power at the launch floor');
  close(r.headroomDb, 11.26, 0.001, 'headroom above the -28 dBm ONU receiver (-16.74 + 28)');
  close(r.classHeadroomDb, 10.26, 0.001, 'class headroom against 31 dB (31 - 20.74)');
  assert.strictEqual(r.verdict, 'ok', r.reasons.join(' / '));
  assert.strictEqual(r.technology, 'pon');
  // Choosing the vendor moves no decibel: the generic N2 root answers the same figures.
  const generic = plant('xgs-pon-n2-16', ONT);
  assert.deepStrictEqual([r.odnLossDb, r.rxPowerDbm, r.headroomDb, r.classHeadroomDb],
    [generic.odnLossDb, generic.rxPowerDbm, generic.headroomDb, generic.classHeadroomDb],
    'a class row changes the port table and the vendor, never the physics');
});

test('the upstream verdict is budgeted at 1310 nm, where the same glass is 1.56 dB lossier', function () {
  const r = budget.opticalBudget({
    olt: { model: XGS }, ont: { model: ONT }, direction: 'up', wavelength: '1310',
    spans: [{ cable: 'g652d-loose-12', lengthM: 12000 }],
    splitters: [{ model: 'plc-1x32-sca' }], splices: 4, connectors: 2
  }, registry);
  // 12 x 0.35 = 4.20 + 17.10 + 0.40 + 0.60 = 22.30 dB; the ONT launches at +4, so -18.30 dBm
  // arrives at a -28 dBm OLT receiver: 9.70 dB of headroom, 8.70 dB inside the class.
  close(r.odnLossDb, 22.3, 0.001, 'upstream ODN loss');
  close(r.headroomDb, 9.7, 0.001, 'headroom against the -28 dBm OLT receiver');
  close(r.classHeadroomDb, 8.7, 0.001, 'class headroom against 31 dB');
  assert.strictEqual(r.verdict, 'ok', r.reasons.join(' / '));
});

test('a short XGS tail fails on overload, and the pad is sized from the +7 dBm ceiling', function () {
  // 1 km of g652d-loose-12 plus one SC/APC mating is 0.22 + 0.30 = 0.52 dB of ODN, so the ONT sees
  // 4 - 0.52 = +3.48 dBm at the launch floor against a -9 dBm overload point.
  const r = budget.opticalBudget({
    olt: { model: XGS }, ont: { model: ONT }, wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }], splitters: [], splices: 0, connectors: 1
  }, registry);
  close(r.odnLossDb, 0.52, 0.001, 'ODN loss of a bare patch');
  close(r.rxPowerDbm, 3.48, 0.001, 'receive power at the launch floor');
  assert.strictEqual(r.verdict, 'fail', 'too much power is a refusal');
  assert.ok(r.reasons.some(function (why) { return /overload/i.test(why) && why.indexOf(ONT) !== -1; }),
    'the refusal names the ONT: ' + r.reasons.join(' / '));
  // From the +7 dBm ceiling: 7 - 0.52 = 6.48 dBm, 15.48 dB over -9 dBm, sold in 1 dB steps.
  assert.ok(r.attenuator, 'the budget sizes an attenuator');
  close(r.attenuator.overDb, 15.48, 0.001, 'overdrive at the top of the launch window');
  assert.strictEqual(r.attenuator.padDb, 16, 'the pad is the 1 dB step above 15.48');
  assert.strictEqual(r.attenuator.atTxDbm, 7, 'sized from the ceiling, not the floor');
});

test('the shelf designs a small XGS-PON estate on its own vendor pair', function () {
  const points = [];
  for (let i = 0; i < 12; i++) points.push({ name: 'H' + i, lat: 51.5 + i * 0.0009, lon: -0.1 });
  const run = engine.design.synthesise(points, {
    headEnd: { lat: 51.499, lon: -0.1006, name: 'PoP' },
    technology: 'pon',
    pon: { olt: XGS, ont: ONT, ratios: [32], maxDropM: 400 }
  }, registry).candidates[0];
  assert.strictEqual(run.feasible, true, run.reasons.join(' / '));
  assert.deepStrictEqual(run.reasons, []);
  assert.strictEqual(run.metrics.splitters, 2, 'twelve houses at 1:32 cluster into two sites');
  assert.ok(run.metrics.cableM > 0, 'the BOM buys cable');
});

done();
