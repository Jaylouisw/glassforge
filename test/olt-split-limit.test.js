'use strict';
// An OLT split limit is a limit, and a limit is the one figure where the engine read a missing value
// in two directions at once:
//
//   the budget        cascadeRatio > (olt.maxSplitRatio || 128) - a part that states no limit was
//                     budgeted as 1:128, so a 1:128 cascade on a part whose sheet says 1:64 answered
//                     ok. The part never published 128; the verdict invented it.
//   the capacity view maxCascade > limitRatio (undefined) is false and ports * limitRatio is null, so
//                     the same missing field was read as no limit at all - not even the 128 the
//                     budget assumed.
//
// A part file is user work: adding one is dropping parts/olt/<model>.json, and createRegistry loads
// a spec that failed validation (the server prints the catalogue problems and keeps serving). SPEC
// section 8 and the standing rule say a missing figure stays missing - never zero, and on a limit
// never the largest one the catalogue has. The two readers now refuse it with one sentence.
//
// The plant below is the same either way: 100 m of 12-fibre at 1490 nm (0.022 dB) behind one 1:128
// cassette (21.07 split + 2.73 excess = 23.80 dB) is ODN 23.82 dB - inside a GPON B+ 28 dB class
// budget and 6.18 dB of headroom at the OLT launch floor, so nothing but the split limit refuses it.
// With the limit published as 1:64 it is a fail: beyond the OLT limit of 1:64.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, close, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');
const network = require('../engine/network');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-split-limit-'));

function write(kind, model, spec) {
  const kindDir = path.join(dir, kind);
  fs.mkdirSync(kindDir, { recursive: true });
  fs.writeFileSync(path.join(kindDir, model + '.json'), JSON.stringify(spec, null, 2));
}

write('cable', 'test-cable', {
  kind: 'cable', model: 'test-cable', label: 'Test 12F', fiberCount: 12,
  attenuationDbPerKm: { '1310': 0.35, '1490': 0.22 }, sourceUrl: 'https://example.invalid/cable'
});
write('olt', 'test-olt', {
  kind: 'olt', model: 'test-olt', label: 'Test OLT', pon: 'gpon', class: 'B+', budgetDb: 28,
  ports: 8, maxSplitRatio: 64, txPowerDbmMin: 3, txPowerDbmMax: 7,
  rxSensitivityDbm: -30, rxOverloadDbm: -8, sourceUrl: 'https://example.invalid/olt'
});
write('olt', 'test-olt-nolimit', {
  kind: 'olt', model: 'test-olt-nolimit', label: 'Test OLT (no limit)', pon: 'gpon', class: 'B+',
  budgetDb: 28, ports: 8, txPowerDbmMin: 3, txPowerDbmMax: 7,
  rxSensitivityDbm: -30, rxOverloadDbm: -8, sourceUrl: 'https://example.invalid/olt'
});
write('ont', 'test-ont', {
  kind: 'ont', model: 'test-ont', label: 'Test ONT', pon: 'gpon',
  txPowerDbmMin: 0.5, txPowerDbmMax: 5, rxSensitivityDbm: -27, rxOverloadDbm: -8,
  sourceUrl: 'https://example.invalid/ont'
});
write('splitter', 'big-1x128', {
  kind: 'splitter', model: 'big-1x128', label: '1:128 cassette', ratio: 128,
  splitLossDb: 21.07, excessLossDb: 2.73, sourceUrl: 'https://example.invalid/splitter'
});

const registry = parts.createRegistry(dir);

function design(oltModel) {
  return {
    olt: { model: oltModel },
    ont: { model: 'test-ont' },
    spans: [{ cable: 'test-cable', lengthM: 100 }],
    splitters: [{ model: 'big-1x128' }]
  };
}

function plant(oltModel) {
  return {
    nodes: [
      { id: 'n1', type: 'olt', model: oltModel },
      { id: 'sp', type: 'splitter', model: 'big-1x128' },
      { id: 'o1', type: 'ont', model: 'test-ont' }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'sp', cable: 'test-cable', lengthM: 100 },
      { id: 's2', from: 'sp', to: 'o1', cable: 'test-cable', lengthM: 20 }
    ]
  };
}

test('a published split limit still refuses a deeper cascade', function () {
  const result = budget.opticalBudget(design('test-olt'), registry);
  assert.strictEqual(result.verdict, 'fail', 'a 1:128 cascade on a 1:64 part is not ok');
  assert.ok(result.reasons.some(function (r) { return /1:128, beyond the OLT limit of 1:64/.test(r); }),
    'the reason names the cascade and the limit it crosses: ' + result.reasons.join('; '));
});

test('a budget refuses an OLT that publishes no split limit, by part and field', function () {
  // Before the fix this answered ok: undefined || 128 is 128, and 128 > 128 is false.
  throws(function () { budget.opticalBudget(design('test-olt-nolimit'), registry); },
    'maxSplitRatio', 'opticalBudget on a part with no split limit');
  throws(function () { budget.opticalBudget(design('test-olt-nolimit'), registry); },
    'parts/olt/test-olt-nolimit.json', 'the refusal names the file to fix');
});

test('a published split limit still appears in the capacity report', function () {
  const cap = network.capacity(plant('test-olt'), registry);
  assert.strictEqual(cap.maxSplitRatio, 64);
  assert.ok(cap.problems.some(function (p) { return /beyond the test-olt limit of 1:64/.test(p); }),
    'the cascade is refused against the published limit: ' + cap.problems.join('; '));
});

test('capacity names an OLT that publishes no split limit instead of reading no limit', function () {
  // Before the fix: maxCascade > undefined is false and ports * undefined is null, so the report had
  // no problem to show and maxSplitRatio vanished from the JSON.
  const cap = network.capacity(plant('test-olt-nolimit'), registry);
  assert.strictEqual(cap.maxSplitRatio, null, 'a limit nobody published is null, never a number');
  assert.ok(cap.problems.some(function (p) { return /publishes no maxSplitRatio/.test(p); }),
    'the report names the missing figure: ' + cap.problems.join('; '));
});

close(1, 1, 0, 'sanity');
done();
