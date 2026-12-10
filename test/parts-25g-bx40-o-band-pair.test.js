'use strict';
// The 25G single-fibre rung above 10 km: sfp28-25g-bx40-u / -d (FS SFP28-25G-BX40, 1270 nm TX / 1310 nm RX).
// The 25G ladder held one rung - sfp28-25g-bx10-* at 10 km on 1270/1330 (Cisco) - so a 15-30 km 25G span on
// one strand had either an optic short of its span or a duplex four-lane build. Three things about this row are
// worth a test rather than a sentence:
//
//   1. The window pair is 1270/1310, not the 10 km rung's 1270/1330, so it mates with its own mirror only.
//   2. reachM is 30000 - the sheet's electrical table - while the part number and the PDF title say 40 km,
//      which is the FEC claim. A later "fix" to 40000 has to disagree with the sheet.
//   3. The budget, not the reach, is what the row runs out of first on the 1270 nm pass: the ok band ends at
//      26.4 km, the declared 30 km is marginal, and 40 km is outside the 18 dB the pair can afford.
//
// Figures are FS's two datasheets (one per direction, both fetched for this run); the arithmetic below is
// derived on the catalogue's own g652d-loose-12 so a row that drifts has to disagree with a number.
const { test, assert, close, throws, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');

const registry = new parts.Registry(parts.loadSpecs().specs);

function circuit(lengthM, extra) {
  return Object.assign({
    headEnd: { model: 'sfp28-25g-bx40-u' },
    cpe: { model: 'sfp28-25g-bx40-d' },
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splices: 0,
    connectors: 2
  }, extra || {});
}

test('the pair is cross-handed across 1270/1310 and each end cites the sheet it was read from', function () {
  const u = registry.get('transceiver', 'sfp28-25g-bx40-u');
  const d = registry.get('transceiver', 'sfp28-25g-bx40-d');
  assert.strictEqual(u.speedMbps, 25000);
  assert.strictEqual(u.txWavelengthNm, 1270);
  assert.strictEqual(u.rxWavelengthNm, 1310);
  assert.strictEqual(d.txWavelengthNm, 1310);
  assert.strictEqual(d.rxWavelengthNm, 1270);
  assert.strictEqual(u.wavelengthNm, undefined, 'a single-fibre row states two windows, never one');
  assert.strictEqual(d.wavelengthNm, undefined);
  // Datasheet figures, field for field: launch 0..+6 dBm, sensitivity -18, overload +2.
  assert.strictEqual(u.txPowerDbmMin, 0);
  assert.strictEqual(u.txPowerDbmMax, 6);
  assert.strictEqual(u.rxSensitivityDbm, -18);
  assert.strictEqual(u.rxOverloadDbm, 2);
  assert.strictEqual(d.rxSensitivityDbm, -18);
  // 18 dB of arithmetic width: 0 - (-18) = 18. There is no class limit and no FEC credit in that number.
  close(u.txPowerDbmMin - u.rxSensitivityDbm, 18, 0.001, 'launch floor minus sensitivity');
  close(d.txPowerDbmMin - d.rxSensitivityDbm, 18, 0.001, 'both ends are the same module shape');
  // The launch ceiling is 4 dB above overload: a short span is a pad, not a verdict about the route.
  assert.strictEqual(u.txPowerDbmMax - u.rxOverloadDbm, 4, 'ceiling 6 over overload 2');
  assert.notStrictEqual(u.sourceUrl, d.sourceUrl, 'each direction cites the sheet it was read from');
  assert.ok(u.sourceUrl.indexOf('1270tx1310rx') !== -1, 'the U sheet is the 1270 nm TX one');
  assert.ok(d.sourceUrl.indexOf('1310tx1270rx') !== -1, 'the D sheet is the mirror');
});

test('the reach is the sheet table 30 km, not the part number 40 km - the 40 is the FEC claim', function () {
  const u = registry.get('transceiver', 'sfp28-25g-bx40-u');
  // "Fiber Length L 30 KM" in the electrical table; "up to 30km without FEC / up to 40km with FEC" in the
  // features. The row takes the table, so 30 km is what the engine's reach check compares a route against.
  assert.strictEqual(u.reachM, 30000);
  assert.strictEqual(registry.get('transceiver', 'sfp28-25g-bx40-d').reachM, 30000);
  assert.ok(u.notes.indexOf('Fiber Length L 30 KM') !== -1, 'the note quotes the figure it read');
  assert.ok(u.notes.indexOf('BER 5e-5') !== -1, 'and says the -18 dBm sensitivity is a pre-FEC number');
});

test('the 25G single-fibre ladder now has a rung per span class, on two different window pairs', function () {
  const ten = registry.get('transceiver', 'sfp28-25g-bx10-u');
  const forty = registry.get('transceiver', 'sfp28-25g-bx40-u');
  assert.strictEqual(ten.speedMbps, 25000);
  assert.strictEqual(ten.reachM, 10000);
  assert.strictEqual(forty.reachM, 30000);
  // The 10 km Cisco rung is 1270/1330 and this one is 1270/1310: same launch window, different partner.
  assert.strictEqual(ten.rxWavelengthNm, 1330);
  assert.strictEqual(forty.rxWavelengthNm, 1310);
});

test('25 km is ok and the ok band ends at 26.4 km, well inside the declared reach', function () {
  const twentyFive = budget.pointToPoint(circuit(25000), registry);
  // 25.0 km x 0.47 = 11.75 + 2 x 0.30 = 12.35; rx 0 - 12.35 = -12.35; headroom 18 - 12.35 = 5.65.
  assert.strictEqual(twentyFive.wavelength, '1270');
  close(twentyFive.odnLossDb, 12.35, 0.001, '25 km ODN loss at 1270 nm');
  close(twentyFive.rxPowerDbm, -12.35, 0.001, 'receive power');
  close(twentyFive.headroomDb, 5.65, 0.001, 'headroom');
  assert.strictEqual(twentyFive.verdict, 'ok');

  // 26.4 km x 0.47 = 12.408 + 0.60 = 13.008; headroom 4.99 - under the 5 dB ok band, over the 3 dB margin.
  const boundary = budget.pointToPoint(circuit(26400), registry);
  close(boundary.odnLossDb, 13.008, 0.001, '26.4 km ODN loss');
  close(boundary.headroomDb, 4.99, 0.001, 'the ok band ends here');
  assert.strictEqual(boundary.verdict, 'marginal');
});

test('the declared 30 km reads marginal on the 1270 pass, and the D end is the comfortable one', function () {
  const down = budget.pointToPoint(circuit(30000), registry);
  // 30.0 km x 0.47 = 14.10 + 0.60 = 14.70; rx -14.70; headroom 3.30 - the margin holds, the ok band does not.
  close(down.odnLossDb, 14.70, 0.001, 'downstream ODN loss at 1270 nm');
  close(down.rxPowerDbm, -14.70, 0.001, 'downstream receive power');
  close(down.headroomDb, 3.30, 0.001, 'downstream headroom');
  assert.strictEqual(down.verdict, 'marginal');

  const up = budget.pointToPoint(circuit(30000, { direction: 'up' }), registry);
  // 30.0 km x 0.35 = 10.50 + 0.60 = 11.10; headroom 18 - 11.10 = 6.90 - ok, because 1310 nm glass is cheaper.
  assert.strictEqual(up.wavelength, '1310');
  close(up.odnLossDb, 11.10, 0.001, 'upstream ODN loss at 1310 nm');
  close(up.headroomDb, 6.90, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'ok');
  // The two passes differ by 30 km x 0.12 dB/km = 3.60 dB, so the circuit is planned on the 1270 nm pass.
  close(down.odnLossDb - up.odnLossDb, 3.60, 0.001, 'window gap over 30 km');
});

test('40 km is outside both the 18 dB budget and the 30 km reach, and the reasons say which', function () {
  const down = budget.pointToPoint(circuit(40000), registry);
  // 40.0 km x 0.47 = 18.80 + 0.60 = 19.40; rx -19.40; headroom 18 - 19.40 = -1.40.
  close(down.odnLossDb, 19.40, 0.001, 'downstream ODN loss');
  close(down.rxPowerDbm, -19.40, 0.001, 'downstream receive power');
  close(down.headroomDb, -1.40, 0.001, 'downstream headroom');
  assert.strictEqual(down.verdict, 'fail');
  assert.ok(down.reasons.some(function (r) { return r.indexOf('exceeds the 18 dB this optic pair can afford') !== -1; }),
    'the pair budget is named: ' + JSON.stringify(down.reasons));
  assert.ok(down.reasons.some(function (r) { return r.indexOf('reaches 30000 m') !== -1; }),
    'so is the 30 km reach: ' + JSON.stringify(down.reasons));

  // The mirror pass is inside the budget at 40 km (14.60 dB) and still refused - by the reach alone.
  const up = budget.pointToPoint(circuit(40000, { direction: 'up' }), registry);
  // 40.0 km x 0.35 = 14.00 + 0.60 = 14.60; headroom 18 - 14.60 = 3.40.
  close(up.odnLossDb, 14.60, 0.001, 'upstream ODN loss');
  close(up.headroomDb, 3.40, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'fail');
  assert.ok(up.reasons.some(function (r) { return r.indexOf('reaches 30000 m') !== -1; }),
    'the reach is a reason on this pass: ' + JSON.stringify(up.reasons));
  assert.ok(!up.reasons.some(function (r) { return r.indexOf('exceeds the 18 dB') !== -1; }),
    'and the budget is not: ' + JSON.stringify(up.reasons));
});

test('a short span is a pad: the launch ceiling is 3.17 dB over overload at 500 m', function () {
  const down = budget.pointToPoint(circuit(500), registry);
  // 0.5 km x 0.47 = 0.235 + 2 x 0.30 = 0.835; the engine prints the receive power to 0.01 dB, so -0.83.
  close(down.odnLossDb, 0.835, 0.001, '500 m ODN loss');
  close(down.rxPowerDbm, -0.835, 0.006, 'receive power at the 0 dBm floor launch');
  assert.strictEqual(down.verdict, 'ok', 'plenty of headroom over 500 m');
  assert.ok(down.launchWindowPad, 'the +6 dBm ceiling still overloads the far end');
  // 6.0 dBm launch - 0.835 dB of ODN - 2.0 dBm overload = 3.165 dB over, printed as 3.17.
  close(down.launchWindowPad.overDb, 3.165, 0.006, 'how far over overload at the top of the window');
  assert.strictEqual(down.launchWindowPad.padDb, 4, 'a pad is a whole number of dB you can buy');
  assert.ok(down.warnings.some(function (w) { return w.indexOf('inline pad') !== -1; }),
    'the warning names the pad: ' + JSON.stringify(down.warnings));
  assert.strictEqual(down.attenuator, null, 'no pad at the floor launch: this is the top-of-window case');
});

test('pairing is by window: the FS U mates with its own D and with nothing on 1330', function () {
  const pairRefusal = 'a link needs each receiver on the other end\'s transmit window';
  // The Cisco 25G rung is 1270/1330 - the same launch window, so the refusal has to be about the receive.
  throws(function () {
    budget.pointToPoint(circuit(1000, { cpe: { model: 'sfp28-25g-bx10-u' } }), registry);
  }, pairRefusal, 'the FS U against the Cisco U');
  throws(function () {
    budget.pointToPoint(circuit(1000, { cpe: { model: 'sfp28-25g-bx40-u' } }), registry);
  }, pairRefusal, 'U against U');
  throws(function () {
    budget.pointToPoint(circuit(1000, { headEnd: { model: 'sfp28-25g-bx40-d' }, cpe: { model: 'sfp28-25g-bx40-d' } }), registry);
  }, pairRefusal, 'D against D');
  // A 10G optic on the other end never reaches the window test: the rates disagree first.
  throws(function () {
    budget.pointToPoint(circuit(1000, { cpe: { model: 'sfp-plus-10g-bx40-d' } }), registry);
  }, 'different rates', 'a 10G end on a 25G link');
});

test('the pair budgets on the catalogue O-band and still refuses G.657.B3 by name', function () {
  // The U end launches at 1270 nm, where the O-band rows publish 0.47 dB/km since gh#1041 - so this row
  // budgets on a catalogue cable instead of needing a fixture. G.657.B3 is a class that table does not name.
  const err = throws(function () {
    budget.pointToPoint(circuit(20000, { spans: [{ cable: 'g657b3-drop-1', lengthM: 20000 }] }), registry);
  }, 'publishes no attenuation at 1270 nm', 'a 1270 nm circuit on a cable with no O-band figure');
  assert.ok(err.message.indexOf('1310, 1490, 1550') !== -1, 'the refusal names what the cable does publish: ' + err.message);
});

done();
