'use strict';
// A figure a verdict is computed from is the part's to publish, and a part without it cannot be
// judged. The budget read the missing one as arithmetic that happened to answer: on the active path a
// transceiver with no `reachM` made `Math.min(undefined, 10000)` NaN, and `pathLengthM > NaN` is false,
// so the reach verdict disappeared - measured on this engine, a 25 km route on a 10 km optic answered
// `verdict: "ok"`, `reachM: NaN` (null on the wire) and no reason at all; the same optic with its
// reach stated is `fail`, "the route is 25000 m but the shorter optic reaches 10000 m". A transceiver
// with no `rxSensitivityDbm` left `headroomDb` NaN, and `NaN < marginDb` is false, so a receiver whose
// sensitivity nobody stated passed the headroom test: `verdict: "ok"`, `headroomDb: null` on the wire.
//
// A part file is user work - adding a part is dropping `parts/<kind>/<model>.json`, and the server
// prints the catalogue problems and keeps serving (`createRegistry` loads a spec that failed
// validation) - so the budget is the last place the figure can be refused, exactly as it refuses a
// cable that publishes no attenuation at the wavelength asked for and a splitter with no excess loss
// (test/budget-splitter-part-figure.test.js). SPEC section 8: a missing figure stays missing, never
// zero and never "no limit".
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, close, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-missing-figure-'));

function write(kind, model, spec) {
  const kindDir = path.join(dir, kind);
  fs.mkdirSync(kindDir, { recursive: true });
  fs.writeFileSync(path.join(kindDir, model + '.json'), JSON.stringify(spec, null, 2));
}

write('cable', 'test-cable', {
  kind: 'cable', model: 'test-cable', label: 'Test 12F', fiberCount: 12,
  attenuationDbPerKm: { '1310': 0.2, '1490': 0.2 }, sourceUrl: 'https://example.invalid/cable'
});
function optic(model, extra) {
  return Object.assign({
    kind: 'transceiver', model: model, label: model, speedMbps: 10000, wavelengthNm: 1310,
    reachM: 10000, txPowerDbmMin: -6, txPowerDbmMax: -1, rxSensitivityDbm: -20, rxOverloadDbm: 0.5,
    sourceUrl: 'https://example.invalid/optic'
  }, extra || {});
}
write('transceiver', 'good-lr', optic('good-lr'));
write('transceiver', 'no-reach', optic('no-reach', { reachM: undefined }));
write('transceiver', 'no-sens', optic('no-sens', { rxSensitivityDbm: undefined }));
write('transceiver', 'no-overload', optic('no-overload', { rxOverloadDbm: undefined }));
write('transceiver', 'no-tx-max', optic('no-tx-max', { txPowerDbmMax: undefined }));
function root(model, extra) {
  return Object.assign({
    kind: 'olt', model: model, label: model, pon: 'gpon', class: 'C+', budgetDb: 32,
    ports: 8, maxSplitRatio: 64, txPowerDbmMin: 3, txPowerDbmMax: 7,
    rxSensitivityDbm: -30, rxOverloadDbm: -8, sourceUrl: 'https://example.invalid/olt'
  }, extra || {});
}
write('olt', 'good-olt', root('good-olt'));
write('olt', 'no-class', root('no-class', { budgetDb: undefined, class: undefined }));
write('ont', 'good-ont', {
  kind: 'ont', model: 'good-ont', label: 'good-ont', pon: 'gpon',
  txPowerDbmMin: 0.5, txPowerDbmMax: 5, rxSensitivityDbm: -27, rxOverloadDbm: -8,
  sourceUrl: 'https://example.invalid/ont'
});
write('ont', 'no-ont-sens', {
  kind: 'ont', model: 'no-ont-sens', label: 'no-ont-sens', pon: 'gpon',
  txPowerDbmMin: 0.5, txPowerDbmMax: 5, rxOverloadDbm: -8,
  sourceUrl: 'https://example.invalid/ont'
});

const registry = parts.createRegistry(dir);

function link(headEnd, cpe, lengthM) {
  return {
    headEnd: { model: headEnd }, cpe: { model: cpe }, connectors: 0,
    spans: [{ cable: 'test-cable', lengthM: lengthM }]
  };
}
function pon(olt, ont, lengthM) {
  return {
    olt: { model: olt }, ont: { model: ont }, connectors: 0,
    spans: [{ cable: 'test-cable', lengthM: lengthM }]
  };
}

