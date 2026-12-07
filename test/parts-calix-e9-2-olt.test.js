'use strict';
// The catalogue stocked three Calix CPE rows (calix-803g, calix-812g, calix-813g, all class B+ /
// -27 dBm) and no Calix OLT, so a Calix-only plant had to name a Huawei, Nokia, ZTE or Ubiquiti
// chassis at the head end. This suite holds the E9-2 row to the three things a chassis row can get
// wrong: claiming decibels its class does not publish, claiming more ports than one shelf has, and
// claiming a split ratio the class cannot pay for without saying so.
//
// The figures are Calix's: the GP1611 16-port GPON line card (order code 100-05076) in a 2-slot E9-2
// shelf, class B+ optics on the SFP OIM ("Class B+ ODN with minimum 28dB link budget", E9-2 data
// sheet), 1:128 per port and 2048 ONTs per card (GP1611 data sheet).
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const network = engine.network;

const MODEL = 'calix-e9-2-gp1611-bplus-32';

test('the E9-2 is a class B+ root, and its decibels are the class, not a card measurement', function () {
  const row = registry.get('olt', MODEL);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.vendor, 'Calix');
  assert.strictEqual(row.pon, 'gpon');
  assert.strictEqual(row.class, 'B+');
  // ITU-T G.984.2 Amendment 1 Appendix III / Table A.1 - the figures gpon-b-plus-8/16/32 carry.
  assert.strictEqual(row.txPowerDbmMin, 1.5);
  assert.strictEqual(row.txPowerDbmMax, 5);
  assert.strictEqual(row.rxSensitivityDbm, -28);
  assert.strictEqual(row.rxOverloadDbm, -8);
  assert.strictEqual(row.budgetDb, 28);
  const check = engine.parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a vendor variant');
  assert.ok(/^https:\/\//.test(row.sourceUrl), 'the row names the card datasheet its figures came from');
  assert.ok(/Calix/.test(row.notes), 'the note names the document');
  assert.ok(/[Rr]eplace/.test(row.notes), 'and tells the buyer to replace it with the purchased shelf');
});

test('the C+ option the same card sheet quotes is recorded, not banked', function () {
  const notes = registry.get('olt', MODEL).notes;
  // Calix prints "Class c+ 31 dB link budget" for the C+ OIM: 1 dB inside the G.984.2 class C+ 32 dB,
  // which is the module-versus-class question gh#230 is open on. A 31 dB row would have warned
  // ("differs from the published 32 dB"), and borrowing 32 would have invented a receiver figure.
  assert.ok(/31 dB/.test(notes), 'the C+ figure Calix prints is in the note');
  assert.ok(/gh#230/.test(notes), 'and so is the issue that keeps it out of the class ladder');
});

test('32 ports is two cards in one 2-slot shelf, and 32 x 1:128 is the ceiling', function () {
  const row = registry.get('olt', MODEL);
  // 2 universal line card slots x 16 SFP GPON ports per GP1611 = 32 ports per shelf.
  assert.strictEqual(row.ports, 32);
  // Calix prints 1:128 per port (2048 ONTs per 16-port card), so the row may declare 128 - unlike the
  // B+ rows that cap at 64 to hold the 2048-ONT shelf ceiling.
  assert.strictEqual(row.maxSplitRatio, 128);
  const cap = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: MODEL, name: 'OLT' }], spans: [] }, registry);
  assert.strictEqual(cap.ports, 32);
  assert.strictEqual(cap.maxSplitRatio, 128);
  // 32 x 128 = 4096: two cards' worth of ONTs, arithmetic and not a datasheet claim.
  assert.strictEqual(cap.theoreticalMaxOnts, 4096);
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

