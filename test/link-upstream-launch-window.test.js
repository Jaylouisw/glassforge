'use strict';
// `txDbm` is one launch for both passes of a circuit, and each pass is priced at the optic that
// transmits in that direction. On a duplex pair both ends publish the same window, so a launch
// outside it is "outside the window" whichever way you read the circuit. A single-fibre (BiDi) pair
// is the one circuit whose ends publish *different* launch windows - it has to be, or there is
// nothing to pair - and `link.design` budgeted the upstream direction but threw its `warnings` away,
// keeping only a failing verdict. So a circuit priced at a launch the customer optic cannot make
// answered `ok` with nothing on the report: the one sentence that names the optic and the range it
// publishes never reached `warnings`, and the caller read a clean circuit (#1006's family; the
// suppression was written for the pad band, which *is* repeated when both directions ask for one).
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

// 0.063 deg of latitude is 7005 m at this latitude, and `routeFactor: 1` keeps the straight-line
// length exact so the two receive powers below are arithmetic rather than a survey.
const A = { name: 'HQ', lat: 51.500, lon: -0.102 };
const B = { name: 'POP', lat: 51.563, lon: -0.102 };

// The only BiDi pair whose two ends publish different *figure* windows as well as different
// wavelengths: the 40 km -DA launches 1490 nm from -5..+3 dBm, the 10 km -U launches 1310 nm from
// -9..-3 dBm. A duplex pair must share one window to meet, so this shape cannot be built from them.
const MIXED = { a: 'sfp-1g-bx40-da', b: 'sfp-1g-bx10-u' };

function circuit(optics, extra) {
  return link.design(Object.assign({
    sites: { a: A, b: B }, optics: optics, protection: 'single', routeFactor: 1
  }, extra || {}), registry);
}

function windowWarnings(result) {
  return (result.warnings || []).filter(function (w) { return w.indexOf('requested transmit power ') !== -1; });
}

test('a launch outside the far optic\'s window is reported, and named as that optic', function () {
  // -2 dBm is inside the head end's -5..+3 dBm window and 1 dB above the customer's -3 dBm ceiling:
  // the BX10-U cannot launch that hard. Both verdicts stay ok (7.005 km of glass is lossy enough to
  // keep both receivers inside their overload points), so the warning is the only sign of it.
  const r = circuit(MIXED, { txDbm: -2 });
  const leg = r.legs[0];
  close(leg.routedM, 7005.29, 0.5, 'the route is the chord');
  // Downstream the -DA launches 1490 nm: 7.005 km x 0.22 = 1.541 dB of fibre plus 0.6 dB of matings,
  // so -2 dBm arrives as -4.14 dBm at the customer optic's -3 dBm overload point - inside it.
  assert.strictEqual(leg.verdict, 'ok', JSON.stringify(leg.budget.reasons));
  close(leg.budget.rxPowerDbm, -4.14, 0.02, 'downstream receive power');
  // Upstream the -U launches 1310 nm: 7.005 km x 0.35 = 2.452 dB plus 0.6 dB, so -5.05 dBm.
  assert.strictEqual(leg.upstreamVerdict, 'ok', JSON.stringify(leg.upstream.reasons));
  close(leg.upstream.rxPowerDbm, -5.05, 0.02, 'upstream receive power');
  assert.strictEqual(r.verdict, 'ok');

  // The downstream pass is legal, so it says nothing about the window. The upstream one is the
  // sentence, and it has to reach the report: it names the optic the caller's launch cannot drive.
  assert.strictEqual(leg.budget.warnings.length, 0, JSON.stringify(leg.budget.warnings));
  const said = windowWarnings(r);
  assert.strictEqual(said.length, 1, JSON.stringify(r.warnings));
  assert.ok(said[0].indexOf('A-leg: requested transmit power -2 dBm is outside the customer optic ' +
    'sfp-1g-bx10-u range -9..-3 dBm') === 0, 'names the leg, the launch and the optic\'s window: ' + said[0]);
});

test('a launch both optics can make is reported by neither direction', function () {
  // -4 dBm is inside the head end's -5..+3 and the customer's -9..-3, so there is nothing to report
  // and the circuit is clean.
  const r = circuit(MIXED, { txDbm: -4 });
  assert.strictEqual(r.legs[0].verdict, 'ok');
  assert.strictEqual(r.legs[0].upstreamVerdict, 'ok');
  assert.strictEqual(windowWarnings(r).length, 0, JSON.stringify(r.warnings));
});

test('a duplex circuit says it once, not once per direction', function () {
  // Both ends publish -11..-3 dBm, so -2 dBm is outside both windows and both passes produce the
  // same sentence. Two copies of one fault read as two faults on the same glass.
  const r = circuit({ a: 'sfp-1g-lx-10km', b: 'sfp-1g-lx-10km' }, { txDbm: -2 });
  const said = windowWarnings(r);
  assert.strictEqual(said.length, 1, JSON.stringify(r.warnings));
  assert.ok(said[0].indexOf('head-end optic sfp-1g-lx-10km range -11..-3 dBm') !== -1, said[0]);
});

test('asking for the upstream direction reports the same sentence once', function () {
  const r = circuit(MIXED, { txDbm: -2, direction: 'up' });
  const leg = r.legs[0];
  assert.strictEqual(leg.upstream, leg.budget, 'one pass, asked for');
  const said = windowWarnings(r);
  assert.strictEqual(said.length, 1, JSON.stringify(r.warnings));
  assert.ok(said[0].indexOf('customer optic sfp-1g-bx10-u') !== -1, said[0]);
});

done();
