'use strict';
// The Nokia GPON SFP ONT pair (G-010S-Q and G-010S-A). The catalogue already sold two XGS-PON SFP
// ONTs (nokia-xs-010s-q, nokia-xs-010x-q) and one GPON SFU (nokia-g-010g-q), so a business ONT that
// plugs into a switch cage had no GPON row at all: a GPON plant could only end on a box on a wall.
// Both sheets are Nokia's own (CID210283 for the Q, CID201221 for the A) and print the SAME optical
// window, so these rows buy a form factor and a part number - not a decibel. The test holds them to
// that: the two rows must stay equal to each other, and each is held to Nokia's print.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

test('the Nokia GPON SFP pair publishes the window Nokia prints, not a class row', function () {
  // Data sheet, Optical: transmitter 0.5-4 dBm average output power; receiver -27.5 to -8 dBm
  // received optical power. G.984.2 class B+ ONU is +0.5..+5 dBm launch, -27 dBm sensitivity,
  // -8 dBm overload - so the vendor is 0.5 dB better on the receiver and 1 dB lower at the ceiling.
  for (const model of ['nokia-g-010s-q', 'nokia-g-010s-a']) {
    const ont = registry.get('ont', model);
    assert.strictEqual(ont.pon, 'gpon', model + ' is a GPON ONT');
    assert.strictEqual(ont.txPowerDbmMin, 0.5, model + ' launch floor is +0.5 dBm');
    assert.strictEqual(ont.txPowerDbmMax, 4, model + ' launch ceiling is +4 dBm');
    assert.strictEqual(ont.rxSensitivityDbm, -27.5, model + ' sensitivity is -27.5 dBm');
    assert.strictEqual(ont.rxOverloadDbm, -8, model + ' overload is -8 dBm');
    assert.strictEqual(ont.ports.ge, 1, model + ' declares the host Ethernet port');
    assert.ok(/^https:\/\/onestore\.nokia\.com\/asset\/f\//.test(ont.sourceUrl),
      model + ' cites Nokia: ' + ont.sourceUrl);
  }
  // One optic, two part numbers: the A adds NNI mode and a 12.5 mm body, the Q a WebGUI and
  // <1.6 W, and neither moves a decibel. If an edit ever splits the windows, one row is a phantom.
  const q = registry.get('ont', 'nokia-g-010s-q');
  const a = registry.get('ont', 'nokia-g-010s-a');
  for (const key of ['txPowerDbmMin', 'txPowerDbmMax', 'rxSensitivityDbm', 'rxOverloadDbm']) {
    assert.strictEqual(a[key], q[key], 'the A and the Q print the same ' + key);
  }
});

test('the SFP module is 0.5 dB worse than Nokia own desk ONT in both directions', function () {
  // Downstream, with the B+ OLT row (1.5 dBm launch floor): 1.5 - (-27.5) = 29.0 dB here,
  // 1.5 - (-28) = 29.5 dB on nokia-g-010g-q. Upstream: 0.5 - (-28) = 28.5 dB here,
  // 1 - (-28) = 29.0 dB on the desk row. A cage buys no optical margin.
  const olt = registry.get('olt', 'gpon-b-plus-16');
  const sfp = registry.get('ont', 'nokia-g-010s-q');
  const desk = registry.get('ont', 'nokia-g-010g-q');
  assert.strictEqual(olt.txPowerDbmMin - sfp.rxSensitivityDbm, 29, '1.5 - (-27.5) = 29.0 dB downstream');
  assert.strictEqual(olt.txPowerDbmMin - desk.rxSensitivityDbm, 29.5, '1.5 - (-28) = 29.5 dB on the desk ONT');
  assert.strictEqual(sfp.txPowerDbmMin - olt.rxSensitivityDbm, 28.5, '0.5 - (-28) = 28.5 dB upstream');
  assert.strictEqual(desk.txPowerDbmMin - olt.rxSensitivityDbm, 29, '1 - (-28) = 29.0 dB on the desk ONT');
});

