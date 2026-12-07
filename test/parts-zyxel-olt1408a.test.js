'use strict';
// The catalogue carried no Zyxel part of any kind, so a small operator whose plant is Zyxel had to
// root it on a Huawei, Nokia, Calix or Ubiquiti shelf - the vendor mix the Calix, Fiberhome and Huawei
// families were added to stop. This suite holds the two rows to what a chassis row and a class-only
// CPE row can each get wrong:
//
//   zyxel-olt1408a-cplus-8  an 8-port 1U pizza box whose datasheet prints no dBm at all, only that each
//                           SFP slot "supports both class C+ and class B+ transceivers", so the optics
//                           are ITU-T G.984.2 Amendment 2 class C+ and the port table is Zyxel's.
//   zyxel-pmg3000-d20b      an SC/APC GPON SFP stick that states "Class B+ sensitivity" and no figure,
//                           so its window is G.984.2 Amendment 1 class B+ and its FEC claim is recorded
//                           rather than banked.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const network = engine.network;

const OLT = 'zyxel-olt1408a-cplus-8';
const ONT = 'zyxel-pmg3000-d20b';

test('the OLT1408A is a class C+ root, and its decibels are the class, not a module measurement', function () {
  const row = registry.get('olt', OLT);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.vendor, 'Zyxel');
  assert.strictEqual(row.pon, 'gpon');
  assert.strictEqual(row.class, 'C+');
  // ITU-T G.984.2 Amendment 2 Appendix V, Table V.1 - the figures gpon-c-plus-8/16/32 carry.
  assert.strictEqual(row.txPowerDbmMin, 3);
  assert.strictEqual(row.txPowerDbmMax, 7);
  assert.strictEqual(row.rxSensitivityDbm, -32);
  assert.strictEqual(row.rxOverloadDbm, -12);
  assert.strictEqual(row.budgetDb, 32);
  const check = engine.parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a vendor variant');
  assert.ok(/^https:\/\//.test(row.sourceUrl), 'the row names the document its figures came from');
  assert.ok(/OLT1404A\/OLT1408A/.test(row.notes), 'the note names the datasheet');
  assert.ok(/[Rr]eplace/.test(row.notes), 'and tells the buyer to replace it with the purchased shelf');
});

test('1024 ONTs is the sheet figure, and 8 x 1:128 is the arithmetic that reaches it', function () {
  const row = registry.get('olt', OLT);
  // Zyxel: "8x PON port(OLT1408A)" and "up to 1K FTTH subscribers"; "1:128 ONT support per PON port".
  assert.strictEqual(row.ports, 8);
  assert.strictEqual(row.maxSplitRatio, 128);
  const cap = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: OLT, name: 'OLT' }], spans: [] }, registry);
  assert.strictEqual(cap.ports, 8);
  assert.strictEqual(cap.maxSplitRatio, 128);
  // 8 x 128 = 1024 = the sheet's "1K" subscriber ceiling, arithmetic and not a marketing claim.
  assert.strictEqual(cap.theoreticalMaxOnts, 1024);
  assert.deepStrictEqual(cap.problems, []);
});

// 12 km of g652d-loose-12 at 0.22 dB/km = 2.64 dB, one plc-1x32-sca spliced (15.05 + 2.05 = 17.10),
// 4 fusion splices = 0.40, 2 SC/APC matings = 0.60, so ODN = 2.64 + 17.10 + 0.40 + 0.60 = 20.74 dB.
function plant(olt, ont, lengthM, splitters) {
  return {
    olt: { model: olt },
    ont: { model: ont },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: (splitters || ['plc-1x32-sca']).map(function (m) { return { model: m }; }),
    splices: 4,
    connectors: 2
  };
}

test('the row buys a vendor port table, not a decibel: it reads a plant exactly as gpon-c-plus-8 does', function () {
  const zyxel = budget.opticalBudget(plant(OLT, ONT, 12000), registry);
  close(zyxel.odnLossDb, 20.74, 0.001, 'ODN 12 km, 1:32, 4 splices, 2 matings');
  // receive 3.0 - 20.74 = -17.74; headroom -17.74 - (-27) = 9.26; class 32 - 20.74 = 11.26.
  close(zyxel.rxPowerDbm, -17.74, 0.001, 'rx at the CPE');
  close(zyxel.headroomDb, 9.26, 0.001, 'headroom against the -27 dBm CPE');
  close(zyxel.classHeadroomDb, 11.26, 0.001, 'class headroom against 32 dB');
  assert.strictEqual(zyxel.verdict, 'ok');
  const generic = budget.opticalBudget(plant('gpon-c-plus-8', ONT, 12000), registry);
  close(generic.headroomDb, zyxel.headroomDb, 0.001, 'the generic C+ row shares the class receiver');
  close(generic.classHeadroomDb, zyxel.classHeadroomDb, 0.001, 'and the class budget');
  assert.strictEqual(generic.verdict, zyxel.verdict);
});

