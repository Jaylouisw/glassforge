'use strict';
// gh#583 added the Iskratel Innbox G21 and G84 so an Iskratel plant ends in its own CPE - and the
// plant still had no Iskratel root, so it had to sit on a Huawei, Nokia, ZTE, Calix or Ubiquiti shelf.
// The SI3000 Lumia G8 sheet (Obr. 70-158c, EN V021) prints no dBm for a PON port at all: the port is
// an SFP cage and the class is a module you order, SBB2122BA (B+) or SBB2122CA (C+). So the two rows
// are one chassis in two classes, and this suite holds each to what a class-only row can get wrong:
// the decibels must be the class figures, the port count and the split must be the sheet figures,
// and the 4 dB the C+ module buys must be exactly 4 dB of class and nothing else.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const network = engine.network;

const B_PLUS = 'iskratel-lumia-g8-bplus';
const C_PLUS = 'iskratel-lumia-g8-cplus';
const ONT = 'iskratel-innbox-g21';

// 10 km of g652d-loose-12 at 0.22 dB/km = 2.20 dB, one plc-1x16-sca spliced 12.04 + 1.76 = 13.80,
// 4 fusion splices = 0.40, 2 SC/APC matings = 0.60: ODN = 2.20 + 13.80 + 0.40 + 0.60 = 17.00 dB.
// 25 km and a 1:32 gives 5.50 + 17.10 + 1.00 = 23.60 dB. 30 km and a 1:64 gives 6.60 + 20.50 + 1.00
// = 28.10 dB, which is 0.10 dB past the 28 dB class.
function plant(olt, lengthM, splitter) {
  return {
    olt: { model: olt },
    ont: { model: ONT },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: [{ model: splitter }],
    splices: 4,
    connectors: 2
  };
}

