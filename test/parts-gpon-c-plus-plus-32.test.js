'use strict';
// The C++ ladder ran 8, 16 and 112 ports (gpon-c-plus-plus-8, gpon-c-plus-plus-16 and Huawei's
// 7 x 16 MA5800 subrack), so a 35 dB estate with 17 to 32 splitter sites had one root to name: the
// 112-port chassis, with about eighty ports dark. A plant is a tree with exactly one root (SPEC §1),
// so a second 16-port shelf cannot be drawn as the same plant. gpon-c-plus-plus-32 is that rung: the
// same class as the 16-port row, thirty-two ports - two C++ line cards in one chassis, the reading
// gpon-c-plus-32 already uses for the C+ class.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

const MODEL = 'gpon-c-plus-plus-32';

// Everything about a C++ card except how many ports it carries. A port-count variant that moved any
// of these would be a different part wearing the same class name.
const CLASS_FIELDS = ['pon', 'class', 'txPowerDbmMin', 'txPowerDbmMax', 'rxSensitivityDbm',
  'rxOverloadDbm', 'budgetDb', 'maxSplitRatio'];

test('gpon-c-plus-plus-32 is the C++ row at thirty-two ports, with no optical figure moved', function () {
  const row = registry.get('olt', MODEL);
  const sixteen = registry.get('olt', 'gpon-c-plus-plus-16');
  assert.ok(row, 'the row loads');
  for (const field of CLASS_FIELDS) {
    assert.deepStrictEqual(row[field], sixteen[field], field + ' must not drift from the 16-port C++ row');
  }
  assert.strictEqual(row.kind, 'olt');
  assert.strictEqual(row.model, MODEL, 'model equals the filename');
  assert.ok(/^https:\/\//.test(row.sourceUrl || ''), 'an OLT row that sets a class budget names its source');
  assert.ok(/G\.984\.2/.test(row.notes), 'notes name the recommendation the class figures come from');
  assert.ok(/replace/i.test(row.notes),
    'the caveat that a class figure is not the bought card travels with the row');
  const check = engine.parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a vendor variant');
});

test('32 ports x 1:128 is the capacity the row promises, and nothing more', function () {
  const cap = engine.network.capacity({
    nodes: [{ id: 'n1', type: 'olt', model: MODEL, name: 'OLT' }],
    spans: []
  }, registry);
  assert.strictEqual(cap.ports, 32);
  assert.strictEqual(cap.maxSplitRatio, 128);
  // 32 x 128 = 4096: arithmetic, not a datasheet claim.
  assert.strictEqual(cap.theoreticalMaxOnts, 4096);
  assert.deepStrictEqual(cap.problems, []);
});

test('the row buys ports, not decibels: the same plant budgets identically on the 16-port C++ row', function () {
  function run(olt) {
    return engine.budget.opticalBudget({
      olt: { model: olt },
      ont: { model: 'zte-f6201b' },
      wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 30000 }],
      splitters: [{ model: 'plc-1x32-sca' }],
      splices: 6,
      connectors: 2
    }, registry);
  }
  const row = run(MODEL);
  // fibre 30 km x 0.22 = 6.60, plc-1x32-sca 17.10, 6 splices x 0.10 = 0.60, 2 matings x 0.30 = 0.60
  // -> ODN 24.90 dB. Class headroom = 35 - 24.90 = 10.10 dB.
  close(row.odnLossDb, 24.9, 0.001, 'ODN 30 km, 1:32, 6 splices, 2 matings');
  close(row.classHeadroomDb, 10.1, 0.001, 'class headroom against the 35 dB C++ budget');
  assert.strictEqual(row.verdict, 'ok');
  const sixteen = run('gpon-c-plus-plus-16');
  close(sixteen.odnLossDb, row.odnLossDb, 0.001, 'the same class, so the ODN is the plant');
  close(sixteen.headroomDb, row.headroomDb, 0.001, 'the same class receiver');
  assert.strictEqual(sixteen.verdict, row.verdict, 'the same class verdict');
});

// A 20-wide grid at 0.0013/0.0019 deg steps, 1:16. The splitter count is the clustering's, measured
// on this engine, so the assertions are the band (>16 and <=32) plus the refusal by name.
function grid(count) {
  const demand = [];
  for (let i = 0; i < count; i++) {
    demand.push({
      label: 'House ' + (i + 1),
      lat: 51.5 + (i % 20) * 0.0013,
      lon: -0.1 + Math.floor(i / 20) * 0.0019
    });
  }
  return demand;
}

function design(demand, olt) {
  const out = engine.design.synthesise(demand, {
    headEnd: { lat: 51.499, lon: -0.1006, name: 'PoP' },
    pon: { ratios: [16], olt: olt, ont: 'zte-f6201b', maxDropM: 500 }
  }, registry);
  return (out.candidates || []).filter(function (c) { return c.technology === 'pon'; });
}

test('a twenty-four-site C++ estate is refused by name on the 16-port row and designed here', function () {
  // 360 houses at 1:16 clustering to 24 splitter sites - eight past the 16-port row's ceiling and
  // inside this one's.
  const demand = grid(360);
  const refused = design(demand, 'gpon-c-plus-plus-16');
  assert.ok(refused.length > 0, 'a PON candidate was built on the 16-port row');
  assert.ok(!refused.some(function (c) { return c.feasible; }), 'the 16-port root cannot hold this estate');
  const reasons = refused[0].reasons || [];
  assert.ok(
    reasons.some(function (r) { return String(r).indexOf('gpon-c-plus-plus-16 has 16') !== -1; }),
    'the refusal names the 16-port row: ' + reasons.join('; ')
  );

  const designed = design(demand, MODEL);
  const best = designed.filter(function (c) { return c.feasible; })[0];
  assert.ok(best, 'the 32-port C++ root designs it: ' + ((designed[0] && designed[0].reasons) || []).join('; '));
  assert.ok(best.metrics.splitters > 16, 'past the 16-port ceiling, got ' + best.metrics.splitters);
  assert.ok(best.metrics.splitters <= 32, 'and inside this chassis: ' + best.metrics.splitters);
});

test('the rung stops at 32: a thirty-four-site estate is still refused by name, not squeezed in', function () {
  // 520 houses at 1:16 cluster to 34 splitter sites - two past this row, and the estate
  // test/parts-huawei-ma5800-x7-cpp.test.js designs on the 112-port chassis. Here it must be
  // refused by name, or the port count is a lie.
  const refused = design(grid(520), MODEL);
  assert.ok(refused.length > 0, 'a PON candidate was built');
  assert.ok(!refused.some(function (c) { return c.feasible; }), '32 ports cannot hold 34 sites');
  const reasons = refused[0].reasons || [];
  assert.ok(
    reasons.some(function (r) { return String(r).indexOf('gpon-c-plus-plus-32 has 32') !== -1; }),
    'the refusal names this row and its port count: ' + reasons.join('; ')
  );
});

done();
