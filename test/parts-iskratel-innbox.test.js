'use strict';
// The catalogue carried no Iskratel/Innbox part, so an Innbox plant had to name another vendor's CPE.
// The family is also the clearest case in the catalogue of a vendor figure that BEATS the class it is
// sold as: both sheets say "Class B+" and print -28 dBm sensitivity, where class B+'s own floor is
// -27 dBm. That is allowed for a receiver (an OLT receiver may not fall short - gh#230), but it is a
// claim about the module, not the class, and the engine keeps the two verdicts apart. This suite holds
// the rows to the sheet, and holds the sheet's 1 dB to exactly 1 dB of receiver headroom.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// 10 km of g652d-loose-12 at 0.22 dB/km = 2.20 dB, one plc-1x16-sca spliced (10.40 + 0.10 = 10.50),
// 4 fusion splices = 0.40, 2 SC/APC matings = 0.60, so the ODN is 2.20 + 10.50 + 0.40 + 0.60 = 17.00 dB.
// At the class B+ launch floor 1.5 dBm the CPE receives 1.5 - 17.00 = -15.50 dBm: 12.50 dB above a
// -28 dBm receiver and 11.50 dB above a -27 dBm one; class headroom is 28 - 17.00 = 11.00 dB either way.
function plant(ont, lengthM, splitters) {
  return {
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: ont },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: (splitters || ['plc-1x16-sca']).map(function (m) { return { model: m }; }),
    splices: 4,
    connectors: 2
  };
}

test('both Innbox rows carry the three dBm their sheets print, and validate clean', function () {
  for (const model of ['iskratel-innbox-g21', 'iskratel-innbox-g84']) {
    const row = registry.get('ont', model);
    assert.ok(row, model + ' loads');
    assert.strictEqual(row.vendor, 'Iskratel', model + ' names the vendor whose sheet the figures are from');
    assert.strictEqual(row.pon, 'gpon', model + ' is a GPON CPE');
    // Innbox G21 8.4.2016 v2.0 and G84 10.3.2020 v1.1 print the same WAN figures: 0.5..5 dBm launch,
    // -28 dBm sensitivity, -8 dBm overload, APD receiver at 1490 nm, SC/APC connector.
    assert.strictEqual(row.txPowerDbmMin, 0.5, model + ' launch floor is the sheet figure');
    assert.strictEqual(row.txPowerDbmMax, 5, model + ' launch ceiling is the sheet figure');
    assert.strictEqual(row.rxSensitivityDbm, -28, model + ' sensitivity is the sheet figure');
    assert.strictEqual(row.rxOverloadDbm, -8, model + ' overload is the sheet figure');
    const check = engine.parts.validateSpec(row);
    assert.ok(check.ok, model + ' validates: ' + check.errors.join('; '));
    assert.deepStrictEqual(check.warnings, [], model + ' raises no warning');
    assert.ok(/^https:\/\//.test(row.sourceUrl), model + ' names the document the figures came from');
    assert.ok(/[Rr]eplace/.test(row.notes), model + ' tells the buyer to replace it with the unit bought');
  }
});

test('the two rows are one optical module in two boxes: identical readings on one plant', function () {
  const g21 = budget.opticalBudget(plant('iskratel-innbox-g21', 10000), registry);
  const g84 = budget.opticalBudget(plant('iskratel-innbox-g84', 10000), registry);
  close(g21.odnLossDb, 17.0, 0.001, 'ODN 10 km, 1:16, 4 splices, 2 matings');
  close(g21.rxPowerDbm, -15.5, 0.001, 'rx: 1.5 - 17.00');
  close(g21.headroomDb, 12.5, 0.001, 'headroom: -15.50 - (-28)');
  close(g21.classHeadroomDb, 11.0, 0.001, 'class headroom: 28 - 17.00');
  assert.strictEqual(g21.verdict, 'ok');
  close(g84.headroomDb, g21.headroomDb, 0.001, 'the G84 is the same radio, so the same headroom');
  close(g84.classHeadroomDb, g21.classHeadroomDb, 0.001, 'and the same class headroom');
  assert.strictEqual(g84.verdict, g21.verdict);
});

test('-28 dBm is 1 dB of receiver, and none of the class', function () {
  // The class B+ budget is 28 dB, not 29: a vendor receiver above the floor does not move it.
  assert.strictEqual(engine.parts.classBudgetDb('gpon', 'B+'), 28);
  const vendor = budget.opticalBudget(plant('iskratel-innbox-g21', 10000), registry);
  const classOnly = budget.opticalBudget(plant('gpon-ont-b-plus-4ge', 10000), registry);
  close(vendor.headroomDb - classOnly.headroomDb, 1.0, 0.001, '-28 against the class floor -27');
  close(vendor.classHeadroomDb, classOnly.classHeadroomDb, 0.001, 'the class verdict reads the class');
  assert.ok(/G\.984\.2/.test(registry.get('ont', 'iskratel-innbox-g21').notes),
    'the note names the recommendation the class floor comes from');
});

test('the class -8 dBm overload is what a short drop fails on, and the pad is named', function () {
  // 100 m of g652d-loose-12 is 0.022 dB, one plc-1x2-sca spliced is 3.60 + 0.10 = 3.70, 4 splices
  // 0.40, 2 matings 0.60: ODN = 4.622 dB. From the +1.5 dBm floor the CPE sees -3.12 dBm, 4.88 dB
  // above the -8 dBm overload, so the verdict is fail and the pad is sized at the +5 dBm launch
  // ceiling: 5 - 4.622 + 8 = 8.38 dB, a 9 dB pad, inside the 21 dB the window allows.
  const short = budget.opticalBudget(plant('iskratel-innbox-g84', 100, ['plc-1x2-sca']), registry);
  close(short.odnLossDb, 4.622, 0.001, 'ODN 100 m, 1:2');
  close(short.rxPowerDbm, -3.12, 0.001, 'rx: 1.5 - 4.622');
  assert.strictEqual(short.verdict, 'fail', 'a hot receiver is a fail, not a pass');
  assert.ok(short.attenuator, 'and the budget asks for a pad rather than more cable');
  close(short.attenuator.padDb, 9, 0, 'the pad is 9 dB');
  assert.strictEqual(short.attenuator.fits, true, 'and fits the launch window');
});

test('the customer side is what separates the rows, and the ports say so', function () {
  assert.deepStrictEqual(registry.get('ont', 'iskratel-innbox-g21').ports, { ge: 1 });
  assert.deepStrictEqual(registry.get('ont', 'iskratel-innbox-g84').ports, { ge: 4, wifi: 1 });
  // One B+ root with the family on it: 8 ports at 1:64 is the arithmetic the root declares.
  const cap = engine.network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: 'gpon-b-plus-8' }], spans: [] }, registry);
  assert.strictEqual(cap.ports, 8);
  assert.strictEqual(cap.maxSplitRatio, 64);
  assert.strictEqual(cap.theoreticalMaxOnts, 512);
  assert.deepStrictEqual(cap.problems, []);
});

done();
