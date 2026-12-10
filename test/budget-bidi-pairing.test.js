'use strict';
// A single-fibre (BiDi) circuit is one strand with both directions on it: a BX10-U transmits 1310 and
// receives 1490, its partner does the reverse. `pointToPoint` compared the two rows' `wavelengthNm`
// for equality and refused every working pair with "the optics are on different wavelengths (1310 and
// 1490 nm) - they cannot hear each other" - a sentence that is false for the pair it refuses, and the
// only way past it was to declare the second row at the wrong window, which prices that direction's
// cable loss at a window the light never sees (gh#1006).
//
// The rule the engine now applies is "each optic transmits on the window the other receives on", with
// `wavelengthNm` still the duplex form (both answers are that number). The window the link is priced
// at is the *transmitting* optic's, so a BiDi pair pays 1310 nm downstream and 1490 nm upstream.
//
// figures, 2.0 km of test-cable, launch -9 dBm, sensitivity -20 dBm:
//   down 1310 nm: 2.0 x 0.35 = 0.70 dB; -9 - 0.70 + 20 = 10.30 dB headroom
//   up   1490 nm: 2.0 x 0.22 = 0.44 dB; -9 - 0.44 + 20 = 10.56 dB headroom
//   pair budget: -9 - -20 = 11 dB, so 10.30 and 10.56 dB of it are left
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, close, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');
const link = require('../engine/link');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-bidi-'));

function write(kind, model, spec) {
  const kindDir = path.join(dir, kind);
  fs.mkdirSync(kindDir, { recursive: true });
  fs.writeFileSync(path.join(kindDir, model + '.json'), JSON.stringify(spec, null, 2));
}

write('cable', 'test-cable', {
  kind: 'cable', model: 'test-cable', label: 'Test 12F', fiberCount: 12, drumM: 2000,
  attenuationDbPerKm: { '1310': 0.35, '1490': 0.22, '1550': 0.21 },
  sourceUrl: 'https://example.invalid/cable'
});

function optic(model, over) {
  return Object.assign({
    kind: 'transceiver', model: model, label: model, speedMbps: 1000, reachM: 10000,
    txPowerDbmMin: -9, txPowerDbmMax: -3, rxSensitivityDbm: -20, rxOverloadDbm: -3,
    sourceUrl: 'https://example.invalid/' + model
  }, over || {});
}

// A duplex row: one window, both directions. The form every optic in the catalogue uses today.
write('transceiver', 'duplex-1310', optic('duplex-1310', { wavelengthNm: 1310 }));
write('transceiver', 'duplex-1550', optic('duplex-1550', { wavelengthNm: 1550 }));
// A single-fibre pair. `bidi-d` deliberately publishes no `wavelengthNm`: the two windows are the row.
write('transceiver', 'bidi-u', optic('bidi-u', {
  wavelengthNm: 1310, txWavelengthNm: 1310, rxWavelengthNm: 1490
}));
write('transceiver', 'bidi-d', optic('bidi-d', {
  txWavelengthNm: 1490, rxWavelengthNm: 1310
}));
// A row that names a transmit window and no receive window, and one that names neither.
write('transceiver', 'tx-only', optic('tx-only', { txWavelengthNm: 1310 }));
write('transceiver', 'no-window', optic('no-window'));

// The parts a link leg buys: one 12F cable, the default closure, splice and connector rows, so a
// circuit can be drawn and billed on this fixture as well as budgeted.
write('splice', 'fusion', { kind: 'splice', model: 'fusion', label: 'Fusion splice', lossDb: 0.1,
  sourceUrl: 'https://example.invalid/splice' });
write('connector', 'sc-apc', { kind: 'connector', model: 'sc-apc', label: 'SC/APC', lossDb: 0.3,
  polish: 'apc', sourceUrl: 'https://example.invalid/connector' });
write('closure', 'mufa-inline-24', { kind: 'closure', model: 'mufa-inline-24', label: 'Inline 24',
  ports: 24, spliceCapacity: 24, type: 'mufa', sourceUrl: 'https://example.invalid/closure' });

const registry = parts.createRegistry(dir);
const problems = registry.validate().problems;

function design(over) {
  return Object.assign({
    headEnd: { model: 'bidi-u' },
    cpe: { model: 'bidi-d' },
    spans: [{ cable: 'test-cable', lengthM: 2000 }]
  }, over || {});
}
function run(over) {
  return budget.pointToPoint(design(over), registry);
}

