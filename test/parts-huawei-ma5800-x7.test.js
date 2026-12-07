'use strict';
// The C+ ladder stopped at 64 ports (nokia-fx4-fglt-cplus) and the generic C+ rows at 32, so an
// estate needing 65 to 112 PON ports had no C+ root and could only be drawn on C++ (35 dB) - 3 dB of
// optics bought for a port count. Huawei's MA5800-X7 holds 7 x H901GPHF 16-port cards = 112 GPON
// ports, and this suite holds the row to the two things it can get wrong: claiming decibels the
// class does not publish, and claiming more ports than one chassis has.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const budget = engine.budget;
const network = engine.network;

const MODEL = 'huawei-ma5800-x7-gphf-cplus';

test('the X7 is a C+ root with 112 ports, and 112 is a chassis capacity', function () {
  const row = registry.get('olt', MODEL);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.class, 'C+');
  // G.984.2 Amendment 2 Table V.1, the figures gpon-c-plus-32 already carries.
  assert.strictEqual(row.txPowerDbmMin, 3);
  assert.strictEqual(row.txPowerDbmMax, 7);
  assert.strictEqual(row.rxSensitivityDbm, -32);
  assert.strictEqual(row.rxOverloadDbm, -12);
  assert.strictEqual(row.budgetDb, 32);
  // 7 service slots x 16 GPON ports per H901GPHF = 112 ports in a subrack, not a 112-port card.
  assert.strictEqual(row.ports, 112);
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

test('the 112-port row buys ports, not decibels: the same plant budgets identically on every C+ row', function () {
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
  const huawei = run(MODEL);
  // fibre 20 km x 0.22 = 4.40, plc-1x64-sca 20.50, 4 splices x 0.10 = 0.40, 2 matings x 0.30 = 0.60
  // -> ODN 25.90 dB. Headroom = (tx floor 3 dBm - 25.90) - (-27 dBm sensitivity) = 4.10 dB.
  // Class headroom = 32 - 25.90 = 6.10 dB, inside the 2 dB marginal band above the 3 dB margin.
  close(huawei.odnLossDb, 25.9, 0.001, 'ODN 20 km, 1:64, 4 splices, 2 matings');
  close(huawei.headroomDb, 4.1, 0.001, 'headroom against the -27 dBm ONT receiver');
  close(huawei.classHeadroomDb, 6.1, 0.001, 'class headroom against the 32 dB C+ budget');
  assert.strictEqual(huawei.verdict, 'marginal');
  for (const other of ['nokia-fx4-fglt-cplus', 'gpon-c-plus-32']) {
    const r = run(other);
    close(r.odnLossDb, huawei.odnLossDb, 0.001, other + ' shares the class, so the ODN is the plant');
    close(r.headroomDb, huawei.headroomDb, 0.001, other + ' shares the class receiver');
    assert.strictEqual(r.verdict, huawei.verdict, other + ' shares the class verdict');
  }
});

test('an estate that needs more than 64 PON ports designs on the 112-port row', function () {
  // 520 houses on a 20-wide grid at 0.0013/0.0019 deg steps, 1:8: 68 splitter sites - more than
  // nokia-fx4-fglt-cplus (64) and gpon-c-plus-32 (32) can hold, which is the refusal this row removes.
  // The estate has moved with each clustering fix (300 houses at 94 sites, then 46 as the capacity
  // stopped over-splitting, gh#486, then 60 when the merge-down replaced the k-means escalation); 520
  // houses is the smallest of this shape that still needs more than 64 sites. The exact count is the
  // design's, so the assertion is the band, not a pin.
  const demand = [];
  for (let i = 0; i < 520; i++) {
    demand.push({
      label: 'House ' + (i + 1),
      lat: 51.5 + (i % 20) * 0.0013,
      lon: -0.1 + Math.floor(i / 20) * 0.0019
    });
  }
  const out = engine.design.synthesise(demand, {
    headEnd: { lat: 51.499, lon: -0.1006, name: 'PoP' },
    pon: { ratios: [8], olt: MODEL, ont: 'zte-f6201b', maxDropM: 500 }
  }, registry);
  const pon = (out.candidates || []).filter(function (c) { return c.technology === 'pon'; });
  assert.ok(pon.length > 0, 'a PON candidate was built');
  const best = pon.filter(function (c) { return c.feasible; })[0];
  assert.ok(best, 'a 112-port root designs an estate the 64-port row refuses: ' + (pon[0].reasons || []).join('; '));
  assert.ok(best.metrics.splitters > 64, 'more splitter sites than the previous C+ ceiling of 64, got ' + best.metrics.splitters);
  assert.ok(best.metrics.splitters <= 112, 'and inside this chassis: ' + best.metrics.splitters);
});

done();
