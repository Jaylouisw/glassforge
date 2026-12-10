'use strict';
// The 40 km rung of the 10G single-fibre ladder: sfp-plus-10g-bx40-u / -d (FS SFP-10G-BX40,
// 1270 nm TX / 1330 nm RX). The ladder held 10 km (bx10, 1270/1330) and 80 km (bx80, 1490/1550)
// and nothing between, so a DC-to-DC duck run of 20-35 km had either an optic short of its span or
// an 80 km one that needs a pad. Two things about this row are worth a test rather than a sentence:
//
//   1. The budget, not the declared reach, is what stops it. The sheet prints a 16 dB power budget
//      and a 40 km reach, and 40 km of O-band glass costs more than 16 dB - so a span the reach
//      check blesses fails on loss, and the reasons say so.
//   2. The launch floor (+1 dBm) is above the overload point (+0.5 dBm), so a short span is a pad,
//      not a verdict about the route.
//
// Figures are FS's datasheet, both sheets fetched for this run; the arithmetic below is derived
// here on a labelled fixture cable so a row that drifts has to disagree with a number, not a note.
const { test, assert, close, throws, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');

// The same fixture the bx10 suite carries: not a catalogue part and claims no product. 0.40 at
// 1270 and 0.38 at 1330 are the shape of the TEC 85200:2022 ceiling for a G.657.A2 drop
// (at 1270 nm <= 0.40; 1285-1360 nm <= 0.38), present only so the arithmetic has an input. No
// catalogue cable publishes the O-band yet, which is why the fixture exists instead of a part.
const registry = new parts.Registry(
  parts.loadSpecs().specs.concat([{
    kind: 'cable', model: 'fixture-o-band-drop', label: 'Fixture: O-band drop',
    fiberCount: 2, construction: 'tight-buffer', use: ['drop'], drumM: 800,
    attenuationDbPerKm: { '1270': 0.4, '1310': 0.35, '1330': 0.38, '1490': 0.22, '1550': 0.21 },
    sourceUrl: 'https://example.invalid/fixture-o-band-drop'
  }])
);

function circuit(lengthM, overrides) {
  return Object.assign({
    headEnd: { model: 'sfp-plus-10g-bx40-u' },
    cpe: { model: 'sfp-plus-10g-bx40-d' },
    spans: [{ cable: 'fixture-o-band-drop', lengthM: lengthM }],
    splices: 0,
    connectors: 2
  }, overrides || {});
}

test('the pair is cross-handed across the O-band, and each end cites its own sheet', function () {
  const u = registry.get('transceiver', 'sfp-plus-10g-bx40-u');
  const d = registry.get('transceiver', 'sfp-plus-10g-bx40-d');
  assert.strictEqual(u.txWavelengthNm, 1270);
  assert.strictEqual(u.rxWavelengthNm, 1330);
  assert.strictEqual(d.txWavelengthNm, 1330);
  assert.strictEqual(d.rxWavelengthNm, 1270);
  assert.strictEqual(u.wavelengthNm, undefined, 'a single-fibre row states two windows, never one');
  assert.strictEqual(d.wavelengthNm, undefined);
  assert.strictEqual(u.speedMbps, 10000);
  assert.strictEqual(u.reachM, 40000, '10GBASE-BX40 is the 40 km rung');
  assert.strictEqual(d.reachM, 40000);
  // Datasheet figures, read field for field: launch +1..+5 dBm, sensitivity -15, overload +0.5.
  assert.strictEqual(u.txPowerDbmMin, 1);
  assert.strictEqual(u.txPowerDbmMax, 5);
  assert.strictEqual(u.rxSensitivityDbm, -15);
  assert.strictEqual(u.rxOverloadDbm, 0.5);
  // 16 dB of arithmetic width: 1 - (-15) = 16, which is the sheet's printed power budget.
  close(u.txPowerDbmMin - u.rxSensitivityDbm, 16, 0.001, 'launch floor minus sensitivity');
  close(d.txPowerDbmMin - d.rxSensitivityDbm, 16, 0.001, 'both ends are the same module shape');
  // The overload point sits BELOW the launch floor - the case that needs a pad on a short span.
  assert.ok(u.rxOverloadDbm < u.txPowerDbmMin, 'overload 0.5 < launch floor 1: short runs are too loud');
  assert.notStrictEqual(u.sourceUrl, d.sourceUrl, 'each direction cites the sheet it was read from');
  assert.ok(u.sourceUrl.indexOf('1270tx1330rx') !== -1, 'the U sheet is the 1270 nm TX one');
  assert.ok(d.sourceUrl.indexOf('1330tx1270rx') !== -1, 'the D sheet is the mirror');
});

test('the 10G single-fibre ladder has one part per rung: 10, 40 and 80 km', function () {
  const rungs = [
    ['sfp-plus-10g-bx10-u', 10000, 1270],
    ['sfp-plus-10g-bx40-u', 40000, 1270],
    ['sfp-plus-10g-bx80-u', 80000, 1490]
  ];
  const reaches = rungs.map(function (r) { return registry.get('transceiver', r[0]).reachM; });
  assert.deepStrictEqual(reaches, [10000, 40000, 80000], 'three rungs, ascending, no duplicate');
  rungs.forEach(function (r) {
    assert.strictEqual(registry.get('transceiver', r[0]).txWavelengthNm, r[2], r[0] + ' launch window');
  });
  // The two O-band rungs sit on 1270/1330 and the 80 km rung on 1490/1550: a quote that reaches for
  // the "same family" at 80 km is a different window pair and a different pad, not a longer cable.
  const eighty = registry.get('transceiver', 'sfp-plus-10g-bx80-u');
  assert.strictEqual(eighty.rxWavelengthNm, 1550);
});

test('40 km is inside the reach and outside the budget: the loss verdict is the one that fails', function () {
  const down = budget.pointToPoint(circuit(40000), registry);
  // 40.0 km x 0.40 = 16.00 dB + 2 x 0.30 = 16.60; rx 1 - 16.60 = -15.60; headroom 16 - 16.60 = -0.60.
  assert.strictEqual(down.wavelength, '1270');
  close(down.odnLossDb, 16.6, 0.001, 'downstream ODN loss at 1270 nm');
  close(down.rxPowerDbm, -15.6, 0.001, 'downstream receive power');
  close(down.headroomDb, -0.6, 0.001, 'downstream headroom');
  close(down.budgetDb, 16, 0.001, 'launch floor minus sensitivity');
  assert.strictEqual(down.verdict, 'fail');
  assert.ok(down.reasons.some(function (r) { return r.indexOf('exceeds the 16 dB this optic pair can afford') !== -1; }),
    'the pair budget is named: ' + JSON.stringify(down.reasons));
  assert.ok(!down.reasons.some(function (r) { return r.indexOf('reaches') !== -1; }),
    'the 40 km reach check passes, so it must not be the verdict: ' + JSON.stringify(down.reasons));

  const up = budget.pointToPoint(circuit(40000, { direction: 'up' }), registry);
  // 40.0 km x 0.38 = 15.20 dB + 0.60 = 15.80; rx 1 - 15.80 = -14.80; headroom 16 - 15.80 = 0.20.
  assert.strictEqual(up.wavelength, '1330');
  close(up.odnLossDb, 15.8, 0.001, 'upstream ODN loss at 1330 nm');
  close(up.rxPowerDbm, -14.8, 0.001, 'upstream receive power');
  close(up.headroomDb, 0.2, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'fail');
});

test('30 km is marginal on both passes, and each direction is priced at its own window', function () {
  const down = budget.pointToPoint(circuit(30000), registry);
  // 30.0 km x 0.40 = 12.00 + 0.60 = 12.60; rx 1 - 12.60 = -11.60; headroom 16 - 12.60 = 3.40.
  assert.strictEqual(down.wavelength, '1270');
  close(down.odnLossDb, 12.6, 0.001, 'downstream ODN loss');
  close(down.rxPowerDbm, -11.6, 0.001, 'downstream receive power');
  close(down.headroomDb, 3.4, 0.001, 'downstream headroom');
  // Inside the 3 dB margin is not the same as ok: the ok band starts 2 dB above it.
  assert.strictEqual(down.verdict, 'marginal');

  const up = budget.pointToPoint(circuit(30000, { direction: 'up' }), registry);
  // 30.0 km x 0.38 = 11.40 + 0.60 = 12.00; rx 1 - 12.00 = -11.00; headroom 16 - 12.00 = 4.00.
  assert.strictEqual(up.wavelength, '1330');
  close(up.odnLossDb, 12.0, 0.001, 'upstream ODN loss');
  close(up.headroomDb, 4.0, 0.001, 'upstream headroom');
  // The two passes differ by 30 km x 0.02 dB/km = 0.60 dB, not the ~2 dB a 1310/1550 pair shows.
  close(down.odnLossDb - up.odnLossDb, 0.6, 0.001, 'window gap over 30 km');
});

test('a short span is a pad, not a fail: the launch ceiling is 3.7 dB over overload', function () {
  const down = budget.pointToPoint(circuit(500), registry);
  // 0.5 km x 0.40 = 0.20 + 0.60 = 0.80; rx 1 - 0.80 = +0.20 dBm at the floor launch, 0.30 dB inside
  // the +0.50 overload; at the +5 dBm ceiling rx +4.20, i.e. 3.70 dB over.
  close(down.odnLossDb, 0.8, 0.001, '500 m ODN loss');
  close(down.rxPowerDbm, 0.2, 0.001, 'receive power at the floor launch');
  assert.strictEqual(down.verdict, 'ok', 'plenty of headroom over 500 m');
  assert.ok(down.launchWindowPad, 'the ceiling launch still overloads the far end');
  close(down.launchWindowPad.overDb, 3.7, 0.001, 'how far over overload at the top of the window');
  assert.strictEqual(down.launchWindowPad.padDb, 4, 'a pad is a whole number of dB you can buy');
  assert.ok(down.warnings.some(function (w) { return w.indexOf('inline pad') !== -1; }),
    'the warning names the pad: ' + JSON.stringify(down.warnings));
  assert.strictEqual(down.attenuator, null, 'no pad at the floor launch: this is the top-of-window case');
});

test('a catalogue cable still refuses the O-band by name rather than assuming a loss', function () {
  // g652d-loose-12 used to be the example here; since gh#1041 the G.652.D rows publish the
  // O-band, so the case uses G.657.B3 (g657b3-drop-1), a class the source table does not name.
  const err = throws(function () {
    budget.pointToPoint({
      headEnd: { model: 'sfp-plus-10g-bx40-u' },
      cpe: { model: 'sfp-plus-10g-bx40-d' },
      spans: [{ cable: 'g657b3-drop-1', lengthM: 20000 }],
      connectors: 2
    }, registry);
  }, 'publishes no attenuation at 1270 nm', 'a 1270 nm circuit on a cable with no O-band figure');
  // The sentence also names what the cable does publish, so the reader can see the gap is data.
  assert.ok(err.message.indexOf('1310, 1490, 1550') !== -1, err.message);
});

test('pairing is by window, not by reach: the U mates with a D of either rung, never with a U', function () {
  // Cross-reach: the 40 km U against the 10 km D is a legal pair (same windows), and the span is
  // well inside the shorter optic's reach, so it budgets.
  const mixed = budget.pointToPoint(circuit(1000, { cpe: { model: 'sfp-plus-10g-bx10-d' } }), registry);
  assert.strictEqual(mixed.verdict, 'ok');
  assert.strictEqual(mixed.reachM, 10000, 'the shorter optic states the reach');

  const pairRefusal = 'a link needs each receiver on the other end\'s transmit window';
  throws(function () {
    budget.pointToPoint(circuit(1000, { cpe: { model: 'sfp-plus-10g-bx40-u' } }), registry);
  }, pairRefusal, 'U against U');
  throws(function () {
    budget.pointToPoint(circuit(1000, { headEnd: { model: 'sfp-plus-10g-bx40-d' } }), registry);
  }, pairRefusal, 'D against D');
  throws(function () {
    budget.pointToPoint(circuit(1000, { cpe: { model: 'sfp-plus-10g-lr-10km' } }), registry);
  }, pairRefusal, 'a BiDi against a duplex optic');
});

done();
