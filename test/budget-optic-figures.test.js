'use strict';
// An optic's figures are datasheet numbers, and one the budget cannot read deletes a verdict instead
// of refusing it.
//
// opticalBudget and pointToPoint read launch power, sensitivity, overload point, class budget and
// reach straight out of the part. createRegistry loads a spec that failed validateSpec - the server
// prints the catalogue problems and keeps serving - so a part file is user work the budget has to
// survive. Measured on this engine before the guard, with a copied catalogue:
//
//   ont.rxOverloadDbm missing      "ok", ok: true, on a 1 km estate whose 0.68 dBm receiver sits
//                                  8.68 dB past the overload point the part never published
//   ont.rxSensitivityDbm missing   headroomDb null and the receiver verdict gone
//   olt.budgetDb missing           classHeadroomDb null and the PON class verdict gone
//   olt.txPowerDbmMin missing      "receive power (launch undefined dBm ...) is beyond what this
//                                  budget can price" - an overflow sentence for a missing figure
//   transceiver.reachM missing     a 12 km route on a 10 km optic answered "ok" (pathLengthM > NaN)
//   a figure sent as a string      read as the number it looks like, and published back as a string
//
// The base designs below are healthy before the broken part is named, so the figure under test is the
// one that would have moved the verdict.
//
// GPON C+, 1.0 km of 12F at 1490 nm, one 1:8 cassette, two sc-apc connectors:
//   fibre 1.0 x 0.22 = 0.22; connectors 2 x 0.30 = 0.60; splitter 9.03 + 1.47 = 10.50 -> ODN 11.32 dB
//   launch 1.5 - 11.32 = -9.82 dBm; headroom -9.82 + 27 = 17.18; class 32 - 11.32 = 20.68
// The same plant with the cassette left out is the hot case: ODN 0.82 dB, -9.82 + 10.50 = 0.68 dBm,
// 8.68 dB above the ONT's -8 dBm overload point.
// active link, 12.0 km, two sc-apc:
//   fibre 12.0 x 0.22 = 2.64; connectors 0.60  ->  ODN 3.24 dB; launch -9 - 3.24 = -12.24 dBm;
//   headroom -12.24 + 20 = 7.76; the optical pair affords -9 - -20 = 11 dB, so 7.76 dB of class left;
//   and the route is 12000 m on a 10000 m optic -> fail on reach, which is the only reason
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, close, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-optic-figures-'));

function write(kind, model, spec) {
  const kindDir = path.join(dir, kind);
  fs.mkdirSync(kindDir, { recursive: true });
  fs.writeFileSync(path.join(kindDir, model + '.json'), JSON.stringify(spec, null, 2));
}

write('cable', 'test-cable', {
  kind: 'cable', model: 'test-cable', label: 'Test 12F', fiberCount: 12,
  attenuationDbPerKm: { '1310': 0.35, '1490': 0.22, '1550': 0.22 },
  sourceUrl: 'https://example.invalid/cable'
});
write('connector', 'sc-apc', {
  kind: 'connector', model: 'sc-apc', label: 'SC/APC', lossDb: 0.3,
  sourceUrl: 'https://example.invalid/connector'
});
write('splitter', 'plc-1x8', {
  kind: 'splitter', model: 'plc-1x8', label: 'PLC 1:8', ratio: 8,
  splitLossDb: 9.03, excessLossDb: 1.47, sourceUrl: 'https://example.invalid/splitter'
});

function olt(over) {
  return Object.assign({
    kind: 'olt', model: 'test-olt', label: 'Test OLT', pon: 'gpon', class: 'C+', budgetDb: 32,
    ports: 8, maxSplitRatio: 64, txPowerDbmMin: 1.5, txPowerDbmMax: 3,
    rxSensitivityDbm: -32, rxOverloadDbm: -8, sourceUrl: 'https://example.invalid/olt'
  }, over || {});
}
function ont(over) {
  return Object.assign({
    kind: 'ont', model: 'test-ont', label: 'Test ONT', pon: 'gpon',
    txPowerDbmMin: 0.5, txPowerDbmMax: 5, rxSensitivityDbm: -27, rxOverloadDbm: -8,
    sourceUrl: 'https://example.invalid/ont'
  }, over || {});
}
function xcvr(over) {
  return Object.assign({
    kind: 'transceiver', model: 'test-xcvr', label: 'Test SFP', speedMbps: 1000, wavelengthNm: 1310,
    reachM: 10000, txPowerDbmMin: -9, txPowerDbmMax: -3,
    rxSensitivityDbm: -20, rxOverloadDbm: -3, sourceUrl: 'https://example.invalid/xcvr'
  }, over || {});
}

