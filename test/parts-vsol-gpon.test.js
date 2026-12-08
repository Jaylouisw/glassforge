'use strict';
// The catalogue carried no V-SOL part of any kind, so the pizza-box OLTs that dominate cost-sensitive
// FTTH builds could not be named: a plant running a V1600G1-R had to be rooted on a Huawei, Nokia,
// Calix, Zyxel or Ubiquiti shelf, the vendor mix the Zyxel and DZS families were added to stop. Two
// rows, one vendor, one plant:
//
//   vsol-v1600g1-r-bplus-8  an 8-PON-port 1U pizza box whose datasheet prints no dBm for a module -
//                           only that the PON SFP slots take class B+ through C++++ - so the optics
//                           are ITU-T G.984.2 class B+ and the port/split table is V-SOL's.
//   vsol-v2802gw            a 1GE+1FE+Wi-Fi 4 XPON ONT whose sheet prints its own windows (0..+4 dBm
//                           launch, -27 dBm sensitivity, -8 dBm GPON overload) and calls itself
//                           "GPON Class B+"; its EPON half has no place in this catalogue's pon field.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const network = engine.network;

const OLT = 'vsol-v1600g1-r-bplus-8';
const ONT = 'vsol-v2802gw';

test('the V1600G1-R is an 8-port GPON root whose decibels are the class, because the sheet prints none', function () {
  const row = registry.get('olt', OLT);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.vendor, 'V-SOL');
  assert.strictEqual(row.pon, 'gpon');
  assert.strictEqual(row.class, 'B+');
  // ITU-T G.984.2 class B+ OLT window - field for field what gpon-b-plus-8/16/32 carry.
  assert.strictEqual(row.txPowerDbmMin, 1.5);
  assert.strictEqual(row.txPowerDbmMax, 5);
  assert.strictEqual(row.rxSensitivityDbm, -28);
  assert.strictEqual(row.rxOverloadDbm, -8);
  assert.strictEqual(row.budgetDb, 28);
  const check = engine.parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a vendor variant');
  assert.ok(/^https:\/\//.test(row.sourceUrl), 'the row names the document its figures came from');
  assert.ok(/V1600G1-R/.test(row.notes), 'the note names the datasheet');
  assert.ok(/[Rr]eplace/.test(row.notes), 'and tells the buyer to replace it with the purchased shelf');
  assert.ok(/G\.984\.2/.test(row.notes), 'and says which class table the decibels came from');
});

test('the split ceiling is the class at 1:64, and the note says why it is not the sheet figure of 1:128', function () {
  const row = registry.get('olt', OLT);
  // V-SOL: "GPON Port QTY 8", "Max splitting ratio 1:128", "Supported PON module level Class B+, C, C+,
  // C++, C+++, C++++". The ratio is banked at what a 28 dB class can carry, not at the box maximum:
  // 1:64 costs 20.50 dB of insertion, 1:128 costs 23.80 dB of a 28 dB ODN - see the measurement below.
  assert.strictEqual(row.ports, 8);
  assert.strictEqual(row.maxSplitRatio, 64);
  const cap = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: OLT, name: 'OLT' }], spans: [] }, registry);
  assert.strictEqual(cap.ports, 8);
  assert.strictEqual(cap.maxSplitRatio, 64);
  // 8 x 64 = 512 ONTs on a B+ module; the box 1:128 takes the ceiling to 1024 with a C++ module.
  assert.strictEqual(cap.theoreticalMaxOnts, 512);
  assert.deepStrictEqual(cap.problems, [], 'one root and no complaint');
  assert.ok(/1:128/.test(row.notes), 'the note records the sheet figure it did not bank');
  assert.ok(/C\+\+/.test(row.notes), 'and names the module that would reach it');
});

