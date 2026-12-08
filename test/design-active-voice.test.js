'use strict';
// An active plant's rationale and marginal note were written as a PON (gh#653).
//
// gh#648 taught `budget.launchWindowNote` the link's vocabulary and left the two other plant-level
// sentences in `engine/design.js` alone: the candidate rationale counted "ONT(s)" and the marginal
// note closed with "1 dB of the class budget". An active plant has neither - its ends are a head end
// and a customer optic, and there is no G.984 class to have 1 dB of.
//
// Measured on the real engine at `origin/main` (fc8c1ee), `engine.design.synthesise` over 9.4 km of
// 1G-LX:
//
//   rationale[0] = "Chosen: Active Ethernet, one cable per customer, 1 Gb/s 1G-LX-10KM: 2 ONT(s),
//                    9423.8 m of cable (112254.6 fibre-metres), 0 splitter(s), 0 closure(s), worst
//                    headroom 4.13 dB."
//   warnings     = "1 of 2 ONTs passes only marginally: B - headroom 4.13 dB is only 1.13 dB above the
//                    3 dB design margin (sensitivity -19 dBm). The design still builds - marginal is
//                    not a failure - but the figure is inside 2 dB of the design margin or 1 dB of the
//                    class budget, so it is a decision to make, not a clean plan"
//
// Both figures are the same subtraction: `sfp-1g-lx-10km` budgets -11 - (-19) = 8 dB, the 9340.7 m
// drop is 9.3407 km x 0.35 = 3.269 dB of 1310 nm fibre plus 0.6 dB of connectors = 3.869 dB of ODN,
// so headroom and class headroom are both 8 - 3.87 = 4.13 dB (on a link the "class" verdict is the
// pair's own budget less the same ODN loss, not a PON class). 4.13 dB is 1.13 dB above the 3 dB
// margin, inside the 2 dB marginal band.
//
// A PON's two sentences are quoted on the printed plan and by auto-design tests and must stay
// byte-identical; the last two assertions here pin one of each.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

const ACTIVE_CSV = 'label,lat,lon\nA,51.5000,-0.0990\nB,51.5700,-0.0991';
const ACTIVE = engine.design.synthesise(ACTIVE_CSV, {
  headEnd: { lat: 51.5, lon: -0.1 },
  technology: 'active',
  active: { headEndOptic: 'sfp-1g-lx-10km', cpeOptic: 'sfp-1g-lx-10km' }
}, registry);

function marginalNotes(result) {
  return (result.best && result.best.warnings ? result.best.warnings : [])
    .filter(function (w) { return w.indexOf('only marginally') !== -1; });
}

test('an active design counts customer optics in its rationale, not ONTs (gh#653)', function () {
  assert.strictEqual(ACTIVE.ok, true, 'the 9.4 km 1G-LX design is feasible: ' + JSON.stringify(ACTIVE.rationale));
  const chosen = ACTIVE.rationale[0];
  assert.ok(chosen.indexOf('2 customer optic(s)') !== -1,
    'the chosen line counts the customer optics it builds: ' + chosen);
  assert.strictEqual(chosen.indexOf('ONT'), -1, 'and does not call them ONTs: ' + chosen);
});

test('an active design names the optic pair in its marginal note, not a class budget (gh#653)', function () {
  const notes = marginalNotes(ACTIVE);
  assert.strictEqual(notes.length, 1, JSON.stringify(ACTIVE.best.warnings));
  const note = notes[0];
  assert.ok(note.indexOf('1 of 2 customer optics passes only marginally') !== -1,
    'the count names the customer optics: ' + note);
  assert.strictEqual(note.indexOf('class budget'), -1,
    'an active plant has no G.984 class to leave 1 dB of: ' + note);
  assert.ok(note.indexOf('1 dB of the 8 dB this optic pair can afford') !== -1,
    'the second marginal test is the pair own budget, in pointToPoint words: ' + note);
  assert.strictEqual(note.indexOf('ONT'), -1, 'no ONT survives the rename: ' + note);
});

test('an active design that fails more than five drops names the rest as customer optics (gh#653)', function () {
  const points = [];
  for (let i = 0; i < 8; i++) {
    points.push({ label: 'H' + (i + 1), lat: 51.5 + i * 0.0002, lon: -0.1 + (i % 2) * 0.0002 });
  }
  // 25 km out: every 1G-LX drop is 30 km of route against a 10 km reach, so all eight fail and the
  // report keeps five rows and one overflow line.
  const out = engine.design.synthesise(points, {
    headEnd: { lat: 51.5 - 25 / 111, lon: -0.1 },
    technology: 'active',
    active: { headEndOptic: 'sfp-1g-lx-10km', cpeOptic: 'sfp-1g-lx-10km' }
  }, registry);
  assert.strictEqual(out.ok, false, 'eight 30 km drops on a 10 km optic cannot design');
  const overflow = out.candidates[0].reasons.filter(function (r) { return r.indexOf('more ') !== -1; });
  assert.strictEqual(overflow.length, 1, JSON.stringify(out.candidates[0].reasons));
  assert.ok(overflow[0].indexOf('and 3 more customer optics failing') !== -1,
    'the overflow counts customer optics: ' + overflow[0]);
});

// A PON at 38 km through one 1:32 on a C+ OLT: ODN 27.06 dB of a 32 dB class leaves 4.94 dB, which is
// 1.94 dB above the 3 dB margin - inside the marginal band, so both plant-level sentences print.
const PON = engine.design.synthesise(
  [{ label: 'H1', lat: 51.5, lon: -0.1 }, { label: 'H2', lat: 51.5002, lon: -0.1 }],
  { headEnd: { lat: 51.5 - 38 / 111, lon: -0.1 }, pon: { ratios: [32], olt: 'adtran-sdx-6010-cplus-16' } },
  registry);

test('a PON rationale still counts ONTs, byte-identical to the sentence auto-design quotes', function () {
  assert.ok(PON.rationale[0].indexOf(': 2 ONT(s), ') !== -1, PON.rationale[0]);
});

test('a PON marginal note still closes on the class budget, byte-identical', function () {
  const notes = marginalNotes(PON);
  assert.strictEqual(notes.length, 1, JSON.stringify(PON.best && PON.best.warnings));
  assert.ok(notes[0].indexOf('1 of 2 ONTs passes only marginally') !== -1, notes[0]);
  assert.ok(notes[0].indexOf('2 dB of the design margin or 1 dB of the class budget') !== -1, notes[0]);
});

done();
