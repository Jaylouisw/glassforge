'use strict';
// 10GBASE-ER is "40 km" on paper, and 40 km is an ALLOCATION, not a promise: IEEE 802.3 gives the
// class 11.0 dB of channel loss for the whole span, splices, matings, margin and all. This row's note
// used to read "an 11.1 dB budget for a 40 km span" and stop, which reads as "40 km closes". Measured
// through budget.pointToPoint it does not: a bare 40 km of G.652.D is 8.4 dB, and the tool's default
// 3 dB margin is receiver headroom, so 3 of the 11.1 dB are spent before any glass is bought and only
// 8.1 dB remain. The span fails by 0.3 dB, and the note now says so. This suite pins the class figures
// to Table 52-9 and the note to the numbers the engine actually returns, so neither can drift alone.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

const ER = { model: 'sfp-plus-10g-er-40km' };
// 0.21 dB/km at 1550 nm is what g652d-loose-12 publishes for that window.
const CABLE = 'g652d-loose-12';

function link(lengthM, extra) {
  return Object.assign({
    headEnd: ER,
    cpe: ER,
    spans: [{ cable: CABLE, lengthM: lengthM }]
  }, extra || {});
}

test('the 10GBASE-ER row publishes the IEEE 802.3 Table 52-9 figures', function () {
  const er = registry.get('transceiver', 'sfp-plus-10g-er-40km');
  assert.strictEqual(er.speedMbps, 10000, '10GBASE-ER is a 10G optic');
  assert.strictEqual(er.wavelengthNm, 1550, 'the ER lane is the 1550 nm window');
  assert.strictEqual(er.reachM, 40000, 'the class declares 40 km of G.652');
  assert.strictEqual(er.txPowerDbmMin, -4.7, 'average launch power MIN is -4.7 dBm');
  assert.strictEqual(er.txPowerDbmMax, 4, 'average launch power MAX is +4.0 dBm');
  assert.strictEqual(er.rxSensitivityDbm, -15.8, 'receiver sensitivity is -15.8 dBm');
  assert.strictEqual(er.rxOverloadDbm, -1, 'receiver overload is -1.0 dBm');
  assert.ok(/^https:\/\//.test(er.sourceUrl), er.sourceUrl);
});

test('a bare 40 km 10GBASE-ER span is refused on the default margin, not passed on the class', function () {
  const r = budget.pointToPoint(link(40000), registry);
  // 40 km x 0.21 dB/km = 8.4 dB; launch floor -4.7 - 8.4 = -13.1 dBm.
  close(r.odnLossDb, 8.4, 0.001, 'ODN loss at 40 km');
  close(r.rxPowerDbm, -13.1, 0.001, 'receive power at 40 km');
  // -4.7 - (-15.8) = 11.1 dB of class; 11.1 - 8.4 = 2.7 dB of headroom, under the 3 dB margin.
  close(r.budgetDb, 11.1, 0.001, 'the pair can afford 11.1 dB');
  close(r.headroomDb, 2.7, 0.001, 'headroom at 40 km');
  assert.strictEqual(r.verdict, 'fail', 'the textbook 40 km span does not close in this tool');
  assert.ok(r.reasons.some(function (why) { return why.indexOf('below the 3 dB design margin') !== -1; }),
    'the refusal names the margin: ' + r.reasons.join(' | '));

  // The last length inside the margin is where 11.1 - 3 = 8.1 dB of glass runs out: 8.1 / 0.21 =
  // 38.57 km. 38.5 km is still inside it, 38.6 km is not.
  assert.strictEqual(budget.pointToPoint(link(38500), registry).verdict, 'marginal',
    '38.5 km is the last length inside the 3 dB margin');
  assert.strictEqual(budget.pointToPoint(link(38600), registry).verdict, 'fail',
    '38.6 km is past the margin');
});

test('the ok band is margin + 2 dB, so a bare ER span is ok only to 29 km', function () {
  // ok needs 5 dB of headroom: 11.1 - 5 = 6.1 dB of glass, 6.1 / 0.21 = 29.05 km.
  const at29 = budget.pointToPoint(link(29000), registry);
  close(at29.headroomDb, 5.01, 0.001, 'headroom at 29 km');
  assert.strictEqual(at29.verdict, 'ok', '29.0 km is inside the ok band');
  const at291 = budget.pointToPoint(link(29100), registry);
  close(at291.headroomDb, 4.99, 0.001, 'headroom at 29.1 km');
  assert.strictEqual(at291.verdict, 'marginal', '29.1 km drops out of the ok band');
});

test('two splices and two matings take the 40 km span to 9.2 dB and 1.9 dB of headroom', function () {
  const pair = { splices: 2, connectors: { model: 'sc-apc', count: 2 } };
  const r = budget.pointToPoint(link(40000, pair), registry);
  // 8.4 dB fibre + 2 x 0.1 dB fusion + 2 x 0.3 dB SC/APC = 9.2 dB; 11.1 - 9.2 = 1.9 dB.
  close(r.odnLossDb, 9.2, 0.001, 'ODN loss with the joints');
  close(r.headroomDb, 1.9, 0.001, 'headroom with the joints');
  assert.strictEqual(r.verdict, 'fail', 'the jointed 40 km span is further outside the margin');

  // 11.1 - 3 - 0.8 = 7.3 dB of glass = 34.76 km.
  assert.strictEqual(budget.pointToPoint(link(34700, pair), registry).verdict, 'marginal',
    '34.7 km is the last jointed length inside the margin');
  assert.strictEqual(budget.pointToPoint(link(35000, pair), registry).verdict, 'fail',
    '35.0 km is past it');
});

test('past 40 km the refusal names both reach and headroom', function () {
  const r = budget.pointToPoint(link(43000), registry);
  assert.strictEqual(r.verdict, 'fail');
  // two independent sentences, one per verdict - a long span is not only too long
  assert.strictEqual(r.reasons.length, 2, r.reasons.join(' | '));
  assert.ok(r.reasons.some(function (why) { return why.indexOf('reaches 40000 m') !== -1; }),
    r.reasons.join(' | '));
  assert.ok(r.reasons.some(function (why) { return why.indexOf('sensitivity -15.8 dBm') !== -1; }),
    r.reasons.join(' | '));
});

test('a bare patch needs no pad: the launch floor is 3.7 dB under the overload point', function () {
  const r = budget.pointToPoint(link(0), registry);
  close(r.rxPowerDbm, -4.7, 0.001, 'launch floor straight into the receiver');
  assert.strictEqual(r.headroomDb, 11.1, 'the whole class budget on a 0 m patch');
  assert.ok(!r.attenuator, 'the -1.0 dBm overload is 3.7 dB above the launch floor, so no pad');
  assert.strictEqual(r.verdict, 'ok');
});

test('the row note says what its 11.1 dB buys, and that it must be replaced', function () {
  const note = registry.get('transceiver', 'sfp-plus-10g-er-40km').notes;
  // The measured limits, not the class's 40 km.
  assert.ok(note.indexOf('8.1 dB') !== -1, 'the note names the 8.1 dB left after the margin');
  assert.ok(note.indexOf('2.7 dB') !== -1, 'the note names the 40 km headroom it does not have');
  assert.ok(note.indexOf('38.5 km') !== -1, 'the note names the last bare length inside the margin');
  assert.ok(note.indexOf('34.7 km') !== -1, 'the note names the jointed length inside the margin');
  assert.ok(note.indexOf('29.0 km') !== -1, 'the note names the edge of the ok band');
  // What kind of figure it is, and the caveat that travels with it.
  assert.ok(note.indexOf('IEEE 802.3') !== -1, 'the note cites the class table');
  assert.ok(/replace/i.test(note), 'the note says to replace the row with the module purchased');
});

done();
