'use strict';
// The catalogue's 80 km single-fibre pair: sfp-1g-bx80-u / -d, the rung sfp-1g-bx40-d's note already
// promised ("a regenerator or the BX80 pair") and that the catalogue did not hold. The numbers are
// derived here rather than copied from the rows' notes, so a row that drifts has to disagree with
// arithmetic.
//
// The figures are one vendor data sheet (FS SFP-GE-BX80, types A and B): launch -2..+3 dBm, sensitivity
// -24 dBm, overload -3 dBm, 80 km. 1000BASE-BX80 is not an IEEE 802.3 class, so this suite tests the
// rows, not a class. The windows are 1490/1550 rather than the Cisco BX80's 1490/1570 because 1570 nm
// is not a key this catalogue's cables publish, so a 1570 nm launch cannot be priced at all.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const budget = engine.budget;
const registry = engine.createRegistry();

function link(overrides) {
  return Object.assign({
    headEnd: { model: 'sfp-1g-bx80-u' },
    cpe: { model: 'sfp-1g-bx80-d' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 80000 }],
    splices: 0,
    connectors: 2
  }, overrides || {});
}

test('the pair is cross-handed on 1490/1550, not on the BX10 or BX40 windows', function () {
  const u = registry.get('transceiver', 'sfp-1g-bx80-u');
  const d = registry.get('transceiver', 'sfp-1g-bx80-d');
  assert.strictEqual(u.txWavelengthNm, 1490);
  assert.strictEqual(u.rxWavelengthNm, 1550);
  assert.strictEqual(d.txWavelengthNm, 1550);
  assert.strictEqual(d.rxWavelengthNm, 1490);
  // Two shapes for one fact is refused by the validator, so a row carrying both cannot be shipped.
  assert.strictEqual(u.wavelengthNm, undefined, 'a single-fibre row must not also publish wavelengthNm');
  assert.strictEqual(d.wavelengthNm, undefined, 'a single-fibre row must not also publish wavelengthNm');
  // Data sheet: launch -2..+3, sensitivity -24, overload -3 - a 22 dB arithmetic width.
  close(u.txPowerDbmMin, -2, 0.001, 'data sheet launch floor');
  close(u.txPowerDbmMax, 3, 0.001, 'data sheet launch ceiling');
  close(u.rxSensitivityDbm, -24, 0.001, 'data sheet sensitivity');
  close(u.rxOverloadDbm, -3, 0.001, 'data sheet overload');
  close(u.txPowerDbmMin - u.rxSensitivityDbm, 22, 0.001, 'the pair budget');
  assert.strictEqual(u.reachM, 80000);
  assert.strictEqual(d.reachM, 80000);
});

test('80 km is marginal in both directions, each priced at its own window', function () {
  const down = budget.pointToPoint(link(), registry);
  // 80.0 km x 0.22 = 17.60 dB + 2 x 0.30 = 18.20; rx -2 - 18.20 = -20.20; headroom 22 - 18.20 = 3.80.
  assert.strictEqual(down.wavelength, '1490');
  close(down.odnLossDb, 18.2, 0.001, 'downstream ODN loss at 1490 nm');
  close(down.rxPowerDbm, -20.2, 0.001, 'downstream receive power');
  close(down.headroomDb, 3.8, 0.001, 'downstream headroom');
  close(down.budgetDb, 22, 0.001, 'launch floor minus sensitivity');
  // 3.80 is inside the 3 dB margin and below the 5 dB the ok band starts at - the pair is honest about
  // its own declared reach rather than flattering it.
  assert.strictEqual(down.verdict, 'marginal');

  const up = budget.pointToPoint(link({ direction: 'up' }), registry);
  // 80.0 km x 0.21 = 16.80 dB + 0.60 = 17.40; rx -2 - 17.40 = -19.40; headroom 22 - 17.40 = 4.60.
  assert.strictEqual(up.wavelength, '1550');
  close(up.odnLossDb, 17.4, 0.001, 'upstream ODN loss at 1550 nm');
  close(up.rxPowerDbm, -19.4, 0.001, 'upstream receive power');
  close(up.headroomDb, 4.6, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'marginal');
});

