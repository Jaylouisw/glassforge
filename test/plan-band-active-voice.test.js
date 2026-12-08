'use strict';
// An active plant's band note was written in a PON's words.
//
// budget.launchWindowNote is the one sentence a printed plan opens its budget warnings with and a
// synthesised design puts in warnings. bandVoice renamed the receiver, the window and the stale
// launch for a link, but the rest of bandSentence still said ONT, "at the OLT", "every line card
// lands at" and bounded the pad by "the class budget" - four things an active plant does not have.
//
// Measured on the real engine, engine.design.synthesise with the request in the issue body:
//
//   best.warnings[0] = "2 of 2 ONTs are inside the customer optic's overload point ... so 2 dB of
//   inline pad at the OLT carries the design to full launch - as it stands it holds only while every
//   line card lands at -1 dBm"
//
// Every one of those nouns is wrong. The verdicts and metrics.launchWindowOnts were right; only the
// sentence was not. The PON sentences are quoted in docs/OPTICAL.md and must stay byte-identical, so
// the last test here pins one.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function p(lat, lon) { return { lat: lat, lon: lon }; }
function line(a, b) { return { edges: [{ coords: [a, b] }] }; }

// 63.3 m of g657a2-drop-2 at 1310 nm is 0.022 dB and two connectors are 0.6 dB: ODN 0.622 dB.
// sfp-1g-ex-40km launches -1..+3 dBm into a receiver that overloads at +1 dBm, so the pair is clean
// at the floor launch (-1.62 dBm) and 1.38 dB over at the ceiling (+2.38 dBm): the band, not a fault.
// The pad that clears it is ceil(1.38) = 2 dB, and maxPadDb is min(21 - 0.622 = 20.38,
// headroom 20.38 - 3 = 17.38) floored = 17 dB.
const BAND = {
  sites: { a: p(51.5, -0.1), b: p(51.5001, -0.0991) },
  optics: { a: 'sfp-1g-ex-40km', b: 'sfp-1g-ex-40km' },
  network: line(p(51.5, -0.1), p(51.5001, -0.0991))
};

// The same 63 m with qsfp28-100g-er1-30km at the head end and qsfp28-100g-lr1-10km at the customer.
// Downstream: +5.6 - 0.622 = 4.98 dBm on a +4.8 dBm overload, 0.18 dB over -> a 1 dB pad. Upstream
// the lr1 launches from -1.9, so the head-end receiver is 0.88 dB over its own -3.4 dBm overload at
// the floor launch: its pad comes from attenuator, sized at the ceiling,
// ceil(4.8 - 0.622 + 3.4) = ceil(7.578) = 8 dB. One pad serves both receivers, so the note takes 8.
const BINDS = {
  sites: BAND.sites,
  optics: { a: 'qsfp28-100g-er1-30km', b: 'qsfp28-100g-lr1-10km' },
  network: BAND.network
};

function noteFor(link) {
  const designed = engine.link.design(link, registry);
  const leg = designed.legs[0];
  return engine.budget.launchWindowNote(
    [{ ont: 'b', name: 'B', result: leg.budget }],
    { other: [{ ont: 'b', name: 'B', result: leg.upstream }] });
}

function noPonNouns(text) {
  ['ONT', 'the OLT', 'line card', 'class budget', 'split'].forEach(function (word) {
    assert.ok(text.indexOf(word) === -1, 'the active band note still says "' + word + '": ' + text);
  });
}

test('a synthesised active plant counts customer optics, not ONTs (gh#648)', function () {
  const out = engine.design.synthesise(
    'label,lat,lon\nA,51.5000,-0.0990\nB,51.5001,-0.0991',
    { headEnd: { lat: 51.5, lon: -0.1 }, technology: 'active',
      active: { headEndOptic: 'sfp-1g-ex-40km', cpeOptic: 'sfp-1g-ex-40km' } },
    registry);
  assert.strictEqual(out.ok, true, JSON.stringify(out.rationale));
  const best = out.best;
  const band = best.warnings.filter(function (w) {
    return w.indexOf('inside the overload point only at the bottom') !== -1;
  });
  assert.strictEqual(band.length, 1, JSON.stringify(best.warnings));
  assert.strictEqual(band[0],
    '2 of 2 customer optics are inside the overload point only at the bottom of the head-end optic ' +
    'sfp-1g-ex-40km launch window: worst 1.37 dB over at the 3 dBm top, so 2 dB of inline pad at the ' +
    'head end carries the design to full launch - as it stands it holds only while every head-end ' +
    'optic launches at -1 dBm', band[0]);
  noPonNouns(band[0]);
  // The count the sentence is built from does not move: two demand points, two customer optics.
  assert.strictEqual(best.metrics.launchWindowOnts, 2, JSON.stringify(best.metrics));
});

test('a link in the band puts the shared pad at the head end and names the stale launch', function () {
  const note = noteFor(BAND);
  assert.ok(note, 'a link in the band produced no note');
  assert.strictEqual(note.text,
    '1 of 1 customer optic is inside the overload point only at the bottom of the head-end optic ' +
    'sfp-1g-ex-40km launch window: worst 1.38 dB over at the 3 dBm top, so 2 dB of inline pad at the ' +
    'head end carries the design to full launch - as it stands it holds only while every head-end ' +
    'optic launches at -1 dBm', note.text);
  noPonNouns(note.text);
  assert.strictEqual(note.padDb, 2, 'ceil(1.38) = 2 dB');
});

test('the binding direction of a link keeps the head-end optic as its receiver', function () {
  const note = noteFor(BINDS);
  assert.ok(note, 'a link with a hard-over upstream produced no note');
  assert.strictEqual(note.padDb, 8, 'the upstream attenuator, ceil(7.578) = 8 dB, is the larger pad');
  assert.strictEqual(note.padBinds, 'up');
  assert.ok(note.text.indexOf('the upstream direction is already over the head-end optic') !== -1
    && note.text.indexOf('overload point at the floor launch') !== -1, note.text);
  noPonNouns(note.text);
});

test('a PON in the same band keeps its sentence byte-for-byte (docs/OPTICAL.md quotes it)', function () {
  // gpon-c-plus-8 (+3..+7 dBm) into a 1:8 cassette 200 m out and a 30 m drop, 1 splice, 2 connectors:
  // 11.251 dB of ODN, so the ONT sits at -8.25 dBm at the floor (inside its -8 dBm overload) and
  // 3.75 dB over at the ceiling -> a 4 dB pad, 18 dB the most the class and margin fund.
  const down = engine.budget.opticalBudget({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    spans: [{ lengthM: 200, cable: 'g652d-loose-12' }, { lengthM: 30, cable: 'g657a2-drop-2' }],
    splitters: [{ model: 'plc-1x8-sca' }],
    splices: 1,
    connectors: 2
  }, registry);
  assert.strictEqual(down.verdict, 'ok', JSON.stringify(down.reasons));
  const note = engine.budget.launchWindowNote([{ ont: 'n3', name: 'H1', result: down }]);
  assert.strictEqual(note.text,
    '1 of 1 ONT is inside the overload point only at the bottom of the OLT gpon-c-plus-8 launch ' +
    'window: worst 3.75 dB over at the 7 dBm top, so 4 dB of inline pad at the OLT carries the design ' +
    'to full launch - as it stands it holds only while every line card lands at 3 dBm', note.text);
});

done();
