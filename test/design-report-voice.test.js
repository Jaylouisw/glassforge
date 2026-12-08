'use strict';
// Auto-design's report spoke PON at an active plant.
//
// `evaluate` writes three plant-level sentences out of the budget rows: the marginal note in
// `warnings`, the tail of the failure list, and the "Chosen: ..." rationale `describe` builds. All
// three were worded for a PON, so a 9.4 km 1G-LX link was offered as "2 ONT(s)" and told its tight
// customer sat inside "1 dB of the class budget" - an ONT count on a plant with no ONT, and a G.984
// class on a plant with no class (gh#653). The figures were right; only the nouns were borrowed.
//
// gh#648 fixed the same defect one sentence over, in `budget.launchWindowNote`. A link's own
// `classHeadroomDb` is derived from the launch window and sensitivity the margin verdict already
// divided, so naming a second "class" there did not only misname the figure - it described one figure
// twice. The replacement is `pointToPoint`'s own phrase, "the N dB this optic pair can afford".
//
// The PON sentences are byte-identical: docs/OPTICAL.md quotes the marginal note, and the rationale's
// "ONT(s)" is the shape `metrics.onts` has always had. Only the noun and the ceiling change.
const { test, assert } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

const HEAD_END = { lat: 51.5, lon: -0.1 };
const KM = 1 / 111.32;
const PON = { ratios: [64], olt: 'gpon-b-plus-8', ont: 'gpon-ont-4ge' };
const LX = { headEndOptic: 'sfp-1g-lx-10km', cpeOptic: 'sfp-1g-lx-10km' };

function marginalNoteOf(candidate) {
  return candidate.warnings.filter(function (w) { return /only marginally/.test(w); })[0];
}

test('a synthesised active plant counts customer optics in its rationale, not ONTs', function () {
  // The issue's own reproduction: 7.8 km of latitude at the default routeFactor 1.2 -> a 9.4 km run
  // on 1G-LX, whose 8 dB window (-11.0 dBm launch floor less -19.0 dBm sensitivity) leaves 4.13 dB of
  // headroom - 1.13 dB above the 3 dB margin, so the tight customer is marginal.
  const out = engine.design.synthesise('label,lat,lon\nA,51.5000,-0.0990\nB,51.5700,-0.0991', {
    headEnd: HEAD_END, technology: 'active', active: LX
  }, registry);
  assert.strictEqual(out.ok, true);
  const chosen = out.rationale[0];
  assert.ok(chosen.indexOf('Chosen: Active Ethernet') === 0, chosen);
  assert.ok(chosen.indexOf(': 2 customer optic(s), ') !== -1,
    'an active plant ends in customer optics: ' + chosen);
  assert.strictEqual(chosen.indexOf('ONT'), -1, 'the rationale names no ONT: ' + chosen);
  // The count is a node count and must not move with the noun: two properties, two customers.
  assert.strictEqual(out.best.metrics.onts, 2);
});

test('a synthesised active plant names customer optics and the pair budget when marginal', function () {
  const out = engine.design.synthesise('label,lat,lon\nA,51.5000,-0.0990\nB,51.5700,-0.0991', {
    headEnd: HEAD_END, technology: 'active', active: LX
  }, registry);
  const note = marginalNoteOf(out.best);
  assert.ok(note, 'the design reports no marginal customer: ' + JSON.stringify(out.best.warnings));
  assert.ok(note.indexOf('1 of 2 customer optics passes only marginally: B - ') === 0, note);
  assert.ok(note.indexOf('headroom 4.13 dB is only 1.13 dB above the 3 dB design margin') !== -1, note);
  // -11.0 dBm launch floor - -19.0 dBm sensitivity = the 8 dB window `pointToPoint` budgets the pair at.
  assert.ok(note.indexOf('1 dB of the 8 dB this optic pair can afford') !== -1,
    'the ceiling is the optic pair budget, in pointToPoint words: ' + note);
  assert.strictEqual(note.indexOf('class budget'), -1, 'a link has no G.984 class: ' + note);
  assert.strictEqual(note.indexOf('ONT'), -1, 'the note names no ONT: ' + note);
  assert.strictEqual(out.best.metrics.marginalOnts, 1, 'the count itself does not move');
});

test('two marginal customers are counted and named in the plural', function () {
  // Both properties ~9.35 km out: 0.0840 deg of latitude, and 0.1350 deg of longitude at 51.5 N
  // (0.1350 x 111.32 x cos(51.5)) - both inside the 10 km reach and both at 4.13 dB of headroom.
  const out = engine.design.synthesise('label,lat,lon\nA,51.5840,-0.0990\nB,51.5001,0.0350', {
    headEnd: HEAD_END, technology: 'active', routeFactor: 1.0, active: LX
  }, registry);
  const note = marginalNoteOf(out.best);
  assert.ok(note, 'the design reports no marginal customer: ' + JSON.stringify(out.best.warnings));
  assert.ok(note.indexOf('2 of 2 customer optics pass only marginally: ') === 0, note);
  assert.ok(note.indexOf('(and 1 more customer optic in the same band)') !== -1, note);
  assert.strictEqual(out.best.metrics.marginalOnts, 2);
});

test('a link failure list counts customer optics too', function () {
  // Seven properties 12.0-12.6 km out on 1G-LX: every one is past the optic's 10 km reach, so the
  // candidate is infeasible and `evaluate` prints the first five rows and the tail.
  const points = [];
  for (let i = 0; i < 7; i++) {
    points.push({ label: 'H' + (i + 1), lat: HEAD_END.lat + (12 + i * 0.001) * KM, lon: HEAD_END.lon });
  }
  const out = engine.design.synthesise(points, {
    headEnd: HEAD_END, technology: 'active', routeFactor: 1.0, active: LX
  }, registry);
  assert.strictEqual(out.ok, false, 'a route past the reach is not a feasible design');
  const candidate = out.candidates[0];
  assert.strictEqual(candidate.metrics.onts, 7);
  const tail = candidate.reasons.filter(function (r) { return /more .* failing/.test(r); })[0];
  assert.ok(tail, 'no failure tail in ' + JSON.stringify(candidate.reasons));
  assert.strictEqual(tail, 'and 2 more customer optic(s) failing', tail);
});

test('a PON design keeps every one of these sentences byte for byte', function () {
  // One house 24 km out at routeFactor 1: 5.28 dB of fibre plus the 1:64 splitter, splices and
  // connectors leaves 4.93 dB of headroom against -30 dBm sensitivity - marginal on the margin.
  const out = engine.design.synthesise(
    [{ label: 'Casa 1', lat: HEAD_END.lat + 24 * KM, lon: HEAD_END.lon }],
    { headEnd: HEAD_END, technology: 'pon', routeFactor: 1.0, pon: PON }, registry);
  assert.ok(out.rationale[0].indexOf('Chosen: PON 1:64 with 1 splitter site(s): 1 ONT(s), ') === 0,
    out.rationale[0]);
  const note = marginalNoteOf(out.best);
  assert.ok(note, 'the PON design reports no marginal ONT: ' + JSON.stringify(out.best.warnings));
  assert.ok(/^1 of 1 ONT passes only marginally: Casa 1 - headroom 4\.93 dB /.test(note), note);
  const tail = '. The design still builds - marginal is not a failure - but the figure is inside 2 dB ' +
    'of the design margin or 1 dB of the class budget, so it is a decision to make, not a clean plan';
  assert.strictEqual(note.slice(note.length - tail.length), tail, note);
});
