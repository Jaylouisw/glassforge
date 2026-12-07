'use strict';
// The catalogue's first Fiberhome row, and the only place its receiver figure can be checked: the
// vendor's material prints two receivers for the same -04 series. The series datasheet table for the
// -F and -A variants says "Supports Class B+, with receiving sensitivity less than -29 dBm"; the -FG
// specification table prints "Receiving sensitivity -27 dBm to -29 dBm", a floor and a typical. The
// row banks the floor, -27, the way huawei-eg8145v5 and zte-f6201b do, because a design that names a
// -29 receiver hands the plan 2 dB the purchase order may not deliver. These assertions pin the row
// to the floor, and pin what that choice does to a budget: identical to the other two B+ rows, and 3 dB
// short of the -30 dBm C+ row a B+ order is often modelled on by accident.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const budget = engine.budget;

function pon(ontModel, lengthM, splitters, splices, connectors) {
  return budget.opticalBudget({
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: ontModel },
    direction: 'down',
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: splitters,
    splices: splices,
    connectors: connectors
  }, registry);
}

test('the row carries the floor receiver, not the typical one', function () {
  const ont = registry.get('ont', 'fiberhome-an5506-04-fa');
  assert.strictEqual(ont.pon, 'gpon', 'the -04 series is GPON');
  assert.strictEqual(ont.txPowerDbmMin, 0.5, 'class B+ ONU launch floor');
  assert.strictEqual(ont.txPowerDbmMax, 5, 'class B+ ONU launch ceiling');
  assert.strictEqual(ont.rxSensitivityDbm, -27, 'the -FG table floor, not its -29 typical');
  assert.strictEqual(ont.rxOverloadDbm, -8, 'class B+ ONU overload, and the -FG table figure');
  assert.deepStrictEqual(ont.ports, { ge: 4, wifi: 1 }, 'the POTS ports live in the note, as calix-813g has them');
  assert.ok(/less than -29 dBm/.test(ont.notes), 'the note quotes the sentence the other document prints');
  assert.ok(/-27 dBm to -29 dBm/.test(ont.notes), 'the note says where the floor comes from');
  assert.ok(/Replace every figure with the unit actually bought/i.test(ont.notes), ont.notes);
});

test('a 20 km, 1:64 B+ plant reads the same on all three floor rows', function () {
  // 20 km x 0.22 dB/km (G.652.D at 1490) = 4.40; 1:64 = 18.06 split + 2.44 excess = 20.50;
  // 4 fusion splices x 0.10 = 0.40; 2 sc-apc matings x 0.30 = 0.60  ->  ODN 25.90 dB.
  // Launch floor 1.5 - 25.90 = -24.40 dBm into -27 = 2.60 dB of headroom: under the 3 dB default
  // margin, so the verdict is fail. Class headroom is the B+ budget the head end carries, 28 dB:
  // 28 - 25.90 = 2.10, inside the class as well.
  const mine = pon('fiberhome-an5506-04-fa', 20000, [{ model: 'plc-1x64-sca' }], 4, 2);
  close(mine.odnLossDb, 25.9, 0.001, 'ODN loss');
  close(mine.rxPowerDbm, -24.4, 0.001, 'receive power');
  close(mine.headroomDb, 2.6, 0.001, 'headroom against -27');
  close(mine.classHeadroomDb, 2.1, 0.001, 'class headroom');
  assert.strictEqual(mine.verdict, 'fail', '2.60 dB is inside the 3 dB margin');
  assert.strictEqual(mine.attenuator, null, 'short of power, not over it - no pad is named');

  const huawei = pon('huawei-eg8145v5', 20000, [{ model: 'plc-1x64-sca' }], 4, 2);
  const zte = pon('zte-f6201b', 20000, [{ model: 'plc-1x64-sca' }], 4, 2);
  assert.strictEqual(mine.headroomDb, huawei.headroomDb, 'same floor, same headroom as the Huawei B+ row');
  assert.strictEqual(mine.headroomDb, zte.headroomDb, 'and as the ZTE B+ row');
  assert.strictEqual(mine.odnLossDb, huawei.odnLossDb, 'the ODN does not know the CPE');
});

test('the -30 dBm generic C+ receiver is 3 dB optimistic on the same plant, and flips the verdict', function () {
  const mine = pon('fiberhome-an5506-04-fa', 20000, [{ model: 'plc-1x64-sca' }], 4, 2);
  const generic = pon('gpon-ont-4ge', 20000, [{ model: 'plc-1x64-sca' }], 4, 2);
  close(generic.headroomDb - mine.headroomDb, 3, 0.001, '-30 against -27');
  assert.strictEqual(generic.verdict, 'ok', 'the C+ receiver passes the plant this row fails');
});

test('a bare 30 m tail overdrives the ONT and the answer names a 13 dB pad', function () {
  // 30 m x 0.22 = 0.0066; no splitter; 2 sc-apc matings = 0.60  ->  ODN 0.607 dB.
  // The launch-window check runs at the 5 dBm ceiling: 5 - 0.607 = +4.393, and the engine reports the
  // receive power at the floor, 1.5 - 0.607 = +0.893 dBm, against a -8 dBm overload. The pad that
  // holds the receiver at the ceiling is 5 - (-8) = 13 dB, which is exactly the class B+ ODN floor.
  const r = budget.opticalBudget({
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: 'fiberhome-an5506-04-fa' },
    direction: 'down',
    wavelength: '1490',
    spans: [{ cable: 'g657a2-drop-2', lengthM: 30 }],
    splitters: [],
    splices: 0,
    connectors: 2
  }, registry);
  close(r.rxPowerDbm, 0.89, 0.001, 'receive power at the floor launch');
  assert.strictEqual(r.verdict, 'fail', '+0.89 dBm is over the -8 dBm overload');
  assert.ok(r.attenuator, 'the answer carries an attenuator verdict');
  assert.strictEqual(r.attenuator.padDb, 13, 'the pad is 5 - (-8)');
  assert.strictEqual(r.attenuator.atTxDbm, 5, 'sized at the top of the launch window');
});

done();