test('a GPON SFP ONT cannot terminate an XGS-PON plant, by name', function () {
  assert.throws(function () {
    budget.opticalBudget({ olt: { model: 'xgs-pon-n2-16' }, ont: { model: 'nokia-g-010s-q' }, spans: [] }, registry);
  }, /the OLT is xgs-pon and the ONT is gpon - they cannot share a PON/);
});

test('1 km plus a 1:8 fits downstream but the launch window needs a 3 dB pad', function () {
  // 1.0 km x 0.22 dB/km = 0.22 dB, + a spliced 1:8 (10.5 dB) = 10.72 dB of ODN.
  // 1.5 dBm - 10.72 = -9.22 dBm; headroom -9.22 - (-27.5) = 18.28 dB; class 28 - 10.72 = 17.28 dB.
  // At the 5 dBm top of the OLT window: 5 - 10.72 = -5.72 dBm, 2.28 dB above the -8 dBm overload.
  const r = budget.opticalBudget({
    olt: { model: 'gpon-b-plus-16' }, ont: { model: 'nokia-g-010s-q' },
    wavelength: '1490', spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }], splices: 0,
    splitters: [{ model: 'plc-1x8-sca' }]
  }, registry);
  assert.strictEqual(r.odnLossDb, 10.72, '0.22 dB of fibre + 10.5 dB of splitter = 10.72 dB');
  assert.strictEqual(r.rxPowerDbm, -9.22, '1.5 dBm - 10.72 dB = -9.22 dBm at the receiver');
  assert.strictEqual(r.headroomDb, 18.28, '-9.22 - (-27.5) = 18.28 dB of headroom');
  assert.strictEqual(r.classHeadroomDb, 17.28, '28 dB class - 10.72 dB ODN = 17.28 dB left');
  assert.strictEqual(r.verdict, 'ok', 'a 10.72 dB ODN is audible and inside class B+');
  assert.ok(r.launchWindowPad && r.launchWindowPad.padDb === 3,
    'the top of the 5 dBm window asks for a 3 dB pad: ' + JSON.stringify(r.launchWindowPad));
  assert.ok(r.warnings.some(function (w) { return w.indexOf('overload point only at the bottom') !== -1; }),
    'the warning names the launch window: ' + r.warnings.join(' | '));
});

test('the upstream direction is the tighter one: 4 dBm into a -8 dBm overload', function () {
  // 1.0 km x 0.35 dB/km at 1310 nm = 0.35 dB, + 10.5 dB = 10.85 dB.
  // 0.5 dBm - 10.85 = -10.35 dBm; headroom -10.35 - (-28) = 17.65 dB; class 17.15 dB.
  // The ONT +4 dBm ceiling is 1.15 dB above the OLT -8 dBm overload, so the pad is 2 dB -
  // one decibel less than the same design on a desk ONT that launches at +5 dBm.
  const r = budget.opticalBudget({
    olt: { model: 'gpon-b-plus-16' }, ont: { model: 'nokia-g-010s-q' }, direction: 'up',
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }], splices: 0,
    splitters: [{ model: 'plc-1x8-sca' }]
  }, registry);
  assert.strictEqual(r.wavelength, '1310', 'upstream is budgeted at 1310 nm');
  assert.strictEqual(r.odnLossDb, 10.85, '0.35 dB of fibre + 10.5 dB of splitter = 10.85 dB');
  assert.strictEqual(r.rxPowerDbm, -10.35, '0.5 dBm - 10.85 dB = -10.35 dBm at the OLT receiver');
  assert.strictEqual(r.headroomDb, 17.65, '-10.35 - (-28) = 17.65 dB of headroom');
  assert.strictEqual(r.classHeadroomDb, 17.15, '28 dB class - 10.85 dB ODN = 17.15 dB left');
  assert.ok(r.launchWindowPad && r.launchWindowPad.padDb === 2,
    '4 dBm into -8 dBm asks for a 2 dB pad: ' + JSON.stringify(r.launchWindowPad));
});

done();
