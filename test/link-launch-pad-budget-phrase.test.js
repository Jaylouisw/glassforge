'use strict';
// The pad a receiver needs is bounded by the loss budget of the things that set it. A PON's is a
// G.984 class ("the class budget"); a site-to-site link has no class at all, and its bound is the
// figure the marginal verdict on the same numbers already names - "<n> dB this optic pair can
// afford". The band warning and the overload clause were written for the PON path and printed
// "the class budget" on a circuit that cannot have one, sending a planner to look up a class limit
// that does not exist for the optic pair in front of them.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function p(lat, lon) { return { lat: lat, lon: lon }; }

// 69.2 m of duct between two sites. sfp-1g-ex-40km launches -1..+3 dBm and its receiver overloads at
// +1 dBm, so at 0.62 dB of ODN loss the pair is clean at the floor launch (-1.62 dBm, inside +1) and
// 1.38 dB over the overload point at the top (2.38 dBm): the band, which is a warning, not a fault.
const BAND = {
  sites: { a: p(51.5, -0.1), b: p(51.5, -0.099) },
  optics: { a: 'sfp-1g-ex-40km', b: 'sfp-1g-ex-40km' },
  network: { edges: [{ coords: [p(51.5, -0.1), p(51.5, -0.099)] }] }
};

// The same 69.2 m with qsfp28-50g-er-40km: +0.4 dBm launch into a -3.4 dBm overload point, so the
// receiver is already too loud at the floor launch and the pad is mandatory, not a band.
const LOUD = {
  sites: BAND.sites,
  optics: { a: 'qsfp28-50g-er-40km', b: 'qsfp28-50g-er-40km' },
  network: BAND.network
};

test('a link in the launch band names the optic pair\'s budget, not a class it cannot have', function () {
  const r = engine.link.design(BAND, registry);
  const band = r.warnings.filter(function (w) { return w.indexOf('inside its overload point only at the bottom') !== -1; });
  assert.strictEqual(band.length, 1, JSON.stringify(r.warnings));
  // budgetDb = head-end tx min (-1 dBm) - customer sensitivity (-22 dBm) = 21 dB.
  assert.ok(band[0].indexOf('the 21 dB this optic pair can afford') !== -1, band[0]);
  assert.ok(band[0].indexOf('class budget') === -1, band[0]);
  // 2.38 dBm at the top of the window against the +1 dBm overload point is 1.38 dB over -> 2 dB pad;
  // headroom 20.38 - 3 dB margin = 17.38, and 21 - 0.62 = 20.38 of the pair's budget, so 17 dB fits.
  assert.ok(band[0].indexOf('fit a 2 dB inline pad (up to 17 dB still passes the 3 dB margin and the ' +
    '21 dB this optic pair can afford)') !== -1, band[0]);
});

test('a link too loud at the floor launch names the same budget in its reason', function () {
  const r = engine.link.design(LOUD, registry);
  const reason = r.reasons.filter(function (s) { return s.indexOf('is above its overload point') !== -1; });
  assert.strictEqual(reason.length, 1, JSON.stringify(r.reasons));
  // budgetDb = 0.4 dBm - (-17.6 dBm) = 18 dB; the pad is bounded by it and the 3 dB margin.
  assert.ok(reason[0].indexOf('this optic pair can afford') !== -1, reason[0]);
  assert.ok(reason[0].indexOf('class budget') === -1, reason[0]);
});

test('a PON in the same band still names its class budget', function () {
  // gpon-b-plus-8 launches 1.5..5 dBm over a 28 dB B+ class; 1000 m feeder + 100 m drop, one splice,
  // two connectors and a 1:8 cassette is 11.442 dB of ODN, so the ONT lands at -9.94 dBm at the floor
  // and -6.44 dBm at the top of a -8 dBm overload point - the same band, on a technology that does
  // have a class limit and must keep naming it.
  const design = {
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    spans: [
      { cable: 'g652d-loose-12', lengthM: 1000 },
      { cable: 'g657a2-drop-1', lengthM: 100 }
    ],
    splitters: [{ model: 'plc-1x8-sca' }],
    splices: 1,
    connectors: 2
  };
  const r = engine.budget.opticalBudget(design, registry);
  assert.strictEqual(r.verdict, 'ok', JSON.stringify(r.reasons));
  const band = r.warnings.filter(function (w) { return w.indexOf('inside its overload point only at the bottom') !== -1; });
  assert.strictEqual(band.length, 1, JSON.stringify(r.warnings));
  // maxPadDb = min(classHeadroom 28 - 11.442 = 16.56, headroom 17.06 - 3 = 14.06) = 14 dB.
  assert.ok(band[0].indexOf('up to 14 dB still passes the 3 dB margin and the class budget') !== -1, band[0]);
});

done();
