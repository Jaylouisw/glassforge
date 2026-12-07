'use strict';
// The catalogue carried a ZTE ONT (zte-f6201b) and no ZTE OLT, so a ZTE plant could only be rooted on
// another vendor's shelf - the gap huawei-ma5800-x7-gphf-cplus closed for Huawei. The C320 row has three
// things it can get wrong and this suite holds each: claiming decibels the class does not publish,
// claiming ports or ONUs one shelf cannot hold (ZTE advertises 1:128 and caps a shelf at 2048 ONUs, so
// 32 ports x 64 is the honest split ratio), and reading the B+ SFP as a discount on the C+ row.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const budget = engine.budget;
const network = engine.network;

const CPLUS = 'zte-c320-gtgh-cplus-32';
const BPLUS = 'zte-c320-gtgh-bplus-32';

test('the C320 is a 32-port C+ root: 2 x GTGH 16-port cards, class optics', function () {
  const row = registry.get('olt', CPLUS);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.class, 'C+');
  // G.984.2 Amendment 2 Table V.1 - the figures gpon-c-plus-32 already carries.
  assert.strictEqual(row.txPowerDbmMin, 3);
  assert.strictEqual(row.txPowerDbmMax, 7);
  assert.strictEqual(row.rxSensitivityDbm, -32);
  assert.strictEqual(row.rxOverloadDbm, -12);
  assert.strictEqual(row.budgetDb, 32);
  // 2 universal line-card slots x 16 GPON ports per GTGH = 32 ports, not a 32-port card.
  assert.strictEqual(row.ports, 32);
  // 2048 ONUs per shelf (ZTE V1.2.0 product description) / 32 ports = 64 per port.
  assert.strictEqual(row.maxSplitRatio, 64);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a vendor variant');
});

test('32 ports x 1:64 is 2048 ONUs, the ceiling ZTE prints for one shelf', function () {
  const cap = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: CPLUS, name: 'OLT' }], spans: [] }, registry);
  assert.strictEqual(cap.ports, 32);
  assert.strictEqual(cap.maxSplitRatio, 64);
  // 32 x 64 = 2048, the maximum GPON ONUs per shelf in the C320 product description. At 1:128 the
  // row would promise 4096 - twice what the hardware declares - which is why the split ratio is 64.
  assert.strictEqual(cap.theoreticalMaxOnts, 2048);
  assert.deepStrictEqual(cap.problems, []);
});

test('a 1:128 cascade is refused by name, not silently promised', function () {
  const r = budget.opticalBudget({
    olt: { model: CPLUS },
    ont: { model: 'zte-f6201b' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 3000 }],
    splitters: [{ model: 'plc-1x128-sca' }],
    splices: 2,
    connectors: 2
  }, registry);
  assert.strictEqual(r.verdict, 'fail');
  assert.ok(r.reasons.some(function (s) { return /1:128, beyond the OLT limit of 1:64/.test(s); }),
    'the reason names the cascade and the limit: ' + JSON.stringify(r.reasons));
});

function run(olt) {
  return budget.opticalBudget({
    olt: { model: olt },
    ont: { model: 'zte-f6201b' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
    splitters: [{ model: 'plc-1x64-sca' }],
    splices: 4,
    connectors: 2
  }, registry);
}

test('the B+ card is the same shelf 4 dB shallower: the 20 km plant fails where C+ is marginal', function () {
  // fibre 20 km x 0.22 = 4.40, plc-1x64-sca 20.50, 4 splices x 0.10 = 0.40, 2 matings x 0.30 = 0.60
  // -> ODN 25.90 dB on both rows: the plant does not move with the class.
  const c = run(CPLUS);
  close(c.odnLossDb, 25.9, 0.001, 'ODN 20 km, 1:64, 4 splices, 2 matings');
  close(c.headroomDb, 4.1, 0.001, 'C+ headroom: (3 - 25.90) - (-27)');
  close(c.classHeadroomDb, 6.1, 0.001, 'C+ class headroom: 32 - 25.90');
  assert.strictEqual(c.verdict, 'marginal');

  const b = run(BPLUS);
  close(b.odnLossDb, 25.9, 0.001, 'the same plant');
  close(b.headroomDb, 2.6, 0.001, 'B+ headroom: (1.5 - 25.90) - (-27), under the 3 dB margin');
  close(b.classHeadroomDb, 2.1, 0.001, 'B+ class headroom: 28 - 25.90');
  assert.strictEqual(b.verdict, 'fail');
});

test('a 300 m span on this shelf is too loud, and the engine pads it rather than shortening the reach', function () {
  const r = budget.opticalBudget({
    olt: { model: CPLUS },
    ont: { model: 'zte-f6201b' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 300 }],
    splitters: [{ model: 'plc-1x2-sca' }],
    splices: 4,
    connectors: 2
  }, registry);
  // -1.67 dBm at the ONT against its -8 dBm overload: (7 launch top - (-8)) - 4.666 ODN = 10.33 dB over.
  assert.strictEqual(r.verdict, 'fail');
  assert.ok(r.attenuator, 'an attenuator is proposed');
  assert.strictEqual(r.attenuator.padDb, 11);
  assert.strictEqual(r.attenuator.fits, true);
});

done();
