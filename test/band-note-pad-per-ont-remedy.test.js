'use strict';
// The band note told a crew that a pad at each ONT "does not reach" the OLT receiver. It does: a pad
// at an ONT is in the shared path for that ONT in both directions, so a 6 dB pad at each ONT clears
// the OLT receiver exactly as a 6 dB pad on the feeder does. The sentence ruled out a remedy that
// works, and named a reason that is false, on the one line a crew reads before buying pads.
//
// The plant is the #239 fixture plus a second ONT on a longer run, so the downstream band needs two
// pad sizes and the note cannot recommend one shared pad (`shared` is false). All figures are
// `opticalBudget`'s own, derived here so a change has to disagree with arithmetic:
//
//   cable g652d-loose-12 is 0.22 dB/km at 1490 nm and 0.35 dB/km at 1310 nm; the 1:8 PLC is 10.50 dB
//   (9.03 ideal + 1.47 excess); a fusion splice 0.10; two sc-apc connector pairs 2 x 0.30.
//
//   200 m + 30 m, downstream  0.044 + 0.007 + 10.50 + 0.10 + 0.60 = 11.251 dB
//                             +3 - 11.251 = -8.25 on a -8 dBm ONT overload: inside at the floor;
//                             +7 - 11.251 = -4.25, 3.75 dB over at the top -> ceil = 4 dB pad.
//   4000 m + 30 m, downstream 0.880 + 0.007 + 10.50 + 0.10 + 0.60 = 12.087 dB
//                             +7 - 12.087 = -5.09, 2.91 dB over -> ceil = 3 dB pad.
//   200 m + 30 m, upstream    0.070 + 0.011 + 10.50 + 0.10 + 0.60 = 11.281 dB
//                             +0.5 - 11.281 = -10.78 on a -12 dBm OLT overload: 1.22 dB over at the
//                             *floor* launch, so `fail`, and its pad is ceil(5 - 11.281 + 12) = 6 dB.
//
// A 6 dB pad (the size the note names) modelled as ODN loss is `allowanceDb: 6`: every receiver in
// both directions then passes, which is the fact the old sentence denied.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

function design(lengthM, direction, extra) {
  return Object.assign({
    direction: direction,
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    spans: [{ lengthM: lengthM, cable: 'g652d-loose-12' }, { lengthM: 30, cable: 'g657a2-drop-2' }],
    splitters: [{ model: 'plc-1x8-sca' }],
    splices: 1,
    connectors: 2
  }, extra || {});
}

const shortDown = budget.opticalBudget(design(200, 'down'), registry);
const longDown = budget.opticalBudget(design(4000, 'down'), registry);
const shortUp = budget.opticalBudget(design(200, 'up'), registry);
// The same ODN with the 6 dB pad the note names, modelled as ODN loss on both directions.
const shortUpPadded = budget.opticalBudget(design(200, 'up', { allowanceDb: 6 }), registry);
const shortDownPadded = budget.opticalBudget(design(200, 'down', { allowanceDb: 6 }), registry);

function note(others, rows) {
  return budget.launchWindowNote(rows, { other: others, marginDb: 3 });
}

const rows = [
  { ont: 'n1', name: 'House 1', result: shortDown },
  { ont: 'n2', name: 'House 2', result: longDown }
];
const upRows = [
  { ont: 'n1', name: 'House 1', result: shortUp },
  { ont: 'n2', name: 'House 2', result: shortUp }
];
const text = note(upRows, rows).text;

test('a 6 dB pad at the ONT clears the OLT receiver, so nothing may say it cannot', function () {
  // The fixture's faults, before the pad: the OLT receiver is over its overload point at the ONT's
  // floor launch (-10.78 dBm against -12 dBm) and the ONT is over its own at the OLT's top launch.
  assert.strictEqual(shortUp.verdict, 'fail', 'the OLT receiver is over at the floor launch');
  assert.ok(shortUp.attenuator && shortUp.attenuator.padDb === 6, 'and its pad is 6 dB: ' + JSON.stringify(shortUp.attenuator));
  // A 6 dB pad at the ONT is the same 6 dB of ODN loss, so the engine itself says the plant passes.
  assert.ok(shortUpPadded.reasons.length === 0, 'with 6 dB the OLT receiver is no longer over: ' + shortUpPadded.reasons.join(' | '));
  assert.notStrictEqual(shortUpPadded.verdict, 'fail', 'the padded upstream pass is not a failure');
  assert.ok(shortDownPadded.verdict !== 'fail', 'and the padded downstream pass still holds: ' + shortDownPadded.verdict);
});

test('the note does not rule out a pad at each ONT with a false reason', function () {
  assert.ok(text.indexOf('does not reach it') === -1,
    'a pad at each ONT does reach the OLT receiver, so the note must not say otherwise: ' + text);
});

test('the note still names the larger pad and the receiver a smaller one leaves over', function () {
  // The band needs 4 dB and 3 dB; the reverse direction needs 6 dB, and 6 is the pad to buy.
  assert.ok(text.indexOf('it needs 6 dB') !== -1, 'the size an order has to match is named: ' + text);
  assert.ok(text.indexOf('the OLT receiver') !== -1, 'and the receiver a smaller pad leaves over: ' + text);
  const out = note(upRows, rows);
  assert.strictEqual(out.padDb, 6, 'the pad the note reports is the larger one');
  assert.strictEqual(out.padBinds, 'up', 'and the direction that set it');
});

done();
