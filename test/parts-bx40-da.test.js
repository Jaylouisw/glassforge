'use strict';
// The catalogue's 40 km 1490 nm transmitter: sfp-1g-bx40-da, the alternative downstream Cisco sells
// beside sfp-1g-bx40-d, and the row the -U note asked for. The numbers are derived here rather than
// copied from the row's notes, so a row that drifts has to disagree with arithmetic.
//
// What this suite pins is the pairing rule's cost, not the part's headline reach: a row that transmits
// on 1490 nm mates only with an optic that states 1490 as its receive window, and in this catalogue
// that is the 10 km sfp-1g-bx10-u. So a -DA at the head end buys headroom; the plant is still 10 km.
//
// The figures are one vendor datasheet (Cisco GLC-BX40-DA-I, Table 3): launch -5..+3 dBm, sensitivity
// -25 dBm, overload +3 dBm, transmit 1480-1500 nm, receive 1260-1360 nm, 40 km. 1000BASE-BX40 is not
// an IEEE 802.3 class, so this suite tests the row, not a class.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const budget = engine.budget;
const registry = engine.createRegistry();

function link(overrides) {
  return Object.assign({
    headEnd: { model: 'sfp-1g-bx40-da' },
    cpe: { model: 'sfp-1g-bx10-u' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 10000 }],
    splices: 0,
    connectors: 2
  }, overrides || {});
}

test('the row is cross-handed on 1490/1310, the mirror of the -D', function () {
  const da = registry.get('transceiver', 'sfp-1g-bx40-da');
  const d = registry.get('transceiver', 'sfp-1g-bx40-d');
  assert.strictEqual(da.txWavelengthNm, 1490);
  assert.strictEqual(da.rxWavelengthNm, 1310);
  assert.strictEqual(da.wavelengthNm, undefined, 'a single-fibre row must not also publish wavelengthNm');
  // Same power figures as the -D, and only the transmit window differs: that is the whole part.
  close(da.txPowerDbmMin, d.txPowerDbmMin, 0.001, 'launch floor matches the -D');
  close(da.rxSensitivityDbm, d.rxSensitivityDbm, 0.001, 'sensitivity matches the -D');
  close(da.rxOverloadDbm, d.rxOverloadDbm, 0.001, 'overload matches the -D');
  assert.strictEqual(da.reachM, 40000);
  // Both hear on 1310: they are alternatives at the same end of a link, not partners for each
  // other, and only the transmit window tells them apart.
  assert.strictEqual(da.rxWavelengthNm, d.rxWavelengthNm, 'the -D and the -DA hear on the same window');
  assert.notStrictEqual(da.txWavelengthNm, d.txWavelengthNm, 'and they launch on different windows');
});

test('it mates with the 10 km -U, and each direction is priced at its own window', function () {
  const down = budget.pointToPoint(link(), registry);
  // 10.0 km x 0.22 = 2.20 dB + 2 x 0.30 = 2.80; the width is this row's -5 floor against the CPE's
  // -19.5 sensitivity = 14.5 dB, so headroom is 14.5 - 2.80 = 11.70.
  assert.strictEqual(down.wavelength, '1490');
  close(down.odnLossDb, 2.8, 0.001, 'downstream ODN loss at 1490 nm');
  close(down.rxPowerDbm, -7.8, 0.001, 'downstream receive power');
  close(down.budgetDb, 14.5, 0.001, 'launch floor minus the far end sensitivity');
  close(down.headroomDb, 11.7, 0.001, 'downstream headroom');
  assert.strictEqual(down.verdict, 'ok');

  const up = budget.pointToPoint(link({ direction: 'up' }), registry);
  // 10.0 km x 0.35 = 3.50 dB + 0.60 = 4.10; width is the -U's -9 floor against this row's -25
  // sensitivity = 16.0 dB, so headroom is 16.0 - 4.10 = 11.90.
  assert.strictEqual(up.wavelength, '1310');
  close(up.odnLossDb, 4.1, 0.001, 'upstream ODN loss at 1310 nm');
  close(up.rxPowerDbm, -13.1, 0.001, 'upstream receive power');
  close(up.budgetDb, 16.0, 0.001, 'launch floor minus the far end sensitivity');
  close(up.headroomDb, 11.9, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'ok');
});

test('the extra 30 km is headroom, not reach: the pair is still a 10 km plant', function () {
  // The same 10 km span on a BX10 pair: 10 x 0.35 + 0.6 = 4.10 and 10.5 - 4.10 = 6.40 down;
  // 10 x 0.22 + 0.6 = 2.80 and 10.5 - 2.80 = 7.70 up.
  const plainDown = budget.pointToPoint(link({
    headEnd: { model: 'sfp-1g-bx10-u' }, cpe: { model: 'sfp-1g-bx10-d' }
  }), registry);
  close(plainDown.headroomDb, 6.4, 0.001, 'bx10 pair downstream headroom');
  const plainUp = budget.pointToPoint(link({
    headEnd: { model: 'sfp-1g-bx10-u' }, cpe: { model: 'sfp-1g-bx10-d' }, direction: 'up'
  }), registry);
  close(plainUp.headroomDb, 7.7, 0.001, 'bx10 pair upstream headroom');

  // 5.3 dB more margin downstream, and no more route: at 11 km the reach verdict, not the budget,
  // is what fails. 11.0 x 0.22 + 0.6 = 3.02; 14.5 - 3.02 = 11.48.
  const over = budget.pointToPoint(link({ spans: [{ cable: 'g652d-loose-12', lengthM: 11000 }] }), registry);
  close(over.headroomDb, 11.48, 0.001, 'headroom at 11 km');
  assert.strictEqual(over.verdict, 'fail');
  assert.ok(over.reasons.some(function (r) { return r.indexOf('the shorter optic reaches 10000 m') !== -1; }),
    over.reasons.join(' | '));
  close(budget.pointToPoint(link(), registry).headroomDb - plainDown.headroomDb, 5.3, 0.001, 'downstream gain');
});

test('it mates only with an optic whose receive window is 1490', function () {
  // Two -DA optics launch the same way: refused by name, not merged into one window.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx40-da' } }), registry);
  }, 'the customer optic "sfp-1g-bx40-da" transmits at 1490 nm');
  // The -D is the same end's other alternative: it launches on 1550 and hears on 1310, so neither
  // window of this row lines up with it and the pair is refused by name.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx40-d' } }), registry);
  }, 'the customer optic "sfp-1g-bx40-d" transmits at 1550 nm and hears at 1310 nm');
  // The 40 km -U publishes 1550 as its receive window, so a 1490 launch is refused rather than
  // priced as a BX10 window: the pair cannot be sold on Cisco's printed 1480-1600 range alone.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx40-u' } }), registry);
  }, 'transmits at 1310 nm and hears at 1550 nm');
});
test('overload is where the launch ceiling sits, so a short patch needs no pad', function () {
  const patch = budget.pointToPoint(link({ spans: [], connectors: 2 }), registry);
  // -5 launch floor - 0.60 = -5.60 dBm against a +3 dBm receiver maximum: no attenuator.
  close(patch.rxPowerDbm, -5.6, 0.001, 'patch receive power');
  assert.strictEqual(patch.verdict, 'ok');
  assert.ok(!patch.attenuator || !patch.attenuator.padDb, 'no pad on a short patch: ' + JSON.stringify(patch.attenuator));
});

done();
