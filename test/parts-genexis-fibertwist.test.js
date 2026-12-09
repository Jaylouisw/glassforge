'use strict';
// The Genexis FiberTwist G2110C, the catalogue's first Genexis row. A European operator that hands
// over on FiberTwist had no ONT to name - every CPE here was an Adtran, Calix, DZS, Fiberhome, FS,
// Huawei, Iskratel, Nokia, Ubiquiti, V-SOL, ZTE or Zyxel box - so a BOM would have ordered a product
// the plant never sees. The figures are the vendor's own class B+ block, and the point of these
// assertions is that the row is free downstream against the Nokia bridge ONT and pays 0.5 dB
// upstream, which is the launch floor the two sheets print differently.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

const SPANS = [{ cable: 'g652d-loose-12', lengthM: 20000 }];
const SPLITTERS = [{ model: 'plc-1x32-sca' }];

function plant(ontModel, extra) {
  return budget.opticalBudget(Object.assign({
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: ontModel },
    wavelength: '1490',
    spans: SPANS,
    splitters: SPLITTERS,
    splices: 4,
    connectors: 2
  }, extra || {}), registry);
}

test('the G2110C publishes the vendor\'s class B+ optical block and one GE port', function () {
  const ont = registry.get('ont', 'genexis-fibertwist-g2110c');
  assert.strictEqual(ont.vendor, 'Genexis');
  assert.strictEqual(ont.pon, 'gpon');
  // Data sheet rev. 9.0: TX +0.5..+5 dBm, RX -8..-28 dBm (overload .. sensitivity), SC/APC.
  assert.strictEqual(ont.txPowerDbmMin, 0.5, 'the class B+ ONU launch floor');
  assert.strictEqual(ont.txPowerDbmMax, 5, 'the class B+ ONU launch ceiling');
  assert.strictEqual(ont.rxSensitivityDbm, -28, 'the vendor prints -28 dBm as its receive minimum');
  assert.strictEqual(ont.rxOverloadDbm, -8, 'the vendor prints -8 dBm as the top of the receive window');
  assert.deepStrictEqual(ont.ports, { ge: 1 }, 'one 10/100/1000BASE-T port: a layer-2 demarcation, not a gateway');
});

test('downstream, a 20 km 1:32 B+ plant reads the same on Genexis as on the Nokia bridge ONT', function () {
  // 1490 nm: 20 km x 0.22 = 4.40; plc-1x32-sca 15.05 split + 2.05 excess = 17.10;
  // 4 fusion splices = 0.40; 2 SC/APC matings = 0.60 -> ODN 22.50 dB, receiver 1.5 - 22.5 = -21.0.
  // Headroom 1.5 + 28 - 22.5 = 7.0 dB; class headroom 28 - 22.5 = 5.5 dB.
  const gx = plant('genexis-fibertwist-g2110c');
  const nokia = plant('nokia-g-010g-q');
  assert.strictEqual(gx.odnLossDb, 22.5, '4.40 + 17.10 + 0.40 + 0.60 = 22.5 dB');
  assert.strictEqual(gx.rxPowerDbm, -21, '1.5 - 22.5 = -21.0 dBm at the ONT');
  assert.strictEqual(gx.headroomDb, 7, '1.5 + 28 - 22.5 = 7.0 dB');
  assert.strictEqual(gx.classHeadroomDb, 5.5, '28 - 22.5 = 5.5 dB inside the class B+ budget');
  assert.strictEqual(gx.verdict, 'ok');
  assert.strictEqual(nokia.headroomDb, gx.headroomDb, 'the same -28 dBm receiver, so the same headroom');
  assert.strictEqual(nokia.classHeadroomDb, gx.classHeadroomDb, 'and the same class verdict');
});

test('upstream the row is 0.5 dB tighter than the Nokia, because Genexis prints the launch floor', function () {
  // 1310 nm: 20 km x 0.35 = 7.00, so the ODN is 7.00 + 17.10 + 0.40 + 0.60 = 25.10 dB.
  // Genexis launches at +0.5 dBm, Nokia G-010G-Q at +1.0 dBm, receivers both -28 dBm apart from that.
  const gx = plant('genexis-fibertwist-g2110c', { wavelength: '1310', direction: 'up' });
  const nokia = plant('nokia-g-010g-q', { wavelength: '1310', direction: 'up' });
  assert.strictEqual(gx.odnLossDb, 25.1, '7.00 + 17.10 + 0.40 + 0.60 = 25.1 dB at 1310 nm');
  assert.strictEqual(gx.headroomDb, 3.4, '0.5 + 28 - 25.1 = 3.4 dB');
  assert.strictEqual(nokia.headroomDb, 3.9, '1.0 + 28 - 25.1 = 3.9 dB: the launch floor is the 0.5 dB');
  assert.strictEqual(gx.classHeadroomDb, 2.9, '28 - 25.1 = 2.9 dB, inside the class but under the margin');
  // `marginal` is the engine's 2 dB band above the margin (`headroomDb < marginDb + 2`), not a fail:
  // 3.4 dB clears the 3 dB margin and is inside the 5 dB band, so the verdict reports the slack.
  assert.strictEqual(gx.verdict, 'marginal', '3.4 dB is inside the margin + 2 dB marginal band');
});

test('a bare patch overdrives the -8 dBm overload point and the pad named is the 13 dB class floor', function () {
  // +5 dBm ceiling into -8 dBm needs 13 dB in front of the receiver: class B+ lists 13..28 dB of ODN.
  // 20 m at 0.22 dB/km = 0.0044, 2 fusion splices = 0.20 -> ODN 0.204 dB.
  const r = budget.opticalBudget({
    olt: { model: 'gpon-b-plus-8' }, ont: { model: 'genexis-fibertwist-g2110c' },
    wavelength: '1490', spans: [{ cable: 'g652d-loose-12', lengthM: 20 }], splices: 2
  }, registry);
  assert.strictEqual(r.odnLossDb, 0.204, '20 m of fibre plus two splices is 0.204 dB');
  assert.strictEqual(r.verdict, 'fail', 'a bare patch into the ONT blinds it');
  assert.ok(r.attenuator && r.attenuator.padDb === 13, 'the pad is the 13 dB class floor: ' + JSON.stringify(r.attenuator));
  assert.ok(r.reasons.some(function (why) { return why.indexOf('overload') !== -1; }),
    'the refusal names the overload: ' + r.reasons.join(' | '));
});

done();
