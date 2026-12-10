'use strict';
// The 40 km far end sfp-1g-bx40-da needed: sfp-1g-bx40-u-1490, FS's 1310 nm tx / 1490 nm rx
// single-fibre module. Until this row existed the -DA's only catalogue partner was the 10 km
// sfp-1g-bx10-u, so an optic sold as 40 km could only ever close a 10 km route - the -DA note said so
// in as many words ("which no row here carries yet"). This suite pins the route the row buys, and
// derives every figure here rather than copying it out of the notes, so a row that drifts has to
// disagree with arithmetic.
//
// Figures are one vendor datasheet (FS SFP-GE-BX40 type A, "1000BASE-BX SFP 1310TX/1490RX 40km"):
// launch -3..+2 dBm, sensitivity -23 dBm, overload -3 dBm, centre wavelength 1260-1360 nm, 40 km.
// 1000BASE-BX40 is not an IEEE 802.3 class - 802.3ah defines the 10 km BX10 member - so this is a
// module datasheet, and a BX40 link is priced from the modules actually bought.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const budget = engine.budget;
const registry = engine.createRegistry();

function link(overrides) {
  return Object.assign({
    headEnd: { model: 'sfp-1g-bx40-da' },
    cpe: { model: 'sfp-1g-bx40-u-1490' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 40000 }],
    splices: 0,
    connectors: 2
  }, overrides || {});
}

test('the row is the mirror of the -DA on 1310/1490, at the FS sheet figures', function () {
  const u = registry.get('transceiver', 'sfp-1g-bx40-u-1490');
  const da = registry.get('transceiver', 'sfp-1g-bx40-da');
  assert.strictEqual(u.txWavelengthNm, 1310);
  assert.strictEqual(u.rxWavelengthNm, 1490);
  // Cross-handed with the -DA: its tx is this row's rx, and the reverse. That is the whole pair.
  assert.strictEqual(u.rxWavelengthNm, da.txWavelengthNm, 'hears the -DA');
  assert.strictEqual(u.txWavelengthNm, da.rxWavelengthNm, 'and the -DA hears this row');
  assert.strictEqual(u.wavelengthNm, undefined, 'a single-fibre row must not also publish wavelengthNm');
  close(u.txPowerDbmMin, -3, 0.001, 'FS launch floor');
  close(u.txPowerDbmMax, 2, 0.001, 'FS launch ceiling');
  close(u.rxSensitivityDbm, -23, 0.001, 'FS sensitivity');
  close(u.rxOverloadDbm, -3, 0.001, 'FS overload');
  assert.strictEqual(u.reachM, 40000);
  // 18 dB from the head end's floor into this receiver, and 22 dB the other way: -5 - (-23), -3 - (-25).
  close(da.txPowerDbmMin - u.rxSensitivityDbm, 18, 0.001, 'downstream width');
  close(u.txPowerDbmMin - da.rxSensitivityDbm, 22, 0.001, 'upstream width');
});

test('a 40 km route is now a route, not a 10 km plant', function () {
  const down = budget.pointToPoint(link(), registry);
  // 40 km x 0.22 = 8.80 dB + 2 x 0.30 = 9.40; 18 - 9.40 = 8.60 dB of headroom.
  assert.strictEqual(down.wavelength, '1490');
  close(down.odnLossDb, 9.4, 0.001, 'downstream ODN loss at 1490 nm');
  close(down.rxPowerDbm, -14.4, 0.001, 'downstream receive power');
  close(down.budgetDb, 18, 0.001, 'launch floor minus the far end sensitivity');
  close(down.headroomDb, 8.6, 0.001, 'downstream headroom');
  assert.strictEqual(down.verdict, 'ok');

  const up = budget.pointToPoint(link({ direction: 'up' }), registry);
  // 40 km x 0.35 = 14.00 dB + 0.60 = 14.60; 22 - 14.60 = 7.40 dB of headroom. The 1310 nm
  // direction binds, as on every BiDi pair in this catalogue.
  assert.strictEqual(up.wavelength, '1310');
  close(up.odnLossDb, 14.6, 0.001, 'upstream ODN loss at 1310 nm');
  close(up.rxPowerDbm, -17.6, 0.001, 'upstream receive power');
  close(up.budgetDb, 22, 0.001, 'launch floor minus the far end sensitivity');
  close(up.headroomDb, 7.4, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'ok');
});