test('a B+ module in the same cage is what this row is not: 1.5 dB of launch and 4 dB of class', function () {
  // The datasheet's own sentence: each SFP slot takes a C+ or a B+ transceiver. The B+ option is
  // ITU-T G.984.2 class B+ - launch floor 1.5 dBm, 28 dB ODN - so the same plant reads 1.5 dB less
  // headroom at the CPE and 4 dB less class budget. The row is a C+ plant only while C+ SFPs are fitted.
  const cplus = budget.opticalBudget(plant(OLT, ONT, 12000), registry);
  const bplus = budget.opticalBudget(plant('gpon-b-plus-8', ONT, 12000), registry);
  close(cplus.headroomDb - bplus.headroomDb, 1.5, 0.001, '3.0 - 1.5 dBm of launch floor');
  close(cplus.classHeadroomDb - bplus.classHeadroomDb, 4, 0.001, '32 - 28 dB of class budget');
  assert.ok(/B\+ root/.test(registry.get('olt', OLT).notes), 'the note says to name a B+ root if B+ SFPs are fitted');
});

test('1:128 is the limit: 1:256 is refused by name, on this row and not on the CPE', function () {
  // Two 1:16 cassettes in cascade = 1:256, beyond the row's printed 1:128.
  const deep = budget.opticalBudget(plant(OLT, ONT, 2000, ['plc-1x16-sca', 'plc-1x16-sca']), registry);
  assert.strictEqual(deep.verdict, 'fail');
  assert.ok((deep.reasons || []).some(function (r) { return /beyond the OLT limit of 1:128/.test(r); }),
    'the cascade is refused at the row limit: ' + (deep.reasons || []).join(' | '));
});

test('the CPE is class B+, and its figures come from the class because the sheet prints none', function () {
  const row = registry.get('ont', ONT);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.vendor, 'Zyxel');
  assert.strictEqual(row.pon, 'gpon');
  // ITU-T G.984.2 Amendment 1 Appendix III class B+ ONU window - the figures gpon-ont-b-plus-4ge carries.
  assert.strictEqual(row.txPowerDbmMin, 0.5);
  assert.strictEqual(row.txPowerDbmMax, 5);
  assert.strictEqual(row.rxSensitivityDbm, -27);
  assert.strictEqual(row.rxOverloadDbm, -8);
  // An SFP stick: one MSA SFP socket at 1000Base-X towards the host, so one GE and no copper.
  assert.deepStrictEqual(row.ports, { ge: 1 });
  const check = engine.parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, []);
  assert.ok(/Class B\+/.test(row.notes), 'the note says the sheet names a class');
  assert.ok(/dBm/.test(row.notes), 'and that no dBm column exists, so nothing here is dressed as a measurement');
  assert.ok(/SC\/APC/.test(row.notes), 'the SC/APC drop port is the unit headline spec');
});

test('the 2 dB FEC claim is recorded and not banked: the plant it would rescue still reads fail', function () {
  // 29.5 km, 1:64: ODN = 6.49 + 20.50 + 0.40 + 0.60 = 27.99 dB. Headroom 3.0 - 27.99 + 27 = 2.01 dB,
  // which is under the 3 dB design margin -> 'fail' on margin only; the class verdict is inside 32 dB
  // at 4.01 dB. Zyxel's "FEC enabled by OLT shall increase 2 dBm" would take headroom to 4.01 dB and
  // the verdict to 'ok' - and the engine credits none of it, because no part field carries FEC.
  const long = budget.opticalBudget(plant(OLT, ONT, 29500, ['plc-1x64-sca']), registry);
  close(long.odnLossDb, 27.99, 0.001, 'ODN 29.5 km, 1:64');
  close(long.headroomDb, 2.01, 0.001, 'headroom: 3.0 - 27.99 + 27');
  close(long.classHeadroomDb, 4.01, 0.001, 'class headroom: 32 - 27.99');
  assert.strictEqual(long.verdict, 'fail');
  assert.strictEqual((long.reasons || []).length, 1, 'only the margin fails: ' + (long.reasons || []).join(' | '));
  assert.ok(/FEC/.test(registry.get('ont', ONT).notes), 'the FEC claim is in the note');
});

test('a GPON SFP stick is CPE, not a link optic: it is an ont row and link mode cannot reach it', function () {
  assert.ok(registry.has('ont', ONT), 'the unit is an ONT');
  assert.ok(!registry.has('transceiver', ONT), 'and not a transceiver, so link mode cannot budget a PON end as a site optic');
  assert.ok(/OMCI/.test(registry.get('ont', ONT).notes), 'the note says why: a PON MAC and OMCI behind it');
});

done();
