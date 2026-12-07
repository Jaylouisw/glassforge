'use strict';
// A splitter's insertion loss is its split plus its excess loss, and both are figures the part
// publishes. The budget read a missing `excessLossDb` as 0 dB, which is the one thing SPEC §8 and the
// standing rule forbid - "a missing figure stays missing", the rule `cableAttenuation` keeps for a
// cable that publishes no attenuation at the wavelength asked for.
//
// It matters because a part file is user work: adding a part is dropping `parts/<kind>/<model>.json`,
// and `server/index.js` prints the catalogue problems and *keeps serving* (`createRegistry` loads a
// spec that failed validation, so the registry can answer the model). A 1:8 cassette that omits its
// excess was therefore priced at the ideal 9.03 dB instead of the 10.50 dB a PLC 1:8 is, and the
// budget said nothing: 1.47 dB of loss gone, the same order as a whole connector pair, on a figure
// that decides both verdicts.
//
// Measured on the catalogue's `plc-1x8-sca` (GPON C+, 1 km of G.652.D 12F, two connectors) with its
// `excessLossDb` deleted: ODN 9.85 dB and `verdict: "fail"` - -6.85 dBm on an ONT whose overload is
// -8 dBm - with a 6 dB pad recommended. The same plant with the real 10.50 dB part reads ODN 11.32 dB,
// -8.32 dBm (inside the overload point), verdict `ok` and no attenuator, so the invented figure failed
// a healthy design and told the crew to buy a pad it does not need. A splitter that states its excess
// is the only one the budget will price now.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, close, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-splitter-figure-'));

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
  kind: 'olt', model: 'test-olt', label: 'Test OLT', pon: 'gpon', class: 'C+', budgetDb: 32,
  ports: 8, maxSplitRatio: 64, txPowerDbmMin: 3, txPowerDbmMax: 7,
  rxSensitivityDbm: -30, rxOverloadDbm: -8, sourceUrl: 'https://example.invalid/olt'
});
write('ont', 'test-ont', {
  kind: 'ont', model: 'test-ont', label: 'Test ONT', pon: 'gpon',
  txPowerDbmMin: 0.5, txPowerDbmMax: 5, rxSensitivityDbm: -27, rxOverloadDbm: -8,
  sourceUrl: 'https://example.invalid/ont'
});
write('splitter', 'good-1x8', {
  kind: 'splitter', model: 'good-1x8', label: 'Good 1:8', ratio: 8,
  splitLossDb: 9.03, excessLossDb: 1.47, sourceUrl: 'https://example.invalid/splitter'
});
write('splitter', 'ideal-only-1x8', {
  kind: 'splitter', model: 'ideal-only-1x8', label: 'Ideal-only 1:8', ratio: 8,
  excessLossDb: 1.47, sourceUrl: 'https://example.invalid/splitter'
});
write('splitter', 'no-excess-1x8', {
  kind: 'splitter', model: 'no-excess-1x8', label: 'No excess 1:8', ratio: 8,
  splitLossDb: 9.03, sourceUrl: 'https://example.invalid/splitter'
});
write('splitter', 'no-ratio-1x8', {
  kind: 'splitter', model: 'no-ratio-1x8', label: 'No-ratio 1:8',
  excessLossDb: 1.47, sourceUrl: 'https://example.invalid/splitter'
});

const registry = parts.createRegistry(dir);

function design(model) {
  return {
    olt: { model: 'test-olt' },
    ont: { model: 'test-ont' },
    wavelength: '1490',
    spans: [{ cable: 'test-cable', lengthM: 1000 }],
    splitters: [{ model: model }]
  };
}

test('the bad part is loaded, and the catalogue says so', function () {
  assert.strictEqual(registry.validate().ok, false, 'the catalogue with no-excess-1x8 should report problems');
  assert.ok(registry.has('splitter', 'no-excess-1x8'), 'the invalid splitter is in the registry');
  assert.ok(registry.validate().problems.some(function (p) {
    return p.model === 'no-excess-1x8';
  }), 'the problem names no-excess-1x8');
});

test('a splitter that states split and excess is priced at their sum', function () {
  const result = budget.opticalBudget(design('good-1x8'), registry);
  close(result.odnLossDb, 10.72, 0.001, 'ODN with a 10.50 dB splitter');
  const row = result.breakdown.filter(function (b) { return b.kind === 'splitter'; })[0];
  close(row.db, 10.5, 0.001, 'the splitter row is 10.50 dB');
});

test('a part that omits splitLossDb is priced at 10*log10(ratio) plus its excess', function () {
  const result = budget.opticalBudget(design('ideal-only-1x8'), registry);
  close(result.odnLossDb, 10.72, 0.001, 'ODN with the ideal split plus the stated excess');
});

test('a splitter that publishes no excess loss is refused, not priced at 0 dB', function () {
  const err = throws(function () { budget.opticalBudget(design('no-excess-1x8'), registry); },
    'no-excess-1x8', 'a splitter with no excess loss');
  assert.ok(String(err.message).indexOf('excessLossDb') !== -1,
    'the refusal names the field the part is missing, got: ' + err.message);
});

test('a splitter with no split loss and no usable ratio is refused by name', function () {
  const err = throws(function () { budget.opticalBudget(design('no-ratio-1x8'), registry); },
    'no-ratio-1x8', 'a splitter with no split figure at all');
  assert.ok(String(err.message).indexOf('ratio') !== -1,
    'the refusal names the ratio it cannot compute from, got: ' + err.message);
});

fs.rmSync(dir, { recursive: true, force: true });
done();