write('olt', 'test-olt', olt());
write('olt', 'no-budget-olt', olt({ model: 'no-budget-olt', budgetDb: undefined }));
write('olt', 'no-floor-olt', olt({ model: 'no-floor-olt', txPowerDbmMin: undefined }));
write('ont', 'test-ont', ont());
write('ont', 'no-overload-ont', ont({ model: 'no-overload-ont', rxOverloadDbm: undefined }));
write('ont', 'no-sensitivity-ont', ont({ model: 'no-sensitivity-ont', rxSensitivityDbm: undefined }));
write('ont', 'string-sensitivity-ont', ont({ model: 'string-sensitivity-ont', rxSensitivityDbm: '-27' }));
write('transceiver', 'test-xcvr', xcvr());
write('transceiver', 'no-reach-xcvr', xcvr({ model: 'no-reach-xcvr', reachM: undefined }));
write('transceiver', 'no-overload-xcvr', xcvr({ model: 'no-overload-xcvr', rxOverloadDbm: undefined }));
write('transceiver', 'string-launch-xcvr', xcvr({ model: 'string-launch-xcvr', txPowerDbmMin: '-9' }));
write('transceiver', 'zero-reach-xcvr', xcvr({ model: 'zero-reach-xcvr', reachM: 0 }));

const registry = parts.createRegistry(dir);

function pon(oltModel, ontModel, splitter) {
  const design = {
    olt: { model: oltModel }, ont: { model: ontModel }, wavelength: '1490',
    spans: [{ cable: 'test-cable', lengthM: 1000 }], connectors: 2
  };
  if (splitter) design.splitters = [{ model: 'plc-1x8' }];
  return design;
}
function link(headModel, cpeModel) {
  return {
    headEnd: { model: headModel }, cpe: { model: cpeModel },
    spans: [{ cable: 'test-cable', lengthM: 12000 }], splices: 0, connectors: 2
  };
}
function messageOf(fn) {
  let message = null;
  try { fn(); } catch (err) { message = err.message; }
  if (message === null) throw new Error('the call did not throw');
  return message;
}

test('the healthy rows budget unchanged, so the guard refuses a figure and not a part', function () {
  const r = budget.opticalBudget(pon('test-olt', 'test-ont', true), registry);
  close(r.odnLossDb, 11.32, 0.001, 'ODN: 1.0 km x 0.22 + 2 x 0.30 + 10.50');
  close(r.rxPowerDbm, -9.82, 0.001, 'launch 1.5 - 11.32');
  close(r.headroomDb, 17.18, 0.001, '-9.82 + 27');
  close(r.classHeadroomDb, 20.68, 0.001, '32 - 11.32');
  assert.strictEqual(r.verdict, 'ok', JSON.stringify(r.reasons));
});

test('an ONT that publishes no overload point is refused, not answered ok', function () {
  // The control: the published part fails this estate, 8.68 dB past its overload point.
  const hot = budget.opticalBudget(pon('test-olt', 'test-ont'), registry);
  assert.strictEqual(hot.verdict, 'fail');
  assert.ok(hot.reasons.some(function (r) { return r.indexOf('above its overload point') !== -1; }),
    JSON.stringify(hot.reasons));
  // Before the guard the same estate, with the field deleted, was `ok`: rxPowerDbm > undefined is
  // false, so the overload check the part exists for was never asked.
  const message = messageOf(function () {
    budget.opticalBudget(pon('test-olt', 'no-overload-ont'), registry);
  });
  assert.ok(message.indexOf('rxOverloadDbm') !== -1, message);
  assert.ok(message.indexOf('no-overload-ont') !== -1, 'names the model: ' + message);
  assert.ok(message.indexOf('parts/ont/no-overload-ont.json') !== -1, 'names the file: ' + message);
});