// 12 km of g652d-loose-12 at 0.22 dB/km = 2.64 dB. 1:128 spliced PLC = 21.07 + 2.73 = 23.80 dB, 1:64 =
// 18.06 + 2.44 = 20.50 dB. 4 fusion splices = 0.40 dB, 2 SC/APC matings = 0.60 dB.
//   12 km at 1:128: ODN 2.64 + 23.80 + 0.40 + 0.60 = 27.44 dB, inside the 28 dB class by 0.56 dB and
//     under the 3 dB margin by nearly 2 dB - the ratio a 28 dB class cannot serve.
//   12 km at 1:64:  ODN 2.64 + 20.50 + 1.00 = 24.14 dB, 4.36 dB of receiver headroom.
function plant(model, lengthM, splitter) {
  return {
    olt: { model: OLT },
    ont: { model: model || ONT },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: [{ model: splitter || 'plc-1x64-sca' }],
    splices: 4,
    connectors: 2
  };
}

test('1:128 on a B+ module is the ratio the class refuses, by name and by 0.56 dB of class headroom', function () {
  const deep = budget.opticalBudget(plant(ONT, 12000, 'plc-1x128-sca'), registry);
  close(deep.odnLossDb, 27.44, 0.001, 'ODN 12 km, 1:128');
  // receive 1.5 - 27.44 = -25.94; headroom -25.94 - (-27) = 1.06; class 28 - 27.44 = 0.56.
  close(deep.headroomDb, 1.06, 0.001, 'headroom against the -27 dBm CPE');
  close(deep.classHeadroomDb, 0.56, 0.001, 'class headroom against 28 dB');
  assert.strictEqual(deep.verdict, 'fail');
  assert.ok((deep.reasons || []).some(function (r) { return /beyond the OLT limit of 1:64/.test(r); }),
    'the 1:128 cascade is refused at the row limit: ' + (deep.reasons || []).join(' | '));
  // The same 12 km on 1:64 is 24.14 dB: 4.36 dB of headroom, which is inside the 2 dB band above the
  // 3 dB margin, so the engine says 'marginal' - the split, not the fibre, is what the 1:128 run lost.
  const shallower = budget.opticalBudget(plant(ONT, 12000), registry);
  close(shallower.odnLossDb, 24.14, 0.001, 'ODN 12 km, 1:64 (2.64 + 20.50 + 1.00)');
  close(shallower.headroomDb, 4.36, 0.001, 'headroom: 1.5 - 24.14 + 27');
  assert.strictEqual(shallower.verdict, 'marginal', 'inside the band and not a failure: ' + (shallower.reasons || []).join(' | '));
});

test('the row reads a plant exactly as gpon-b-plus-8 does: 8 km, 1:64, 4 splices, 2 matings', function () {
  const vsol = budget.opticalBudget(plant(ONT, 8000), registry);
  close(vsol.odnLossDb, 23.26, 0.001, 'ODN 8 km, 1:64 (1.76 + 20.50 + 1.00)');
  // receive 1.5 - 23.26 = -21.76; headroom -21.76 + 27 = 5.24; class 28 - 23.26 = 4.74.
  close(vsol.rxPowerDbm, -21.76, 0.001, 'rx at the CPE');
  close(vsol.headroomDb, 5.24, 0.001, 'headroom against the -27 dBm CPE');
  close(vsol.classHeadroomDb, 4.74, 0.001, 'class headroom against 28 dB');
  assert.strictEqual(vsol.verdict, 'ok');
  const generic = budget.opticalBudget({
    olt: { model: 'gpon-b-plus-8' }, ont: { model: ONT }, wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 8000 }],
    splitters: [{ model: 'plc-1x64-sca' }], splices: 4, connectors: 2
  }, registry);
  close(generic.headroomDb, vsol.headroomDb, 0.001, 'the generic B+ row shares the class receiver');
  close(generic.classHeadroomDb, vsol.classHeadroomDb, 0.001, 'and the class budget to the millibel');
  assert.strictEqual(generic.verdict, vsol.verdict);
});

