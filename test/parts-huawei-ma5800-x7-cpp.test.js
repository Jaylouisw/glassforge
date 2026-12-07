'use strict';
// The C+ ladder reached 112 ports with huawei-ma5800-x7-gphf-cplus, but the C++ ladder stopped at the
// generic 16-port gpon-c-plus-plus-16 - so an estate that needed 35 dB of class and more than 16
// splitter sites had no root at all. Huawei's MA5800-X7 holds 7 x H901GPSF 16-port C++ boards = 112
// GPON ports. This suite holds the row to the things it can get wrong: claiming decibels the class
// does not publish, claiming more ports than one chassis has, and paying for reach it does not use.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const budget = engine.budget;
const network = engine.network;

const MODEL = 'huawei-ma5800-x7-gpsf-cpp';

test('the X7 C++ row is class C++ with 112 ports, and 112 is a chassis capacity', function () {
  const row = registry.get('olt', MODEL);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.class, 'C++');
  // G.984.2 Amendment 2 Appendix V / G.9805 Tables 6-1 and 6-2 - the figures gpon-c-plus-plus-16 carries.
  assert.strictEqual(row.txPowerDbmMin, 6);
  assert.strictEqual(row.txPowerDbmMax, 10);
  assert.strictEqual(row.rxSensitivityDbm, -35);
  assert.strictEqual(row.rxOverloadDbm, -15);
  assert.strictEqual(row.budgetDb, 35);
  // 7 service slots x 16 GPON ports per H901GPSF = 112 ports in a subrack, not a 112-port card.
  assert.strictEqual(row.ports, 112);
  // 1:128 on C+/C++ optics; a B+ module in the same cage is 1:64, which is a different row.
  assert.strictEqual(row.maxSplitRatio, 128);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a vendor variant');
});

test('112 ports x 1:128 is the capacity the row promises, and nothing more', function () {
  const cap = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: MODEL, name: 'OLT' }], spans: [] }, registry);
  assert.strictEqual(cap.ports, 112);
  assert.strictEqual(cap.maxSplitRatio, 128);
  // 112 x 128 = 14336: arithmetic, not a datasheet claim.
  assert.strictEqual(cap.theoreticalMaxOnts, 14336);
  assert.deepStrictEqual(cap.problems, []);
});

test('the row buys ports, not decibels: the same plant budgets identically on the 16-port C++ row', function () {
  function run(olt) {
    return budget.opticalBudget({
      olt: { model: olt },
      ont: { model: 'zte-f6201b' },
      wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 30000 }],
      splitters: [{ model: 'plc-1x32-sca' }],
      splices: 6,
      connectors: 2
    }, registry);
  }
  const huawei = run(MODEL);
  // fibre 30 km x 0.22 = 6.60, plc-1x32-sca 17.10, 6 splices x 0.10 = 0.60, 2 matings x 0.30 = 0.60
  // -> ODN 24.90 dB. Headroom = (launch floor 6 - 24.90) - (-27 sensitivity) = 8.10 dB.
  // Class headroom = 35 - 24.90 = 10.10 dB.
  close(huawei.odnLossDb, 24.9, 0.001, 'ODN 30 km, 1:32, 6 splices, 2 matings');
  close(huawei.headroomDb, 8.1, 0.001, 'headroom against the -27 dBm ONT receiver');
  close(huawei.classHeadroomDb, 10.1, 0.001, 'class headroom against the 35 dB C++ budget');
  assert.strictEqual(huawei.verdict, 'ok');
  const generic = run('gpon-c-plus-plus-16');
  close(generic.odnLossDb, huawei.odnLossDb, 0.001, 'the same class, so the ODN is the plant');
  close(generic.headroomDb, huawei.headroomDb, 0.001, 'the same class receiver');
  assert.strictEqual(generic.verdict, huawei.verdict, 'the same class verdict');
});

