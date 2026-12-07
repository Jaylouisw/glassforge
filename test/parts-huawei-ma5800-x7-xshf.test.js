'use strict';
// The XGS-PON ladder stopped at 32 ports (xgs-pon-n2-32) and its one vendor root, Adtran's SDX 6320, at 16, so
// an N2 estate past 32 splitter sites had no root at all and had to be cut into several OLT sites, each with
// its own feeder. Huawei's MA5800-X7 holds 7 x H901XSHF 16-port cards = 112 XGS-PON ports at class N2. This
// suite holds the row to the two things it can get wrong: claiming decibels the class does not publish, and
// claiming more ports than one chassis has.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const budget = engine.budget;
const network = engine.network;

const MODEL = 'huawei-ma5800-x7-xshf-n2';

test('the XSHF row is a class N2 root with 112 ports, and 112 is a chassis capacity', function () {
  const row = registry.get('olt', MODEL);
  assert.ok(row, 'the row loads');
  assert.strictEqual(row.pon, 'xgs-pon');
  assert.strictEqual(row.class, 'N2');
  // G.9807.1 Table B.9.3 (+4..+7 dBm launch, -28 dBm ONU sensitivity) and Table B.9.4 (OLT receiver -28/-7),
  // the figures xgs-pon-n2-16 already carries and Huawei's H901XSHF N2 module prints for the XGS-PON channel.
  assert.strictEqual(row.txPowerDbmMin, 4);
  assert.strictEqual(row.txPowerDbmMax, 7);
  assert.strictEqual(row.rxSensitivityDbm, -28);
  assert.strictEqual(row.rxOverloadDbm, -7);
  assert.strictEqual(row.budgetDb, 31);
  // 7 service slots x 16 XGS-PON ports per H901XSHF = 112 ports in a subrack, not a 112-port card.
  assert.strictEqual(row.ports, 112);
  // Capped at the catalogue's largest cassette (plc-1x128-sca), not the board's 1:256 port-count limit.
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

test('the row buys ports, not decibels: the same plant budgets identically on every N2 root', function () {
  function run(olt) {
    return budget.opticalBudget({
      olt: { model: olt },
      ont: { model: 'xgs-pon-ont-1xge' },
      wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
      splitters: [{ model: 'plc-1x64-sca' }],
      splices: 4,
      connectors: 2
    }, registry);
  }
  const huawei = run(MODEL);
  // fibre 20 km x 0.22 = 4.40, plc-1x64-sca 20.50, 4 splices x 0.10 = 0.40, 2 matings x 0.30 = 0.60
  // -> ODN 25.90 dB. Headroom = (tx floor 4 dBm - 25.90) - (-28 dBm sensitivity) = 6.10 dB.
  // Class headroom = 31 - 25.90 = 5.10 dB, so the verdict is ok on both counts.
  close(huawei.odnLossDb, 25.9, 0.001, 'ODN 20 km, 1:64, 4 splices, 2 matings');
  close(huawei.headroomDb, 6.1, 0.001, 'headroom against the -28 dBm ONT receiver');
  close(huawei.classHeadroomDb, 5.1, 0.001, 'class headroom against the 31 dB N2 budget');
  assert.strictEqual(huawei.verdict, 'ok');
  for (const other of ['xgs-pon-n2-16', 'xgs-pon-n2-32', 'adtran-sdx-6320-xgs-n2-16']) {
    const r = run(other);
    close(r.odnLossDb, huawei.odnLossDb, 0.001, other + ' shares the class, so the ODN is the plant');
    close(r.headroomDb, huawei.headroomDb, 0.001, other + ' shares the class receiver');
    assert.strictEqual(r.verdict, huawei.verdict, other + ' shares the class verdict');
  }
});

function estate() {
  // 240 houses on a 20-wide grid at 0.0025/0.0035 deg steps: 42 splitter sites at 1:32, past the 32-port
  // ceiling, inside this chassis. The exact count belongs to the design, so the assertions are bands.
  const demand = [];
  for (let i = 0; i < 240; i++) {
    demand.push({
      label: 'House ' + (i + 1),
      lat: 51.5 + (i % 20) * 0.0025,
      lon: -0.1 + Math.floor(i / 20) * 0.0035
    });
  }
  return demand;
}

function synthesise(olt, ratio) {
  return (engine.design.synthesise(estate(), {
    headEnd: { lat: 51.499, lon: -0.1006, name: 'PoP' },
    pon: { ratios: [ratio], olt: olt, ont: 'xgs-pon-ont-1xge', maxDropM: 600 }
  }, registry).candidates || []).filter(function (c) { return c.technology === 'pon'; })[0];
}

test('an estate that needs more than 32 PON ports designs on the 112-port row', function () {
  const narrow = synthesise('xgs-pon-n2-32', 32);
  assert.ok(narrow, 'the 32-port root still builds a candidate');
  assert.strictEqual(narrow.feasible, false, 'and it is infeasible on port count');
  assert.ok((narrow.reasons || []).join('; ').indexOf('xgs-pon-n2-32 has 32') !== -1,
    'refused by name, not designed: ' + (narrow.reasons || []).join('; '));

  const wide = synthesise(MODEL, 32);
  assert.ok(wide, 'the 112-port root builds a candidate');
  assert.ok(wide.feasible, 'and designs the estate the 32-port row refuses: ' + (wide.reasons || []).join('; '));
  assert.ok(wide.metrics.splitters > 32, 'more splitter sites than the previous N2 ceiling of 32, got ' + wide.metrics.splitters);
  assert.ok(wide.metrics.splitters <= 112, 'and inside this chassis: ' + wide.metrics.splitters);
  assert.strictEqual(wide.metrics.onts, 240, 'every house is served');
});

test('a one-eighth split on the same estate is refused for overload, not for ports', function () {
  // A 1:8 costs 10.50 dB where class N2 has a 16 dB ODN floor, so the near site overdrives the ONT at the top
  // of the launch window. The remedy is a pad or a deeper ratio - the same estate designs at 1:32 above.
  const pon = synthesise(MODEL, 8);
  assert.ok(pon, 'a candidate is built');
  assert.strictEqual(pon.feasible, false, 'a 1:8 plant is below the N2 class floor');
  const why = (pon.reasons || []).join('; ');
  assert.ok(why.indexOf('overload') !== -1, 'refused for overload, not for port count: ' + why);
  assert.ok(why.indexOf('inline pad') !== -1, 'and the remedy named is a pad: ' + why);
});

test('a short span needs a pad, not more reach', function () {
  const short = budget.opticalBudget({
    olt: { model: MODEL },
    ont: { model: 'xgs-pon-ont-1xge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 300 }],
    splitters: [{ model: 'plc-1x2-sca' }],
    splices: 0,
    connectors: 0
  }, registry);
  // fibre 0.3 km x 0.22 = 0.066 + plc-1x2-sca 3.60 = 3.666 dB. At the +7 dBm top of the launch window the ONT
  // would see 3.33 dBm into a -9 dBm overload: a 13 dB pad holds it inside the point.
  close(short.odnLossDb, 3.666, 0.001, 'ODN 300 m behind a 1:2');
  assert.strictEqual(short.verdict, 'fail');
  assert.ok(short.attenuator, 'a pad is reported');
  assert.strictEqual(short.attenuator.padDb, 13);
  assert.strictEqual(short.attenuator.maxPadDb, 25);
});

done();
