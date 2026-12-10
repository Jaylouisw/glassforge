'use strict';
// The catalogue's 40 km single-fibre pair: sfp-1g-bx40-u / -d, the long-reach member of the family
// that shipped at 10 km in sfp-1g-bx10-u / -d. The numbers are derived here rather than copied from
// the rows' notes, so a row that drifts has to disagree with arithmetic.
//
// The figures themselves are one vendor datasheet (Cisco GLC-BX40-U-I / -D-I, Table 3): launch
// -5..+3 dBm, sensitivity -25 dBm, overload +3 dBm, 40 km. 1000BASE-BX40 is not an IEEE 802.3 class,
// so this suite tests the rows, not a class.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const budget = engine.budget;
const registry = engine.createRegistry();

function link(overrides) {
  return Object.assign({
    headEnd: { model: 'sfp-1g-bx40-u' },
    cpe: { model: 'sfp-1g-bx40-d' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 40000 }],
    splices: 0,
    connectors: 2
  }, overrides || {});
}

test('the pair is cross-handed on 1310/1550, not on the BX10 windows', function () {
  const u = registry.get('transceiver', 'sfp-1g-bx40-u');
  const d = registry.get('transceiver', 'sfp-1g-bx40-d');
  assert.strictEqual(u.txWavelengthNm, 1310);
  assert.strictEqual(u.rxWavelengthNm, 1550);
  assert.strictEqual(d.txWavelengthNm, 1550);
  assert.strictEqual(d.rxWavelengthNm, 1310);
  assert.strictEqual(u.wavelengthNm, undefined, 'a single-fibre row must not also publish wavelengthNm');
  close(u.txPowerDbmMin, -5, 0.001, 'datasheet launch floor');
  close(u.rxSensitivityDbm, -25, 0.001, 'datasheet sensitivity');
  // 20 dB arithmetic width, launch floor minus sensitivity: -5 - (-25) = 20.
  close(u.txPowerDbmMin - u.rxSensitivityDbm, 20, 0.001, 'the pair budget');
  // The declared reach is what stops a 40 km run, not the loss budget.
  assert.strictEqual(u.reachM, 40000);
  assert.strictEqual(d.reachM, 40000);
});

test('40 km is ok, and each direction is priced at its own window', function () {
  const down = budget.pointToPoint(link(), registry);
  // 40.0 km x 0.35 = 14.00 dB + 2 x 0.30 = 14.60; rx -5 - 14.60 = -19.60; headroom 20 - 14.60 = 5.40.
  assert.strictEqual(down.wavelength, '1310');
  close(down.odnLossDb, 14.6, 0.001, 'downstream ODN loss at 1310 nm');
  close(down.rxPowerDbm, -19.6, 0.001, 'downstream receive power');
  close(down.headroomDb, 5.4, 0.001, 'downstream headroom');
  close(down.budgetDb, 20, 0.001, 'launch floor minus sensitivity');
  assert.strictEqual(down.verdict, 'ok');

  const up = budget.pointToPoint(link({ direction: 'up' }), registry);
  // 40.0 km x 0.21 = 8.40 dB + 0.60 = 9.00; rx -5 - 9.00 = -14.00; headroom 20 - 9.00 = 11.00.
  assert.strictEqual(up.wavelength, '1550');
  close(up.odnLossDb, 9.0, 0.001, 'upstream ODN loss at 1550 nm');
  close(up.rxPowerDbm, -14.0, 0.001, 'upstream receive power');
  close(up.headroomDb, 11.0, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'ok');
});

test('the 1310 nm leg spends the margin: 24 splices is marginal, 25 fails', function () {
  // 14.00 fibre + 0.60 matings + 24 x 0.10 = 17.00; headroom 3.00 -> inside the margin, outside the
  // ok band (margin + 2). 25 splices is 17.10 and 2.90 -> fail.
  const s24 = budget.pointToPoint(link({ splices: 24 }), registry);
  close(s24.odnLossDb, 17.0, 0.001, 'ODN with 24 fusion splices');
  close(s24.headroomDb, 3.0, 0.001, 'headroom with 24 fusion splices');
  assert.strictEqual(s24.verdict, 'marginal');
  const s25 = budget.pointToPoint(link({ splices: 25 }), registry);
  close(s25.headroomDb, 2.9, 0.001, 'headroom with 25 fusion splices');
  assert.strictEqual(s25.verdict, 'fail');
});

test('the declared 40 km reach, not the loss budget, stops a 41 km run', function () {
  const r = budget.pointToPoint(link({ spans: [{ cable: 'g652d-loose-12', lengthM: 41000 }] }), registry);
  // 41.0 km x 0.35 = 14.35 + 0.60 = 14.95; headroom 5.05, still above the margin - the reach is the verdict.
  close(r.headroomDb, 5.05, 0.001, 'headroom at 41 km');
  assert.strictEqual(r.verdict, 'fail');
  assert.ok(r.reasons.some(function (x) { return x.indexOf('the shorter optic reaches 40000 m') !== -1; }),
    r.reasons.join(' | '));
});

test('a BX40 optic meets only the row that publishes the window it hears', function () {
  // Two -U optics launch the same way: refused by name, not merged into one window.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx40-u' } }), registry);
  }, 'the customer optic "sfp-1g-bx40-u" transmits at 1310 nm');
  // The BX10 -D launches on 1490 nm; this receiver publishes 1550, so the pair is refused - which is
  // why a -DA (1490 nm) far end needs its own row rather than a widened receive window on this one.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx10-d' } }), registry);
  }, 'a link needs each receiver on the other end');
});

test('the launch ceiling equals the receiver maximum, so a short patch needs no pad', function () {
  const patch = budget.pointToPoint(link({ spans: [], connectors: 2 }), registry);
  // -5 launch floor - 0.60 = -5.60 dBm against a +3 dBm overload: no attenuator.
  close(patch.rxPowerDbm, -5.6, 0.001, 'patch receive power');
  assert.strictEqual(patch.verdict, 'ok');
  assert.ok(!patch.attenuator || !patch.attenuator.padDb, 'no pad on a short patch: ' + JSON.stringify(patch.attenuator));
});

done();