test('the last length that reads ok downstream is 74.5 km, not the declared 80', function () {
  // 74.5 km x 0.22 = 16.39 + 0.60 = 16.99; headroom 22 - 16.99 = 5.01 -> just inside the ok band.
  const ok = budget.pointToPoint(link({ spans: [{ cable: 'g652d-loose-12', lengthM: 74500 }] }), registry);
  close(ok.headroomDb, 5.01, 0.001, 'headroom at 74.5 km');
  assert.strictEqual(ok.verdict, 'ok');
  // 75.0 km x 0.22 = 16.50 + 0.60 = 17.10; headroom 4.90 -> marginal, and still inside the reach.
  const tight = budget.pointToPoint(link({ spans: [{ cable: 'g652d-loose-12', lengthM: 75000 }] }), registry);
  close(tight.headroomDb, 4.9, 0.001, 'headroom at 75 km');
  assert.strictEqual(tight.verdict, 'marginal');
});

test('the declared 80 km reach, not the loss budget, stops an 81 km run', function () {
  const r = budget.pointToPoint(link({ spans: [{ cable: 'g652d-loose-12', lengthM: 81000 }] }), registry);
  // 81.0 km x 0.22 = 17.82 + 0.60 = 18.42; headroom 3.58 - inside the margin, so the reach is the verdict.
  close(r.headroomDb, 3.58, 0.001, 'headroom at 81 km');
  assert.strictEqual(r.verdict, 'fail');
  assert.ok(r.reasons.some(function (x) { return x.indexOf('the shorter optic reaches 80000 m') !== -1; }),
    r.reasons.join(' | '));
});

test('at 80 km the joint count is the design constraint: 8 splices marginal, 9 fail', function () {
  // 17.60 fibre + 0.60 matings + 8 x 0.10 = 19.00; headroom 3.00 -> inside the margin, outside the ok band.
  const s8 = budget.pointToPoint(link({ splices: 8 }), registry);
  close(s8.odnLossDb, 19.0, 0.001, 'ODN with 8 fusion splices');
  close(s8.headroomDb, 3.0, 0.001, 'headroom with 8 fusion splices');
  assert.strictEqual(s8.verdict, 'marginal');
  const s9 = budget.pointToPoint(link({ splices: 9 }), registry);
  close(s9.headroomDb, 2.9, 0.001, 'headroom with 9 fusion splices');
  assert.strictEqual(s9.verdict, 'fail');
});

test('a 1490 nm launch is priced from a cable that publishes 1490 nm', function () {
  // G.654.E publishes 1550 nm only, so the downstream pass has no figure to multiply. The row's window
  // choice is what makes this pair budgetable at all, and a cable without that window is refused.
  throws(function () {
    budget.pointToPoint(link({ spans: [{ cable: 'g654e-txf-12', lengthM: 80000 }] }), registry);
  }, 'publishes no attenuation at 1490 nm');
});

test('a BX80 optic meets only the row that publishes the window it hears', function () {
  // Two -U optics launch the same way: refused by name, not merged into one window.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx80-u' } }), registry);
  }, 'the customer optic "sfp-1g-bx80-u" transmits at 1490 nm');
  // A BX40-D transmits 1550 but hears 1310, so it is not a partner however close the transmit looks.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx40-d' } }), registry);
  }, 'a link needs each receiver on the other end');
  // A BX10-D hears 1310 as well, so the 10 km pair is not an 80 km far end either.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx10-d' } }), registry);
  }, 'a link needs each receiver on the other end');
});

test('the 6 dB gap between launch ceiling and receiver maximum is real: a patch needs a pad', function () {
  const patch = budget.pointToPoint(link({ spans: [], connectors: 2 }), registry);
  // -2 launch floor - 0.60 = -2.60 dBm against a -3 dBm overload: 0.40 dB too loud before the top of
  // the launch window is even considered (+3 dBm is 5.40 dB over, which is the 6 dB pad offered).
  close(patch.rxPowerDbm, -2.6, 0.001, 'patch receive power');
  assert.strictEqual(patch.verdict, 'fail');
  assert.ok(patch.attenuator && patch.attenuator.padDb === 6, 'a 6 dB pad: ' + JSON.stringify(patch.attenuator));
});

done();