test('the PON port is SC/UPC while this catalogue is SC/APC: the note says to patch and count the pair', function () {
  const row = registry.get('olt', OLT);
  assert.ok(/SC\/UPC/.test(row.notes), 'the connector the sheet prints is recorded');
  assert.ok(/patch/.test(row.notes), 'and the UPC-to-APC lead is spelled out, because the matings cost 0.6 dB');
});

test('the V2802GW is the GPON half of an XPON ONT, and its 0 dBm floor is the vendor figure, not the class', function () {
  const row = registry.get('ont', ONT);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.vendor, 'V-SOL');
  assert.strictEqual(row.pon, 'gpon');
  // V-SOL XPON ONT datasheet V3.0: "TX optical power: 0~+4dBm", "RX sensitivity: -27dBm",
  // "Overload optical power: -3dBm(EPON) or -8dBm(GPON)", "SC/UPC connector", "Transmission distance: 20KM".
  assert.strictEqual(row.txPowerDbmMin, 0);
  assert.strictEqual(row.txPowerDbmMax, 4);
  assert.strictEqual(row.rxSensitivityDbm, -27);
  assert.strictEqual(row.rxOverloadDbm, -8);
  assert.deepStrictEqual(row.ports, { ge: 1, fe: 1, wifi: 1 });
  const check = engine.parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, []);
  assert.ok(/EPON/.test(row.notes), 'the note says the unit is dual-mode and which half this row is');
  assert.ok(/0\.5 dB/.test(row.notes), 'and that the printed launch floor sits 0.5 dB under the class B+ floor');
  assert.ok(/[Rr]eplace/.test(row.notes), 'replace it with the unit actually bought before construction');
});

test('the vendor pair budgets together, and a mismatched PON is still refused', function () {
  const pair = budget.opticalBudget(plant(null, 8000), registry);
  assert.strictEqual(pair.verdict, 'ok');
  close(pair.headroomDb, 5.24, 0.001, 'the ONT receiver is the -27 dBm one banked above');
  // The row is a gpon ONT: an XGS-PON root cannot pair with it, vendor-matched or not.
  assert.throws(function () {
    budget.opticalBudget({
      olt: { model: 'xgs-pon-n2-8' }, ont: { model: ONT }, wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 8000 }], splitters: [], splices: 0, connectors: 0
    }, registry);
  }, /cannot share a PON/);
});

test('the upstream direction is where the 0 dBm launch floor costs its half decibel', function () {
  // Upstream at 1310 nm: 8 km at 0.35 dB/km = 2.80 dB, 1:64 = 20.50 dB, 4 splices 0.40, 2 matings 0.60
  // -> ODN 24.30 dB. This ONT launches at 0.0 dBm, so the OLT receives -24.30 dBm: 3.70 dB against its
  // -28 dBm receiver. gpon-ont-1ge launches at the class floor of +0.5 dBm and reads 4.20 dB.
  const up = budget.opticalBudget({
    olt: { model: OLT }, ont: { model: ONT }, direction: 'up', wavelength: '1310',
    spans: [{ cable: 'g652d-loose-12', lengthM: 8000 }],
    splitters: [{ model: 'plc-1x64-sca' }], splices: 4, connectors: 2
  }, registry);
  close(up.odnLossDb, 24.30, 0.001, 'ODN upstream 8 km, 1:64');
  close(up.headroomDb, 3.70, 0.001, 'headroom from a 0.0 dBm launch into -28 dBm');
  const classFloor = budget.opticalBudget({
    olt: { model: OLT }, ont: { model: 'gpon-ont-1ge' }, direction: 'up', wavelength: '1310',
    spans: [{ cable: 'g652d-loose-12', lengthM: 8000 }],
    splitters: [{ model: 'plc-1x64-sca' }], splices: 4, connectors: 2
  }, registry);
  close(classFloor.headroomDb - up.headroomDb, 0.5, 0.001, 'the class launch floor is 0.5 dB better');
});

done();