test('the reach verdict is what stops the run, and it is the 40 km rung', function () {
  // The loss budget alone would allow (18 - 3 - 0.6) / 0.22 = 65.45 km downstream and
  // (22 - 3 - 0.6) / 0.35 = 52.57 km upstream, so no arithmetic failure is hiding the cap.
  const over = budget.pointToPoint(link({ spans: [{ cable: 'g652d-loose-12', lengthM: 41000 }] }), registry);
  // 41 km x 0.22 = 9.02 + 0.60 = 9.62; 18 - 9.62 = 8.38 dB - audible, still refused.
  close(over.headroomDb, 8.38, 0.001, 'headroom at 41 km');
  assert.strictEqual(over.verdict, 'fail');
  assert.ok(over.reasons.some(function (r) { return r.indexOf('the shorter optic reaches 40000 m') !== -1; }),
    over.reasons.join(' | '));
});

test('splices: 24 joints still ok at 40 km, 25 go marginal, neither fails', function () {
  // 9.40 + 24 x 0.10 = 11.80, 18 - 11.80 = 6.20; 14.60 + 2.40 = 17.00, 22 - 17.00 = 5.00.
  const s24 = budget.pointToPoint(link({ splices: 24 }), registry);
  close(s24.odnLossDb, 11.8, 0.001, 'downstream with 24 splices');
  close(s24.headroomDb, 6.2, 0.001, 'downstream headroom with 24 splices');
  assert.strictEqual(s24.verdict, 'ok');
  const s24up = budget.pointToPoint(link({ splices: 24, direction: 'up' }), registry);
  close(s24up.headroomDb, 5.0, 0.001, 'upstream headroom with 24 splices, exactly the ok floor');
  assert.strictEqual(s24up.verdict, 'ok');
  const s25up = budget.pointToPoint(link({ splices: 25, direction: 'up' }), registry);
  close(s25up.headroomDb, 4.9, 0.001, 'upstream headroom with 25 splices');
  assert.strictEqual(s25up.verdict, 'marginal', 'inside the margin, outside the ok band');
});

test('the -3 dBm overload is the trap the price floor hides on a short span', function () {
  const u = registry.get('transceiver', 'sfp-1g-bx40-u-1490');
  const da = registry.get('transceiver', 'sfp-1g-bx40-da');
  // The engine prices the launch floor: -5 - 0.60 = -5.60 dBm against a -3 dBm receiver, ok.
  const patch = budget.pointToPoint(link({ spans: [] }), registry);
  close(patch.rxPowerDbm, -5.6, 0.001, 'patch receive power on the floor');
  assert.strictEqual(patch.verdict, 'ok');
  // At the head end's ceiling, though, +3 - 0.60 = +2.40 dBm arrives 5.40 dB above this receiver's
  // -3 dBm saturation; the module needs about 6 dB of span loss before the pad comes out.
  close(da.txPowerDbmMax - u.rxOverloadDbm, 6, 0.001, 'loss needed at the launch ceiling');
  close(da.txPowerDbmMax - 0.6 - u.rxOverloadDbm, 5.4, 0.001, 'overload on a 0 m patch at the ceiling');
});

test('it mates only with a 1490 receiver, and reversed mounting is legal', function () {
  // The 1550 -U is a different product: refused by the sentence that names both windows.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx40-u' } }), registry);
  }, 'transmits at 1310 nm and hears at 1550 nm');
  // The -D launches on 1550, so neither window lines up either.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx40-d' } }), registry);
  }, 'transmits at 1550 nm and hears at 1310 nm');
  // Two 1490 transmitters cannot hear each other.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx40-da' } }), registry);
  }, 'the customer optic "sfp-1g-bx40-da" transmits at 1490 nm');
  // Mounted the other way round the pair is legal and each direction keeps its own window:
  // 40 km x 0.35 + 0.60 = 14.60, 22 - 14.60 = 7.40 downstream at 1310.
  const reversed = budget.pointToPoint(link({
    headEnd: { model: 'sfp-1g-bx40-u-1490' }, cpe: { model: 'sfp-1g-bx40-da' }
  }), registry);
  assert.strictEqual(reversed.wavelength, '1310');
  close(reversed.headroomDb, 7.4, 0.001, 'reversed mounting, downstream at 1310');
  assert.strictEqual(reversed.verdict, 'ok');
});

done();