test('a BiDi row states its two windows and needs no wavelengthNm', function () {
  function errorsFor(model) {
    const hit = problems.filter(function (p) { return p.model === model; })[0];
    return hit ? hit.errors : [];
  }
  assert.deepStrictEqual(errorsFor('bidi-d'), [], 'tx + rx alone is a complete transceiver row');
  assert.strictEqual(errorsFor('tx-only').length, 1);
  assert.ok(errorsFor('tx-only')[0].indexOf('rxWavelengthNm') === 0,
    'the missing receive window is named by field: ' + JSON.stringify(errorsFor('tx-only')));
  assert.strictEqual(errorsFor('no-window').length, 2, 'neither window is published: ' + JSON.stringify(problems));
  const u = registry.get('transceiver', 'bidi-u');
  assert.strictEqual(u.txWavelengthNm, 1310);
  assert.strictEqual(u.rxWavelengthNm, 1490);
  assert.strictEqual(registry.get('transceiver', 'bidi-d').wavelengthNm, undefined,
    'the fixture must prove a row validates on tx/rx alone');
});

test('a U at the head end pairs with a D at the customer end, downstream', function () {
  const r = run({});
  // 2.0 km x 0.35 = 0.70 dB at the window the head-end optic transmits on.
  close(r.odnLossDb, 0.70, 0.001, 'downstream fibre loss at 1310 nm');
  close(r.headroomDb, 10.30, 0.001, '-9 - 0.70 + 20');
  assert.strictEqual(r.wavelength, '1310');
  assert.strictEqual(r.verdict, 'ok');
});

test('the same pair upstream is priced at the customer optic window, 1490 nm', function () {
  const r = run({ direction: 'up' });
  // 2.0 km x 0.22 = 0.44 dB. Reading the head-end row's window in both directions would have quoted
  // 0.70 dB here - the loss of a window this direction does not transmit on.
  close(r.odnLossDb, 0.44, 0.001, 'upstream fibre loss at 1490 nm');
  close(r.headroomDb, 10.56, 0.001, '-9 - 0.44 + 20');
  assert.strictEqual(r.wavelength, '1490');
  assert.strictEqual(r.verdict, 'ok');
});

test('a duplex pair still pairs with itself and keeps its window', function () {
  const r = run({ headEnd: { model: 'duplex-1310' }, cpe: { model: 'duplex-1310' } });
  assert.strictEqual(r.wavelength, '1310');
  close(r.odnLossDb, 0.70, 0.001, 'the duplex default is still one window for both ends');
  assert.strictEqual(r.verdict, 'ok');
});

test('two optics that do not pair are refused by what each transmits and receives', function () {
  const err = throws(function () {
    run({ headEnd: { model: 'duplex-1310' }, cpe: { model: 'duplex-1550' } });
  }, 'do not pair');
  // The old sentence claimed the rows were "on different wavelengths" and so could not hear each
  // other; 1310 and 1550 do differ, but the reason is the pairing, not the difference.
  assert.ok(err.message.indexOf('different wavelengths') === -1, err.message);
  assert.ok(err.message.indexOf('duplex-1310 transmits 1310 nm and receives 1310 nm') !== -1, err.message);
  assert.ok(err.message.indexOf('duplex-1550 transmits 1550 nm and receives 1550 nm') !== -1, err.message);
});

test('a U facing a U is refused - the rows name the same window, and neither is listening', function () {
  // The pair a loose "the wavelengths differ" reading cannot catch: both rows advertise 1310 nm and
  // both transmit on it, so one transmitter faces the other's transmitter.
  throws(function () {
    run({ cpe: { model: 'bidi-u' } });
  }, 'do not pair');
});

test('the wavelength a link is budgeted at is the transmitting optic window, per direction', function () {
  throws(function () {
    run({ wavelength: '1490' });
  }, 'cannot be budgeted at');
  const up = run({ direction: 'up', wavelength: '1490' });
  assert.strictEqual(up.wavelength, '1490');
});

test('an optic with no window is refused by field and by file, not as an unpaired pair', function () {
  const err = throws(function () {
    run({ headEnd: { model: 'no-window' } });
  }, 'publishes no transmit window');
  assert.ok(err.message.indexOf('parts/transceiver/no-window.json') !== -1, err.message);
});

test('a link over one strand reports both directions at their own windows', function () {
  // The consumer that makes this a circuit: `link.design` budgets A->B and B->A over the same glass,
  // and passes no `wavelength` - so the per-direction default is what decides the cable loss each way.
  const r = link.design({
    sites: { a: { name: 'A', lat: 51.5, lon: -0.1 }, b: { name: 'B', lat: 51.52, lon: -0.1 } },
    optics: { a: 'bidi-u', b: 'bidi-d' },
    protection: 'single', cable: 'test-cable'
  }, registry);
  assert.strictEqual(r.ok, true, JSON.stringify(r.refusals || r.reasons));
  assert.strictEqual(r.legs.length, 1);
  assert.strictEqual(r.legs[0].budget.wavelength, '1310');
  assert.strictEqual(r.legs[0].upstream.wavelength, '1490');
  assert.strictEqual(r.legs[0].verdict, 'ok');
  assert.strictEqual(r.legs[0].upstreamVerdict, 'ok');
});

done();