test('both rows load as the class their SFP is sold as, and validate clean', function () {
  const expected = [
    { model: B_PLUS, cls: 'B+', launch: [1.5, 5], sens: -28, overload: -8, budget: 28, ratio: 64 },
    { model: C_PLUS, cls: 'C+', launch: [3, 7], sens: -32, overload: -12, budget: 32, ratio: 128 }
  ];
  for (const e of expected) {
    const row = registry.get('olt', e.model);
    assert.ok(row, e.model + ' loads');
    assert.strictEqual(row.vendor, 'Iskratel', e.model + ' names the vendor the chassis is from');
    assert.strictEqual(row.pon, 'gpon', e.model + ' is a GPON root');
    assert.strictEqual(row.class, e.cls, e.model + ' class');
    // G.984.2 Table III.1 (B+) and Amendment 2 Table V.1 (C+) - the figures gpon-b-plus-8 and
    // gpon-c-plus-8 carry, and not a vendor measurement Iskratel publishes anywhere.
    assert.strictEqual(row.txPowerDbmMin, e.launch[0], e.model + ' launch floor is the class figure');
    assert.strictEqual(row.txPowerDbmMax, e.launch[1], e.model + ' launch ceiling is the class figure');
    assert.strictEqual(row.rxSensitivityDbm, e.sens, e.model + ' sensitivity is the class figure');
    assert.strictEqual(row.rxOverloadDbm, e.overload, e.model + ' overload is the class figure');
    assert.strictEqual(row.budgetDb, e.budget, e.model + ' budget is the published class budget');
    assert.strictEqual(row.ports, 8, e.model + ' is the 8-port Lumia G8, not the 16-port G16');
    assert.strictEqual(row.maxSplitRatio, e.ratio, e.model + ' declares the ratio its class supports');
    const check = engine.parts.validateSpec(row);
    assert.ok(check.ok, e.model + ' validates: ' + check.errors.join('; '));
    assert.deepStrictEqual(check.warnings, [], e.model + ' raises no warning');
    assert.ok(/^https:\/\//.test(row.sourceUrl), e.model + ' names the document the figures came from');
    assert.ok(/70-158c/.test(row.notes), e.model + ' names the datasheet by its document code');
    assert.ok(/[Rr]eplace/.test(row.notes), e.model + ' tells the buyer to replace it with the shelf bought');
  }
});

test('the classes are the two orderable modules, and each note names its own code', function () {
  // Iskratel ordering block: SBB2122BA "GPON OLT SFP B+", SBB2122CA "GPON OLT SFP C+, short reset".
  assert.ok(/SBB2122BA/.test(registry.get('olt', B_PLUS).notes), 'the B+ row names the B+ SFP');
  assert.ok(/SBB2122CA/.test(registry.get('olt', C_PLUS).notes), 'the C+ row names the C+ SFP');
  // The B+ row declares 1:64 while its note records the 1:128 claim on the sheet, so a reader is
  // told which number is the sheet and which is the decision; gpon-b-plus-8 and nokia-fx4-fglt-bplus
  // take the same call at 64.
  assert.ok(/1:128/.test(registry.get('olt', B_PLUS).notes), 'the B+ note records the 1:128 claim');
  assert.ok(/23\.80/.test(registry.get('olt', B_PLUS).notes), 'and the splitter loss that puts it out of reach');
});

test('the same plant reads the class: 4 dB of budget, 1.5 dB of launch', function () {
  const bplus = budget.opticalBudget(plant(B_PLUS, 10000, 'plc-1x16-sca'), registry);
  const cplus = budget.opticalBudget(plant(C_PLUS, 10000, 'plc-1x16-sca'), registry);
  close(bplus.odnLossDb, 17.0, 0.001, 'ODN 10 km, 1:16, 4 splices, 2 matings');
  close(bplus.rxPowerDbm, -15.5, 0.001, 'rx at the B+ launch floor: 1.5 - 17.00');
  close(bplus.headroomDb, 12.5, 0.001, 'headroom: -15.50 - (-28)');
  close(bplus.classHeadroomDb, 11.0, 0.001, 'class headroom: 28 - 17.00');
  assert.strictEqual(bplus.verdict, 'ok');
  close(cplus.rxPowerDbm, -14.0, 0.001, 'rx at the C+ launch floor: 3 - 17.00');
  close(cplus.headroomDb, 14.0, 0.001, 'headroom: -14.00 - (-32)');
  close(cplus.classHeadroomDb, 15.0, 0.001, 'class headroom: 32 - 17.00');
  assert.strictEqual(cplus.verdict, 'ok');
  // The 4 dB is the class budget and only the class budget; the other 1.5 dB of receiver headroom is
  // the launch floor and the 4 dB of sensitivity the module buys.
  close(cplus.classHeadroomDb - bplus.classHeadroomDb, 4.0, 0.001, '32 dB class against 28 dB');
  close(cplus.headroomDb - bplus.headroomDb, 1.5, 0.001, 'launch floor 3 dBm against 1.5 dBm');
});

test('at 28.10 dB the B+ plant is past its class and the C+ plant only past its margin', function () {
  // 30 km, 1:64: 6.60 + 20.50 + 1.00 = 28.10 dB. The B+ root is 0.10 dB outside its 28 dB class -
  // that verdict fires by name - while the C+ root still has 3.90 dB of class and is refused by the
  // 3 dB design margin against the Innbox receiver at -28 dBm. Two verdicts, two different faults.
  const bplus = budget.opticalBudget(plant(B_PLUS, 30000, 'plc-1x64-sca'), registry);
  const cplus = budget.opticalBudget(plant(C_PLUS, 30000, 'plc-1x64-sca'), registry);
  close(bplus.odnLossDb, 28.1, 0.001, 'ODN 30 km, 1:64');
  close(bplus.classHeadroomDb, -0.1, 0.001, 'class headroom: 28 - 28.10');
  assert.strictEqual(bplus.verdict, 'fail');
  assert.ok(bplus.reasons.join(' | ').indexOf('exceeds the gpon B+ budget of 28 dB') !== -1,
    'the B+ refusal names the class: ' + bplus.reasons.join(' | '));
  close(cplus.classHeadroomDb, 3.9, 0.001, 'class headroom: 32 - 28.10');
  assert.strictEqual(cplus.verdict, 'fail', 'a plant 2.90 dB over the receiver margin still fails');
  const reasons = cplus.reasons.join(' | ');
  assert.ok(reasons.indexOf('below the 3 dB design margin') !== -1, 'the C+ refusal is the margin: ' + reasons);
  assert.ok(reasons.indexOf('exceeds the gpon C+') === -1, 'and it is not the class, which has 3.90 dB left');
});

test('capacity() reads the declared ratio: 8 x 64 at B+, 8 x 128 at C+', function () {
  const b = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: B_PLUS }], spans: [] }, registry);
  const c = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: C_PLUS }], spans: [] }, registry);
  assert.strictEqual(b.ports, 8);
  assert.strictEqual(b.maxSplitRatio, 64);
  assert.strictEqual(b.theoreticalMaxOnts, 512, '8 x 64');
  assert.strictEqual(c.maxSplitRatio, 128);
  assert.strictEqual(c.theoreticalMaxOnts, 1024, '8 x 128, the 128 ONT per port on the sheet');
  assert.deepStrictEqual(b.problems, []);
  assert.deepStrictEqual(c.problems, []);
});

// The two rows are one chassis, so they are one sheet. On 2026-12-10 the mirror this pair cited
// (qamtech.co.il) answered a plain 404 and iskratel.com did not resolve at all, so sourceUrl is the
// Internet Archive capture of Obr. 70-158c EN V021. A lane that "repairs" one row back to a
// live-looking vendor link has split one product across two documents - the thing this refuses.
test('the two classes of one chassis cite one and the same sheet', function () {
  const b = registry.get('olt', B_PLUS);
  const c = registry.get('olt', C_PLUS);
  assert.strictEqual(b.sourceUrl, c.sourceUrl, 'B+ and C+ are the same box: ' + b.sourceUrl + ' against ' + c.sourceUrl);
  assert.ok(/^https:\/\/web\.archive\.org\/web\/\d{14}\//.test(b.sourceUrl),
    'the sheet is an archive capture of the vendor document: ' + b.sourceUrl);
  for (const row of [b, c]) {
    assert.ok(/Internet Archive capture/.test(row.notes),
      row.model + ' says which copy of the sheet this is');
    assert.ok(/70-158c/.test(row.notes), row.model + ' still names the document by its code');
  }
});

done();
