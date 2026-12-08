'use strict';
// Huawei's MA5801-FL04-H1 is the box OLT the catalogue was missing at the 4-port rung: every GPON C+
// root here was an 8-port card or larger, and every XGS-PON root was 1 port (a routed-PON SFP) or 8 and
// up. The 4-port rung itself is not new - uf-olt-4 has it at class B+ - so this suite holds the two rows
// to the two things a box row can get wrong: the PORT COUNT (a shelf's own figure, which the design's
// capacity check refuses past) and the OVERLOAD (Huawei's C+ module prints -8 dBm where class C+ prints
// -12, which is the better number and changes a short-span verdict).
//
// Figures: SmartAX MA5801-FL04-H1 Product Datasheet, Issue 01, 2024-04-29 - "4 x FlexPON (GPON,
// XG(S)-PON, XG(S)-PON&GPON Combo)" ports, "maximum number of connected ONTs 512", and one module per
// technology: SFP-GPON-SMF-UPC-Class C+ (34060694) 3..7 dBm / -32 / -8, 60 km; SFP+-XGS-PON-SMF-UPC-N2
// (34061968) 4..7 dBm / -28 / -7, 20 km.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const network = engine.network;

const GPON = 'huawei-ma5801-fl04-h1-cplus';
const XGS = 'huawei-ma5801-fl04-h1-xgs-n2';
const ONT = 'gpon-ont-c-plus-1ge';

function plant(olt, ont, lengthM, splitters, extra) {
  return Object.assign({
    olt: { model: olt },
    ont: { model: ont },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: (splitters || ['plc-1x32-sca']).map(function (m) { return { model: m }; }),
    splices: 4,
    connectors: 2
  }, extra || {});
}

test('the C+ row is a 4-port GPON root whose optics are the class, bar the overload the module prints', function () {
  const row = registry.get('olt', GPON);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.vendor, 'Huawei');
  assert.strictEqual(row.pon, 'gpon');
  assert.strictEqual(row.class, 'C+');
  // G.984.2 Amd 2 Table V.1 class C+: +3..+7 dBm launch, -32 dBm sensitivity, 32 dB ODN.
  assert.strictEqual(row.txPowerDbmMin, 3);
  assert.strictEqual(row.txPowerDbmMax, 7);
  assert.strictEqual(row.rxSensitivityDbm, -32);
  // Huawei's own module prints -8 dBm overload where the class prints -12: the row carries the module.
  assert.strictEqual(row.rxOverloadDbm, -8);
  assert.strictEqual(row.budgetDb, 32);
  // The sheet's four FlexPON service ports, and 512 ONTs / 4 ports = 128 per port.
  assert.strictEqual(row.ports, 4);
  assert.strictEqual(row.maxSplitRatio, 128);
  const check = engine.parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a vendor variant');
  assert.ok(/^https:\/\//.test(row.sourceUrl), 'the row names the document its figures came from');
  assert.ok(/Issue 01, 2024-04-29/.test(row.notes), 'the note dates the datasheet it quotes');
  assert.ok(/34060694/.test(row.notes), 'and names the module part number it took the optics from');
  assert.ok(/Replace/.test(row.notes), 'the row says to replace it with the shelf actually bought');
});

test('the XGS-PON row is the same box with the class N2 module in it', function () {
  const row = registry.get('olt', XGS);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.vendor, 'Huawei');
  assert.strictEqual(row.pon, 'xgs-pon');
  assert.strictEqual(row.class, 'N2');
  // G.9807.1 class N2: +4..+7 dBm launch, -28 dBm sensitivity, -7 dBm overload, 31 dB ODN.
  assert.strictEqual(row.txPowerDbmMin, 4);
  assert.strictEqual(row.txPowerDbmMax, 7);
  assert.strictEqual(row.rxSensitivityDbm, -28);
  assert.strictEqual(row.rxOverloadDbm, -7);
  assert.strictEqual(row.budgetDb, 31);
  assert.strictEqual(row.ports, 4);
  assert.strictEqual(row.maxSplitRatio, 128);
  const check = engine.parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, []);
  assert.ok(/34061968/.test(row.notes), 'the note names the XGS-PON module part number');
  assert.ok(/Replace/.test(row.notes), 'and the replacement caveat');
});

test('4 x 128 = 512 is the sheet ceiling, and the port count is what the design refuses past', function () {
  for (const model of [GPON, XGS]) {
    const cap = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: model, name: 'OLT' }], spans: [] }, registry);
    assert.strictEqual(cap.ports, 4, model + ' is a 4-port shelf');
    assert.strictEqual(cap.maxSplitRatio, 128);
    // The datasheet prints "maximum number of connected ONTs 512"; 512 / 4 = 128 per port.
    assert.strictEqual(cap.theoreticalMaxOnts, 512);
    assert.deepStrictEqual(cap.problems, []);
  }
});