test('the row buys a vendor port table, not a decibel: every B+ root reads the same plant identically', function () {
  const calix = budget.opticalBudget(plant(MODEL, 'calix-813g', 12000), registry);
  close(calix.odnLossDb, 20.74, 0.001, 'ODN 12 km, 1:32, 4 splices, 2 matings');
  // receive 1.5 - 20.74 = -19.24; headroom -19.24 - (-27) = 7.76; class 28 - 20.74 = 7.26.
  close(calix.rxPowerDbm, -19.24, 0.001, 'rx at the CPE');
  close(calix.headroomDb, 7.76, 0.001, 'headroom against the Calix -27 dBm CPE');
  close(calix.classHeadroomDb, 7.26, 0.001, 'class headroom against 28 dB');
  assert.strictEqual(calix.verdict, 'ok');
  for (const other of ['gpon-b-plus-32', 'gpon-b-plus-8']) {
    const r = budget.opticalBudget(plant(other, 'calix-813g', 12000), registry);
    close(r.headroomDb, calix.headroomDb, 0.001, other + ' shares the class receiver');
    close(r.classHeadroomDb, calix.classHeadroomDb, 0.001, other + ' shares the class budget');
    assert.strictEqual(r.verdict, calix.verdict, other + ' shares the verdict');
  }
});

test('1:128 is enforced at 128 and refused at 256', function () {
  // Two 1:16 cassettes in cascade = 1:256, beyond this row's printed 1:128.
  const deep = budget.opticalBudget(plant(MODEL, 'calix-813g', 2000, ['plc-1x16-sca', 'plc-1x16-sca']), registry);
  assert.strictEqual(deep.verdict, 'fail');
  assert.ok((deep.reasons || []).some(function (r) { return /beyond the OLT limit of 1:128/.test(r); }),
    'the cascade is refused at the row limit: ' + (deep.reasons || []).join(' | '));
});

test('at 1:128 the class is what bites: a legal cascade with 2.76 dB of class left', function () {
  // One 1:128 cassette: 21.07 split + 2.73 excess = 23.80 dB, plus 2 km of fibre (0.44), 4 splices
  // (0.40) and 2 matings (0.60) = 25.24 dB -> class headroom 28 - 25.24 = 2.76 dB.
  const flat = budget.opticalBudget(plant(MODEL, 'calix-813g', 2000, ['plc-1x128-sca']), registry);
  close(flat.odnLossDb, 25.24, 0.001, 'ODN 2 km at 1:128');
  close(flat.classHeadroomDb, 2.76, 0.001, 'class headroom: 28 - 25.24');
  assert.strictEqual(flat.verdict, 'marginal');
  assert.ok(!(flat.reasons || []).some(function (r) { return /cascade/.test(r); }), 'no cascade refusal at 1:128');
});

test('the estate that needs Calix C+ optics is the estate this B+ row refuses', function () {
  // 20 km, 1:64: ODN = 4.40 + 20.50 + 0.40 + 0.60 = 25.90 dB. A Calix -27 dBm CPE reads 2.60 dB of
  // headroom on the B+ launch floor of 1.5 dBm -> 'fail'; the same plant on a C+ root launches at
  // 3.0 dBm and reads 4.10 dB -> 'marginal'. Same fibre, same CPE, 1.5 dB of launch.
  const bplus = budget.opticalBudget(plant(MODEL, 'calix-813g', 20000, ['plc-1x64-sca']), registry);
  close(bplus.odnLossDb, 25.9, 0.001, 'ODN 20 km, 1:64');
  close(bplus.headroomDb, 2.6, 0.001, 'headroom: 1.5 - 25.90 + 27');
  assert.strictEqual(bplus.verdict, 'fail');
  const cplus = budget.opticalBudget(plant('gpon-c-plus-32', 'calix-813g', 20000, ['plc-1x64-sca']), registry);
  close(cplus.headroomDb, 4.1, 0.001, 'headroom: 3.0 - 25.90 + 27');
  close(cplus.classHeadroomDb, 6.1, 0.001, 'class headroom on the 32 dB ladder');
  assert.strictEqual(cplus.verdict, 'marginal');
});

done();
