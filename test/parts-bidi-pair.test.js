'use strict';
// The catalogue's own single-fibre (BiDi) pair: 1000BASE-BX10-U and its mirror image -D (gh#1006).
//
// Sibling suite `point-to-point-bidi.test.js` proves the *rule* with a fixture built from the 10G-LR
// row, because the catalogue held no BiDi row when that rule landed. This suite proves the catalogue
// rows themselves: one strand, two windows, and the downstream pass is priced on 1310 nm while the
// reverse pass is priced on 1490 nm. The numbers are derived here rather than copied from the row's
// notes, so a row that drifts has to disagree with arithmetic.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const budget = engine.budget;
const registry = engine.createRegistry();

function link(overrides) {
  return Object.assign({
    headEnd: { model: 'sfp-1g-bx10-u' },
    cpe: { model: 'sfp-1g-bx10-d' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 10000 }],
    splices: 0,
    connectors: 2
  }, overrides || {});
}

test('the pair publishes the two shapes it needs, and neither row carries wavelengthNm', function () {
  const u = registry.get('transceiver', 'sfp-1g-bx10-u');
  const d = registry.get('transceiver', 'sfp-1g-bx10-d');
  assert.strictEqual(u.txWavelengthNm, 1310);
  assert.strictEqual(u.rxWavelengthNm, 1490);
  assert.strictEqual(d.txWavelengthNm, 1490);
  assert.strictEqual(d.rxWavelengthNm, 1310);
  // Two shapes for one fact is refused by the validator, so a row carrying both cannot be shipped.
  assert.strictEqual(u.wavelengthNm, undefined, 'a single-fibre row must not also publish wavelengthNm');
  assert.strictEqual(d.wavelengthNm, undefined, 'a single-fibre row must not also publish wavelengthNm');
  // Class figures: launch -9.0..-3.0, sensitivity -19.5, overload -3.0 - a 10.5 dB arithmetic window.
  close(u.txPowerDbmMax, -3, 0.001, 'upstream launch ceiling');
  close(u.rxSensitivityDbm, -19.5, 0.001, 'launch floor minus sensitivity is the class width');
  close(d.rxSensitivityDbm, -19.5, 0.001, 'the -D hears 1310 nm at the same -19.5 dBm');
});

test('the pair closes on 10 km, each direction priced at its own window', function () {
  const down = budget.pointToPoint(link(), registry);
  // Downstream the -U launches on 1310: 10.0 km x 0.35 = 3.50 dB, 2 connectors x 0.3 = 0.60 -> 4.10
  assert.strictEqual(down.wavelength, '1310');
  close(down.odnLossDb, 4.1, 0.001, 'downstream ODN loss at 1310 nm');
  // Rx = -9.0 - 4.10 = -13.10 dBm; headroom = -13.10 - (-19.5) = 6.40 dB
  close(down.rxPowerDbm, -13.1, 0.001, 'downstream receive power');
  close(down.headroomDb, 6.4, 0.001, 'downstream headroom');
  close(down.budgetDb, 10.5, 0.001, 'the class width, -9.0 minus -19.5');
  assert.strictEqual(down.verdict, 'ok');

  const up = budget.pointToPoint(link({ direction: 'up' }), registry);
  // Upstream the -D launches on 1490: 10.0 km x 0.22 = 2.20 dB, plus 0.60 -> 2.80 dB.
  // A budget that read the head-end optic in both directions would print 4.10 here instead.
  assert.strictEqual(up.wavelength, '1490');
  close(up.odnLossDb, 2.8, 0.001, 'upstream ODN loss at 1490 nm');
  close(up.rxPowerDbm, -11.8, 0.001, 'upstream receive power');
  close(up.headroomDb, 7.7, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'ok');
});

test('two -U optics are refused by name, not merged into one window', function () {
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-bx10-u' } }), registry);
  }, 'the head-end optic "sfp-1g-bx10-u" transmits at 1310 nm and hears at 1490 nm');
  throws(function () {
    budget.pointToPoint(link({ headEnd: { model: 'sfp-1g-bx10-d' }, cpe: { model: 'sfp-1g-bx10-d' } }), registry);
  }, 'the customer optic "sfp-1g-bx10-d" transmits at 1490 nm');
});

test('a single-fibre row cannot be paired with a duplex one', function () {
  // A duplex optic hears what it launches, so it can never hear a 1310 nm -U's partner window.
  throws(function () {
    budget.pointToPoint(link({ cpe: { model: 'sfp-1g-lx-10km' } }), registry);
  }, 'a link needs each receiver on the other end\'s transmit window');
});

test('the class reach, not the loss budget, is what binds at 20 km - and both say fail', function () {
  const r = budget.pointToPoint(link({ spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }] }), registry);
  // 20 km x 0.35 = 7.00 dB + 0.60 = 7.60; rx -16.60; headroom 10.50 - 7.60 = 2.90 dB, under the 3 dB margin.
  close(r.odnLossDb, 7.6, 0.001, 'ODN loss at 20 km');
  close(r.headroomDb, 2.9, 0.001, 'headroom at 20 km');
  assert.strictEqual(r.verdict, 'fail');
  // Two separate verdicts, two separate reasons: the span is also past the 10 km class reach.
  assert.ok(Array.isArray(r.reasons) && r.reasons.length === 2, 'both verdicts report: ' + JSON.stringify(r.reasons));
  assert.ok(r.reasons.some(function (x) { return x.indexOf('below the 3 dB design margin') !== -1; }), r.reasons.join(' | '));
  assert.ok(r.reasons.some(function (x) { return x.indexOf('the shorter optic reaches 10000 m') !== -1; }), r.reasons.join(' | '));
});

done();
