'use strict';
// A circuit's launch is a budget knob, and it is read by every budget surface - `opticalBudget`
// (`/api/design/budget`), `pointToPoint` and a project's `/budget` - but `link.design` listed no such
// option and never handed one to the budget it calls. A caller who asked the one question a launch
// exists to answer ("does this circuit overload if the optic runs hot?") was answered on the optic's
// minimum launch instead: measured on this glass, 1201.53 m of G.652.D between two 10GBASE-LR optics
// with `txDbm: 3` answered `ok` at -9.22 dBm (the -8.2 dBm floor launch), where the same path
// budgeted through `budget.pointToPoint` at +3 dBm is 1.98 dBm at the customer optic against its
// +0.5 dBm overload point - `fail`, and a pad to buy. The label "a wrong optical verdict" is exact:
// one body, two verdicts, and the link's is the optimistic one (gh#1001).
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

// 0.014465 deg of longitude at 51.5 N is 1001.28 m of straight line; the default route factor 1.2
// makes the leg 1201.53 m. At 1310 nm (10GBASE-LR, the down direction) a G.652.D row is 0.35 dB/km,
// so 1.20153 x 0.35 = 0.4205 -> 0.421 dB, and the two sc-apc connectors charge 2 x 0.3 = 0.6 dB:
// ODN 1.021 dB both ways.
const SITES = { a: { lat: 51.5, lon: -0.1 }, b: { lat: 51.5, lon: -0.1 + 0.014465 } };
const OPTICS = { a: 'sfp-plus-10g-lr-10km', b: 'sfp-plus-10g-lr-10km' };

test('a stated launch is the launch the link is budgeted at', function () {
  // The default is the transmitter's minimum: -8.2 dBm - 1.021 dB = -9.22 dBm, inside the +0.5 dBm
  // overload point, so the quiet circuit is ok.
  const quiet = link.design({ sites: SITES, optics: OPTICS }, registry);
  assert.strictEqual(quiet.legs[0].budget.txDbm, -8.2,
    'the link budgeted at the LR floor launch, got ' + quiet.legs[0].budget.txDbm + ' dBm');
  assert.strictEqual(quiet.legs[0].budget.rxPowerDbm, -9.22,
    'floor launch -8.2 minus ODN 1.021 = -9.22, got ' + quiet.legs[0].budget.rxPowerDbm);
  assert.strictEqual(quiet.verdict, 'ok', 'the quiet circuit is ok, got ' + quiet.verdict);

  // +3 dBm (a hot module, and outside the LR window's +0.5 dBm top, which is a warning and not a
  // refusal): 3 - 1.021 = 1.98 dBm at the customer optic, above its +0.5 dBm overload point.
  const hot = link.design({ sites: SITES, optics: OPTICS, txDbm: 3 }, registry);
  assert.strictEqual(hot.legs[0].budget.txDbm, 3,
    'the stated launch reached the budget, got ' + hot.legs[0].budget.txDbm + ' dBm');
  assert.strictEqual(hot.legs[0].budget.rxPowerDbm, 1.98,
    '3 dBm launch minus ODN 1.021 = 1.98, got ' + hot.legs[0].budget.rxPowerDbm);
  assert.strictEqual(hot.verdict, 'fail', 'too loud is fail, got ' + hot.verdict);
  assert.ok(hot.reasons.join(' ').indexOf('above its overload point') !== -1,
    'the reason names the overload point: ' + JSON.stringify(hot.reasons));
  // 1.98 - 0.5 = 1.48 dB over the overload point, so a 2 dB pad, and the launch warning says the
  // +3 dBm is outside the module's -8.2..+0.5 dBm window rather than being refused.
  assert.ok(hot.legs[0].budget.attenuator && hot.legs[0].budget.attenuator.padDb === 2,
    'a 2 dB pad clears +1.48 dB of overload: ' + JSON.stringify(hot.legs[0].budget.attenuator));
  assert.ok(hot.warnings.join(' ').indexOf('outside the head-end optic') !== -1,
    'the out-of-window launch is a warning: ' + JSON.stringify(hot.warnings));
});

test('a launch the link cannot read is refused by name, not dropped', function () {
  // A JSON form field arrives as text; the link refuses the same shape the budget refuses.
  const err = throws(function () {
    link.design({ sites: SITES, optics: OPTICS, txDbm: '3' }, registry);
  }, 'txDbm');
  assert.ok(err.message.indexOf('a launch power in dBm') !== -1, err.message);
});

test('a misspelt launch is refused by name, not run at the default', function () {
  // `txdbm` is `txDbm` one case out: on the list so it is a near miss, refused, instead of a key the
  // link never read - which answered `ok` at the floor launch with the caller's figure nowhere.
  const err = throws(function () {
    link.design({ sites: SITES, optics: OPTICS, txdbm: 3 }, registry);
  }, 'txdbm', 'txDbm');
  assert.ok(err.message.indexOf('did you mean "txDbm"') !== -1, err.message);
});

done();