test('the 3 dB the class buys is real where the plant is deep', function () {
  function run(olt) {
    return budget.opticalBudget({
      olt: { model: olt },
      ont: { model: 'gpon-ont-c-plus-1ge' },
      wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 40000 }],
      splitters: [{ model: 'plc-1x64-sca' }],
      splices: 8,
      connectors: 2
    }, registry);
  }
  const cpp = run(MODEL);
  // fibre 40 km x 0.22 = 8.80, plc-1x64-sca 20.50, 8 splices x 0.10 = 0.80, 2 matings x 0.30 = 0.60
  // -> ODN 30.70 dB. C++ class headroom = 35 - 30.70 = 4.30 dB; C+ = 32 - 30.70 = 1.30 dB, 3 dB less.
  close(cpp.odnLossDb, 30.7, 0.001, 'ODN 40 km, 1:64, 8 splices, 2 matings');
  close(cpp.classHeadroomDb, 4.3, 0.001, 'C++ class headroom');
  assert.strictEqual(cpp.verdict, 'ok');
  const cplus = run('gpon-c-plus-32');
  close(cplus.classHeadroomDb, 1.3, 0.001, 'C+ class headroom: 32 - 30.70');
  assert.strictEqual(cplus.verdict, 'fail', 'the same plant on a C+ root is outside its class');
});

test('an estate needing more than 16 C++ ports designs here and is refused by name on the 16-port row', function () {
  // 480 houses on a 20-wide grid at 0.0013/0.0019 deg steps at 1:16: 41 splitter sites - more than
  // gpon-c-plus-plus-16 can hold. The count is the design's, so the assertion is the band, not a pin.
  const demand = [];
  for (let i = 0; i < 480; i++) {
    demand.push({
      label: 'House ' + (i + 1),
      lat: 51.5 + (i % 20) * 0.0013,
      lon: -0.1 + Math.floor(i / 20) * 0.0019
    });
  }
  function design(olt) {
    const out = engine.design.synthesise(demand, {
      headEnd: { lat: 51.499, lon: -0.1006, name: 'PoP' },
      pon: { ratios: [16], olt: olt, ont: 'zte-f6201b', maxDropM: 500 }
    }, registry);
    return (out.candidates || []).filter(function (c) { return c.technology === 'pon'; });
  }
  const refused = design('gpon-c-plus-plus-16');
  assert.ok(refused.length > 0, 'a PON candidate was built on the 16-port row');
  assert.ok(!refused.some(function (c) { return c.feasible; }), 'the 16-port root cannot hold this estate');
  const reasons = refused[0].reasons || [];
  assert.ok(
    reasons.some(function (r) { return String(r).indexOf('gpon-c-plus-plus-16 has 16') !== -1; }),
    'the refusal names the 16-port row: ' + reasons.join('; ')
  );
  const designed = design(MODEL);
  const best = designed.filter(function (c) { return c.feasible; })[0];
  assert.ok(best, 'the 112-port C++ root designs it: ' + ((designed[0] && designed[0].reasons) || []).join('; '));
  assert.ok(best.metrics.splitters > 16, 'past the 16-port ceiling, got ' + best.metrics.splitters);
  assert.ok(best.metrics.splitters <= 112, 'and inside this chassis: ' + best.metrics.splitters);
});

test('a C++ launch into a short ODN overdrives the ONT, and the verdict names the pad', function () {
  const short = budget.opticalBudget({
    olt: { model: MODEL },
    ont: { model: 'zte-f6201b' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 300 }],
    splitters: [{ model: 'plc-1x2-sca' }],
    splices: 2,
    connectors: 2
  }, registry);
  // 6 dBm launch - 4.47 dB ODN = +1.53 dBm into a -8 dBm overload: 13.53 dB over, so a 14 dB pad.
  assert.strictEqual(short.verdict, 'fail', 'a short span on C++ fails on overload, not on reach');
  assert.ok(short.attenuator, 'the verdict carries an attenuator');
  assert.strictEqual(short.attenuator.padDb, 14);
  assert.ok(
    (short.reasons || []).some(function (r) { return String(r).indexOf('above its overload point') !== -1; }),
    'the sentence names the overload: ' + (short.reasons || []).join('; ')
  );
});

done();
