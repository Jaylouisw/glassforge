'use strict';
// The XGS-PON ladder had vendor roots at Huawei's MA5800-X7 (112 ports) and Adtran's SDX 6320 (16), plus the
// generic 8/16/32 rows, and the catalogue's two Nokia roots are GPON only - so a Nokia FX plant had to be
// rooted on another vendor's chassis to run XGS-PON, or be cut into 32-port sites. Nokia's FWLT-C is a
// universal 16-port Multi-PON card in the FX-4/FX-8/FX-16 shelves: 4x16 = 64, 8x16 = 128 and 16x16 = 256
// XGS-PON ports. This suite holds the three rows to the two things they can get wrong: claiming decibels a
// class N2 root does not publish, and claiming more ports than one subrack has.
const { test, assert, close, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const budget = engine.budget;
const network = engine.network;

const ROWS = [
  { model: 'nokia-fx4-fwlt-c-xgs-n2', shelf: 'FX-4', slots: 4, ports: 64, max: 8192 },
  { model: 'nokia-fx8-fwlt-c-xgs-n2', shelf: 'FX-8', slots: 8, ports: 128, max: 16384 },
  { model: 'nokia-fx16-fwlt-c-xgs-n2', shelf: 'FX-16', slots: 16, ports: 256, max: 32768 }
];

test('each FWLT-C row is a class N2 XGS-PON root, and its port count is slots x 16', function () {
  for (const row of ROWS) {
    const part = registry.get('olt', row.model);
    assert.ok(part, row.model + ' loads');
    assert.strictEqual(part.pon, 'xgs-pon');
    assert.strictEqual(part.class, 'N2');
    // G.9807.1 Table B.9.3 (+4..+7 dBm launch, -28 dBm ONU sensitivity) and Table B.9.4 (OLT receiver
    // -28 dBm sensitivity, -7 dBm overload) - the figures xgs-pon-n2-16/-32 already carry.
    assert.strictEqual(part.txPowerDbmMin, 4, row.model + ' launch floor');
    assert.strictEqual(part.txPowerDbmMax, 7, row.model + ' launch ceiling');
    assert.strictEqual(part.rxSensitivityDbm, -28, row.model + ' receiver');
    assert.strictEqual(part.rxOverloadDbm, -7, row.model + ' overload');
    assert.strictEqual(part.budgetDb, 31, row.model + ' class budget');
    // CID 206446: FX-4 '4x16 = 64 PON ports', FX-8 '8x16 = 128', FX-16 '16x16 = 256' - a shelf count.
    assert.strictEqual(part.ports, row.ports, row.model + ' is ' + row.slots + ' x 16');
    assert.strictEqual(part.maxSplitRatio, 128, 'capped at the catalogue largest cassette');
    const check = parts.validateSpec(part);
    assert.ok(check.ok, row.model + ' validates: ' + check.errors.join('; '));
    assert.deepStrictEqual(check.warnings, [], row.model + ' budgetDb is the class figure, not a vendor variant');
  }
});

test('ports x 1:128 is the capacity each row promises, and nothing more', function () {
  for (const row of ROWS) {
    const cap = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: row.model, name: 'OLT' }], spans: [] }, registry);
    assert.strictEqual(cap.ports, row.ports, row.model + ' ports');
    assert.strictEqual(cap.maxSplitRatio, 128, row.model + ' ratio');
    // FX-4 64 x 128 = 8192; FX-8 128 x 128 = 16384; FX-16 256 x 128 = 32768 - arithmetic, not a sheet.
    assert.strictEqual(cap.theoreticalMaxOnts, row.max, row.model + ' capacity');
    assert.deepStrictEqual(cap.problems, [], row.model + ' has no capacity problem');
  }
});

test('the rows buy ports, not decibels: the same plant budgets identically on every N2 root', function () {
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
  const base = run('xgs-pon-n2-32');
  // fibre 20 km x 0.22 = 4.40, plc-1x64-sca 20.50, 4 splices x 0.10 = 0.40, 2 matings x 0.30 = 0.60
  // -> ODN 25.90 dB. Headroom = (tx floor 4 dBm - 25.90) - (-28 dBm sensitivity) = 6.10 dB.
  // Class headroom = 31 - 25.90 = 5.10 dB, so the verdict is ok on both counts.
  close(base.odnLossDb, 25.9, 0.001, 'ODN 20 km, 1:64, 4 splices, 2 matings');
  close(base.headroomDb, 6.1, 0.001, 'headroom against the -28 dBm ONT receiver');
  close(base.classHeadroomDb, 5.1, 0.001, 'class headroom against the 31 dB N2 budget');
  assert.strictEqual(base.verdict, 'ok');
  for (const row of ROWS) {
    const r = run(row.model);
    close(r.odnLossDb, base.odnLossDb, 0.001, row.model + ' shares the class, so the ODN is the plant');
    close(r.headroomDb, base.headroomDb, 0.001, row.model + ' shares the class receiver');
    close(r.classHeadroomDb, base.classHeadroomDb, 0.001, row.model + ' shares the class budget');
    assert.strictEqual(r.verdict, base.verdict, row.model + ' shares the class verdict');
  }
});

// 720 houses on a 30-wide grid: 80 splitter sites at 1:32 - past the 32-port ceiling and past the FX-4's
// 64, inside the FX-16's 256. The exact site count belongs to the design, so the assertions are bands.
function estate() {
  const demand = [];
  for (let i = 0; i < 720; i++) {
    demand.push({
      label: 'House ' + (i + 1),
      lat: 51.5 + (i % 30) * 0.0025,
      lon: -0.1 + Math.floor(i / 30) * 0.0035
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

test('an estate past 64 splitter sites is refused by name on the FX-4 and designs on the FX-16', function () {
  const narrow = synthesise('nokia-fx4-fwlt-c-xgs-n2', 32);
  assert.ok(narrow, 'the 64-port root still builds a candidate');
  assert.strictEqual(narrow.feasible, false, 'and it is infeasible on port count');
  assert.ok((narrow.reasons || []).join('; ').indexOf('nokia-fx4-fwlt-c-xgs-n2 has 64') !== -1,
    'refused by name, not designed: ' + (narrow.reasons || []).join('; '));

  const wide = synthesise('nokia-fx16-fwlt-c-xgs-n2', 32);
  assert.ok(wide, 'the 256-port root builds a candidate');
  assert.ok(wide.feasible, 'and designs the estate the 64-port row refuses: ' + (wide.reasons || []).join('; '));
  assert.ok(wide.metrics.splitters > 64, 'more splitter sites than the FX-4 ceiling of 64, got ' + wide.metrics.splitters);
  assert.ok(wide.metrics.splitters <= 256, 'and inside the FX-16: ' + wide.metrics.splitters);
  assert.strictEqual(wide.metrics.onts, 720, 'every house is served');
});

test('the row is XGS-PON only: a GPON ONT is refused by name, not budgeted', function () {
  throws(function () {
    budget.opticalBudget({
      olt: { model: 'nokia-fx4-fwlt-c-xgs-n2' },
      ont: { model: 'gpon-ont-1ge' },
      wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }],
      splitters: [],
      splices: 0,
      connectors: 0
    }, registry);
  }, 'they cannot share a PON', 'a GPON ONT on an XGS-PON root');
});

done();
