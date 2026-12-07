'use strict';
// The catalogue stocked an Adtran customer end (adtran-sdx-630, an XGS-PON SFP+ ONT) and no Adtran
// shelf, and every XGS-PON root it stocked was generic - a class port table with no box behind it.
// This suite holds the SDX 6320 row to the three things a chassis row can get wrong: claiming optics
// its class does not publish, claiming a split ratio nobody printed, and letting the vendor name move
// a decibel that belongs to the recommendation.
//
// The figures are the SDX 6000 Series data sheet (updated 18 July 2025): SDX 6320, 16 PON ports,
// 1.5RU, order code 11971330F1, "over 2,000" subscribers, "Class N1, N2, D1, and D2 SFP+ support".
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const budget = engine.budget;
const network = engine.network;

const MODEL = 'adtran-sdx-6320-xgs-n2-16';
const GENERIC = 'xgs-pon-n2-16';

test('the row carries class N2, field for field, and no decibel of its own', function () {
  const row = registry.get('olt', MODEL);
  const generic = registry.get('olt', GENERIC);
  assert.strictEqual(row.vendor, 'Adtran');
  assert.strictEqual(row.pon, 'xgs-pon');
  assert.strictEqual(row.class, 'N2');
  // ITU-T G.9807.1 Table B.9.3 (downstream), Table B.9.4 (OLT receiver), Table B.9.2 (16-31 dB ODN).
  assert.strictEqual(row.txPowerDbmMin, 4);
  assert.strictEqual(row.txPowerDbmMax, 7);
  assert.strictEqual(row.rxSensitivityDbm, -28);
  assert.strictEqual(row.rxOverloadDbm, -7);
  assert.strictEqual(row.budgetDb, 31);
  // A vendor row buys a port table, not a budget: the class figures must be the generic row's.
  ['txPowerDbmMin', 'txPowerDbmMax', 'rxSensitivityDbm', 'rxOverloadDbm', 'budgetDb'].forEach(function (key) {
    assert.strictEqual(row[key], generic[key], key + ' is the class figure, not a vendor figure');
  });
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a variant');
  assert.strictEqual(row.sourceUrl, 'https://www.adtran.com/-/media/adtran/resources/data-sheets/pdfs/sdx-6000-series.pdf');
  assert.ok(/Adtran/.test(row.notes), 'the note names the document');
  assert.ok(/replace[\s\S]{0,160}?\bpurchased\b/i.test(row.notes), 'and tells the buyer to replace it');
});

test('16 ports is one SDX 6320, and 1:128 is the arithmetic its subscriber count implies', function () {
  const row = registry.get('olt', MODEL);
  assert.strictEqual(row.ports, 16);
  // Adtran prints "16 PON ports" and "over 2,000" subscribers for this model; 16 x 128 = 2048 is the
  // only power-of-two split ratio that reaches the printed number - the split is not quoted by Adtran.
  assert.strictEqual(row.maxSplitRatio, 128);
  assert.strictEqual(row.ports * row.maxSplitRatio, 2048);
  assert.ok(/over 2,000/.test(row.notes), 'the subscriber count the arithmetic rests on is in the note');
  const cap = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: MODEL, name: 'OLT' }], spans: [] }, registry);
  assert.strictEqual(cap.ports, 16);
  assert.strictEqual(cap.maxSplitRatio, 128);
  assert.strictEqual(cap.theoreticalMaxOnts, 2048);
  assert.deepStrictEqual(cap.problems, []);
});

// 5 km x 0.22 dB/km (G.652.D at 1490) = 1.10; 1:32 = 15.05 split + 2.05 excess = 17.10;
// 2 SC/APC matings = 0.60, so ODN = 1.10 + 17.10 + 0.60 = 18.80 dB.
// Receive 4.00 - 18.80 = -14.80 dBm, headroom 13.20 dB, class headroom 31 - 18.80 = 12.20 dB.
function plant(olt, lengthM, splitters) {
  return {
    olt: { model: olt },
    ont: { model: 'adtran-sdx-630' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: (splitters || [{ model: 'plc-1x32-sca' }]).map(function (m) { return { model: m.model || m }; }),
    splices: 0,
    connectors: 2
  };
}

test('an Adtran XGS plant now reads the same on a vendor root as on the generic one', function () {
  const vendor = budget.opticalBudget(plant(MODEL, 5000), registry);
  const generic = budget.opticalBudget(plant(GENERIC, 5000), registry);
  close(vendor.odnLossDb, 18.8, 0.001, 'ODN 5 km, 1:32, 2 matings');
  close(vendor.rxPowerDbm, -14.8, 0.001, 'receive power');
  close(vendor.headroomDb, 13.2, 0.001, 'headroom against the ONT -28 dBm');
  close(vendor.classHeadroomDb, 12.2, 0.001, 'class headroom inside 31 dB');
  assert.strictEqual(vendor.verdict, 'ok');
  assert.strictEqual(vendor.odnLossDb, generic.odnLossDb, 'the vendor name moves no loss');
  assert.strictEqual(vendor.verdict, generic.verdict);
});

test('a short span is still an overload, and the row records it as a pad', function () {
  // 100 m x 0.35 dB/km (1310) = 0.035; 1:2 = 3.01 split + 0.59 excess = 3.60; 2 matings = 0.60
  // -> ODN 4.235 dB. At the +8 dBm ONT ceiling the receiver reads 8 - 4.235 = +3.765 dBm, which is
  // 10.765 dB over this OLT's -7 dBm overload: the engine answers with an 11 dB pad.
  const up = budget.opticalBudget({
    olt: { model: MODEL },
    ont: { model: 'adtran-sdx-630' },
    direction: 'up',
    wavelength: '1310',
    spans: [{ cable: 'g652d-loose-12', lengthM: 100 }],
    splitters: [{ model: 'plc-1x2-sca' }],
    splices: 0,
    connectors: 2
  }, registry);
  close(up.odnLossDb, 4.235, 0.001, 'ODN 100 m, 1:2, 2 matings');
  assert.strictEqual(up.overloadDbm, -7, 'the N2 OLT overload point');
  assert.strictEqual(up.verdict, 'fail');
  assert.ok(up.attenuator, 'the engine names a pad: ' + up.reasons);
  close(up.attenuator.overDb, 10.76, 0.001, '10.76 = (8 - 4.235) + 7, rounded to 2 dp');
  assert.strictEqual(up.attenuator.padDb, 11);
});

test('the combo port and the classes this row does not carry are recorded, not banked', function () {
  const notes = registry.get('olt', MODEL).notes;
  // The same port runs GPON; a plant has one root and the root's pon picks the budget, so the GPON
  // classes are a different row - named in the note so the omission is deliberate.
  assert.ok(/combo PON/i.test(notes), 'the note says the port is a combo port');
  assert.ok(notes.indexOf('Class B+, C+, C++, and D SFP Support') >= 0, 'and quotes the GPON classes verbatim');
  assert.ok(/Class N1, N2, D1, and D2 SFP\+ support/.test(notes), 'and the XGS classes it was chosen from');
  assert.ok(/gh#230/.test(notes), 'D1/D2 wait on the module-versus-class decision');
  assert.ok(/40 km extended range/.test(notes), 'the reach claim is recorded as a claim, not a budget');
  assert.ok(/attenuator/.test(notes), 'and the short-span trap is stated where the row is read');
});

done();