test('the catalogue reports every part this suite breaks', function () {
  const verdict = registry.validate();
  assert.strictEqual(verdict.ok, false, 'a catalogue with these parts should report problems');
  const named = function (model) {
    return verdict.problems.some(function (p) { return p.model === model; });
  };
  ['no-reach', 'no-sens', 'no-overload', 'no-tx-max', 'no-class', 'no-ont-sens'].forEach(function (model) {
    assert.ok(named(model), 'the catalogue should name ' + model + ' as unvalidated');
  });
  // And the registry still serves them, which is why the budget has to refuse them: the server prints
  // the problems and keeps answering.
  assert.ok(registry.has('transceiver', 'no-reach'), 'an unvalidated part is still loadable');
});

test('a complete pair on a route inside its reach is ok', function () {
  const result = budget.pointToPoint(link('good-lr', 'good-lr', 5000), registry);
  assert.strictEqual(result.verdict, 'ok', 'a 5 km route on 10 km optics lights');
  close(result.headroomDb, 13, 0.01, '-6 dBm launch - 1 dB fibre (5 km x 0.2) + 20 dB sensitivity');
  close(result.reachM, 10000, 0.001, 'the shorter optic reach');
});

test('the same complete pair fails a 25 km route on reach alone', function () {
  const result = budget.pointToPoint(link('good-lr', 'good-lr', 25000), registry);
  // 25 km x 0.2 = 5 dB, headroom 9 dB: the loss verdicts pass, so reach is the only fault in play.
  assert.strictEqual(result.verdict, 'fail', '25 km on a 10 km optic is a failure');
  assert.ok(result.reasons.some(function (r) { return r.indexOf('reaches 10000 m') !== -1; }),
    'the reach sentence names the figure, got: ' + JSON.stringify(result.reasons));
});

test('an optic that publishes no reach is refused, not judged to reach anything', function () {
  const err = throws(function () { budget.pointToPoint(link('no-reach', 'good-lr', 25000), registry); },
    'no-reach', 'a transceiver with no reachM');
  assert.ok(String(err.message).indexOf('reachM') !== -1,
    'the refusal names the field the part is missing, got: ' + err.message);
});

test('an optic that publishes no receiver sensitivity is refused', function () {
  const err = throws(function () { budget.pointToPoint(link('good-lr', 'no-sens', 5000), registry); },
    'no-sens', 'a receiver whose sensitivity nobody stated');
  assert.ok(String(err.message).indexOf('rxSensitivityDbm') !== -1,
    'the refusal names the field, got: ' + err.message);
});

test('an optic that publishes no overload point is refused', function () {
  const err = throws(function () { budget.pointToPoint(link('good-lr', 'no-overload', 5000), registry); },
    'no-overload', 'a receiver with no overload point');
  assert.ok(String(err.message).indexOf('rxOverloadDbm') !== -1,
    'the refusal names the field, got: ' + err.message);
});

test('an optic that publishes no top-of-window launch is refused', function () {
  // The pad is sized at the strongest launch the transmitter can present, so the ceiling is a figure
  // the answer is computed from, not a display field.
  const err = throws(function () { budget.pointToPoint(link('no-tx-max', 'good-lr', 5000), registry); },
    'no-tx-max', 'a transmitter with no top of its launch window');
  assert.ok(String(err.message).indexOf('txPowerDbmMax') !== -1,
    'the refusal names the field, got: ' + err.message);
});

test('a PON root that publishes no class budget is refused', function () {
  const err = throws(function () { budget.opticalBudget(pon('no-class', 'good-ont', 1000), registry); },
    'no-class', 'an OLT with no class budget');
  assert.ok(String(err.message).indexOf('budgetDb') !== -1,
    'the refusal names the field, got: ' + err.message);
});

test('an ONT that publishes no receiver sensitivity is refused', function () {
  const err = throws(function () { budget.opticalBudget(pon('good-olt', 'no-ont-sens', 1000), registry); },
    'no-ont-sens', 'an ONT whose sensitivity nobody stated');
  assert.ok(String(err.message).indexOf('rxSensitivityDbm') !== -1,
    'the refusal names the field, got: ' + err.message);
});

test('a complete PON on the same parts still budgets', function () {
  // 60 km x 0.2 = 12 dB, so the +3 dBm launch lands at -9 dBm - under the ONT's -8 dBm overload
  // point - with 18 dB of headroom and 20 dB of C+ class budget left: a clean 'ok'.
  const result = budget.opticalBudget(pon('good-olt', 'good-ont', 60000), registry);
  assert.strictEqual(result.verdict, 'ok', '60 km of 0.2 dB/km cable through a C+ root lights');
  close(result.odnLossDb, 12, 0.001, '60 km x 0.2 dB/km, no splices or connectors');
});

fs.rmSync(dir, { recursive: true, force: true });
done();