test('an ONT that publishes no sensitivity is refused, not answered headroom null', function () {
  // Healthy plant (the cassette is in), one figure missing: before the guard this answered
  // headroomDb: null and the receiver verdict was simply not computed.
  const message = messageOf(function () {
    budget.opticalBudget(pon('test-olt', 'no-sensitivity-ont', true), registry);
  });
  assert.ok(message.indexOf('rxSensitivityDbm') !== -1, message);
  assert.ok(message.indexOf('parts/ont/no-sensitivity-ont.json') !== -1, message);
});

test('an OLT that publishes no class budget is refused, not answered classHeadroom null', function () {
  const message = messageOf(function () {
    budget.opticalBudget(pon('no-budget-olt', 'test-ont', true), registry);
  });
  assert.ok(message.indexOf('budgetDb') !== -1, message);
  assert.ok(message.indexOf('parts/olt/no-budget-olt.json') !== -1, message);
});

test('a missing launch floor names the part, not an overflow in the receive power', function () {
  // The old refusal was "receive power (launch undefined dBm ...) is beyond what this budget can
  // price: it computes to NaN" - a sentence about an overflow, naming neither model nor file.
  const message = messageOf(function () {
    budget.opticalBudget(pon('no-floor-olt', 'test-ont', true), registry);
  });
  assert.ok(message.indexOf('txPowerDbmMin') !== -1, message);
  assert.ok(message.indexOf('parts/olt/no-floor-olt.json') !== -1, message);
  assert.ok(message.indexOf('beyond what this budget can price') === -1,
    'a missing figure is not an overflow: ' + message);
});

test('a figure sent as a string is refused and quoted back', function () {
  const message = messageOf(function () {
    budget.opticalBudget(pon('test-olt', 'string-sensitivity-ont', true), registry);
  });
  assert.ok(message.indexOf('"-27"') !== -1,
    'the value is quoted, not read as the number it looks like: ' + message);
});

test('a 12 km route on a 10 km optic fails on reach, and stops failing when reachM is deleted', function () {
  // The control: the part is loadable and the reach verdict is the one that fires.
  const routed = budget.pointToPoint(link('test-xcvr', 'test-xcvr'), registry);
  assert.strictEqual(routed.verdict, 'fail');
  assert.ok(routed.reasons.some(function (r) { return r.indexOf('reaches 10000 m') !== -1; }),
    JSON.stringify(routed.reasons));
  // Before the guard: reachM missing -> Math.min(undefined, ...) is NaN -> pathLengthM > NaN is false,
  // so the answer was "ok" with reachM null on a 12 km route.
  const message = messageOf(function () {
    budget.pointToPoint(link('no-reach-xcvr', 'no-reach-xcvr'), registry);
  });
  assert.ok(message.indexOf('reachM') !== -1, message);
  assert.ok(message.indexOf('parts/transceiver/no-reach-xcvr.json') !== -1, message);
});

test('a transceiver with no overload point is refused', function () {
  const message = messageOf(function () {
    budget.pointToPoint(link('no-overload-xcvr', 'no-overload-xcvr'), registry);
  });
  assert.ok(message.indexOf('rxOverloadDbm') !== -1, message);
  assert.ok(message.indexOf('parts/transceiver/no-overload-xcvr.json') !== -1, message);
});

test('a transceiver launch sent as a string is refused', function () {
  const message = messageOf(function () {
    budget.pointToPoint(link('string-launch-xcvr', 'string-launch-xcvr'), registry);
  });
  assert.ok(message.indexOf('txPowerDbmMin') !== -1, message);
  assert.ok(message.indexOf('"-9"') !== -1, message);
});

test('a reach of zero is refused as a positive distance, not read as a limit', function () {
  const message = messageOf(function () {
    budget.pointToPoint(link('zero-reach-xcvr', 'zero-reach-xcvr'), registry);
  });
  assert.ok(message.indexOf('positive') !== -1, message);
  assert.ok(message.indexOf('reachM') !== -1, message);
});

test('the broken parts are loaded and the catalogue names them', function () {
  // The budget is the last place the figure is refused, which only matters because the registry
  // keeps serving a part that failed validation.
  assert.strictEqual(registry.validate().ok, false);
  assert.ok(registry.has('ont', 'no-overload-ont'));
  assert.ok(registry.has('transceiver', 'no-reach-xcvr'));
});

done();