// 12 km of g652d-loose-12 at 0.22 dB/km = 2.64 dB, one plc-1x32-sca spliced (15.05 + 2.05 = 17.10),
// 4 fusion splices = 0.40, 2 SC/APC matings = 0.60, so ODN = 2.64 + 17.10 + 0.40 + 0.60 = 20.74 dB.
test('the C+ row reads a plant exactly as gpon-c-plus-8 does: 3 dBm launch, -30 dBm CPE, 32 dB class', function () {
  const box = budget.opticalBudget(plant(GPON, ONT, 12000), registry);
  close(box.odnLossDb, 20.74, 0.001, 'ODN 12 km, 1:32, 4 splices, 2 matings');
  // receive 3.0 - 20.74 = -17.74; headroom -17.74 - (-30) = 12.26; class 32 - 20.74 = 11.26.
  close(box.rxPowerDbm, -17.74, 0.001, 'rx at the CPE');
  close(box.headroomDb, 12.26, 0.001, 'headroom against the -30 dBm CPE');
  close(box.classHeadroomDb, 11.26, 0.001, 'class headroom against 32 dB');
  assert.strictEqual(box.verdict, 'ok');
  const generic = budget.opticalBudget(plant('gpon-c-plus-8', ONT, 12000), registry);
  close(generic.headroomDb, box.headroomDb, 0.001, 'the generic C+ card shares the class receiver');
  close(generic.classHeadroomDb, box.classHeadroomDb, 0.001, 'and the class budget');
  assert.strictEqual(generic.verdict, box.verdict);
});

// 200 m at 0.35 dB/km = 0.07 dB, plc-1x8-sca spliced (9.03 + 1.47 = 10.50), 4 splices = 0.40,
// 2 matings = 0.60, so ODN = 0.07 + 10.50 + 0.40 + 0.60 = 11.57 dB; the ONT's +0.5 dBm floor launch
// arrives at -11.07 dBm - inside the module's -8 dBm overload and 0.93 dB past the class's -12 dBm.
test('the -8 dBm overload is the module being better, not worse: a short span the class row pads', function () {
  const short = plant(GPON, ONT, 200, ['plc-1x8-sca'], { direction: 'up', wavelength: '1310' });
  const box = budget.opticalBudget(short, registry);
  close(box.odnLossDb, 11.57, 0.001, 'upstream ODN: 0.07 + 10.50 + 0.40 + 0.60');
  close(box.rxPowerDbm, -11.07, 0.001, '0.5 dBm launch minus 11.57 dB');
  assert.strictEqual(box.overloadDbm, -8, 'this row is judged against its own module figure');
  assert.strictEqual(box.verdict, 'ok', 'inside its -8 dBm overload point: ' + (box.reasons || []).join(' | '));

  const generic = budget.opticalBudget(Object.assign({}, short, { olt: { model: 'gpon-c-plus-8' } }), registry);
  assert.strictEqual(generic.overloadDbm, -12, 'the generic C+ card publishes the class figure');
  assert.strictEqual(generic.verdict, 'fail', '-11.07 dBm is 0.93 dB past -12 dBm');
  assert.ok((generic.reasons || []).some(function (r) { return /overload point/.test(r) && /pad/.test(r); }),
    'and the remedy is a pad, not more reach: ' + (generic.reasons || []).join(' | '));
});

// 20 km at 0.22 dB/km = 4.40 dB, plc-1x64-sca spliced (18.06 + 2.44 = 20.50), 4 splices = 0.40,
// 2 matings = 0.60, so ODN = 4.40 + 20.50 + 0.40 + 0.60 = 25.90 dB; 4.0 - 25.90 = -21.90 dBm received,
// headroom -21.90 - (-28) = 6.10 dB, class headroom 31 - 25.90 = 5.10 dB.
test('the XGS-PON row reads 20 km at 1:64 as every other N2 root does', function () {
  const box = budget.opticalBudget(plant(XGS, 'xgs-pon-ont-1xge', 20000, ['plc-1x64-sca']), registry);
  close(box.odnLossDb, 25.9, 0.001, 'ODN 20 km, 1:64');
  close(box.rxPowerDbm, -21.9, 0.001, '4.0 - 25.90');
  close(box.headroomDb, 6.1, 0.001, 'against the -28 dBm ONT');
  close(box.classHeadroomDb, 5.1, 0.001, 'against the 31 dB N2 class');
  assert.strictEqual(box.verdict, 'ok');
  const card = budget.opticalBudget(plant('xgs-pon-n2-8', 'xgs-pon-ont-1xge', 20000, ['plc-1x64-sca']), registry);
  close(card.headroomDb, box.headroomDb, 0.001, 'the optics do not change with the port count');
  close(card.classHeadroomDb, box.classHeadroomDb, 0.001, 'nor does the class budget');
});

test('the two rows are two technologies on one shelf: a GPON root cannot feed an XGS-PON CPE', function () {
  assert.throws(function () { budget.opticalBudget(plant(GPON, 'xgs-pon-ont-1xge', 2000), registry); },
    /the OLT is gpon and the ONT is xgs-pon/, 'the PON types are checked before any loss is added up');
});

done();
