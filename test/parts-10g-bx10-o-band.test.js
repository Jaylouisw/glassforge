'use strict';
// The O-band, 1270/1330 nm: the window pair a single-fibre (BiDi) 10G circuit runs on, and the
// catalogue rows that name it (gh#1041).
//
// The bug this suite closes: the transceiver ladder had 1490/1550 and 1310/1490 pairs only, and the
// window whitelist in engine/parts.js held 1310/1490/1550, so a 1270 nm optic was refused as an
// "unknown wavelength" before any cable was consulted - a whitelist gap pretending to be a data gap.
// The whitelist now carries the O-band, and what is left is an honest data gap: no cable sheet this
// catalogue cites prints an O-band figure, so a link over the drop ladder is still refused, but by
// the sentence that names the window and the windows the cable does publish. That refusal is
// asserted here too - a future run that adds the keys should flip this test, not delete it.
const { test, assert, close, throws, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');

const fixtureRegistry = new parts.Registry(
  parts.loadSpecs().specs.concat([
    // A fixture cable that publishes the O-band. It is not a catalogue part and claims no product:
    // 0.40 at 1270 and 0.38 at 1330 are the shape of the TEC 85200:2022 ceiling for a G.657.A2 drop
    // (at 1270 nm <= 0.40; 1285-1360 nm <= 0.38), carried here only so the arithmetic has an input.
    {
      kind: 'cable', model: 'fixture-o-band-drop', label: 'Fixture: O-band drop',
      fiberCount: 2, construction: 'tight-buffer', use: ['drop'], drumM: 800,
      attenuationDbPerKm: { '1270': 0.4, '1310': 0.35, '1330': 0.38, '1490': 0.22, '1550': 0.21 },
      sourceUrl: 'https://example.invalid/fixture-o-band-drop'
    }
  ])
);

function circuit(overrides) {
  return Object.assign({
    headEnd: { model: 'sfp-plus-10g-bx10-u' },
    cpe: { model: 'sfp-plus-10g-bx10-d' },
    spans: [{ cable: 'fixture-o-band-drop', lengthM: 2000 }],
    splices: 0,
    connectors: 0
  }, overrides || {});
}

test('the 10 km BiDi pair is cross-handed across the O-band and states no single window', function () {
  const specs = parts.loadSpecs().specs;
  const u = specs.filter(function (s) { return s.model === 'sfp-plus-10g-bx10-u'; })[0];
  const d = specs.filter(function (s) { return s.model === 'sfp-plus-10g-bx10-d'; })[0];
  assert.ok(u && d, 'both ends of the pair are in the catalogue');
  assert.strictEqual(u.txWavelengthNm, 1270, 'the U end launches the low window');
  assert.strictEqual(u.rxWavelengthNm, 1330, 'and hears the high one');
  assert.strictEqual(d.txWavelengthNm, 1330, 'the D end is the mirror image');
  assert.strictEqual(d.rxWavelengthNm, 1270);
  assert.strictEqual(u.wavelengthNm, undefined, 'two shapes are never both (gh#157)');
  assert.strictEqual(d.wavelengthNm, undefined);
  assert.strictEqual(u.speedMbps, 10000);
  assert.strictEqual(u.reachM, 10000, '10GBASE-BX10 is the 10 km rung, not the 40 or the 80');
  assert.ok(u.sourceUrl.indexOf('https://') === 0, 'a transceiver row names its sheet');
  assert.ok(d.sourceUrl.indexOf('https://') === 0);
  assert.notStrictEqual(u.sourceUrl, d.sourceUrl, 'each direction cites the sheet it was read from');
  // The figures the headroom verdict is computed from, straight off the datasheet table.
  assert.strictEqual(u.txPowerDbmMin, -8.2);
  assert.strictEqual(u.txPowerDbmMax, 0.5);
  assert.strictEqual(u.rxSensitivityDbm, -14.4);
  assert.strictEqual(u.rxOverloadDbm, 0.5);
});

test('a cable may publish the O-band, and an unknown window is still refused by name', function () {
  const base = {
    kind: 'cable', model: 'probe-cable', label: 'Probe', fiberCount: 2,
    sourceUrl: 'https://example.invalid/probe-cable'
  };
  const good = parts.validateSpec(Object.assign({}, base, {
    attenuationDbPerKm: { '1270': 0.4, '1330': 0.38 }
  }));
  const goodErrors = (good.issues || []).filter(function (i) { return i.level === 'error'; });
  assert.strictEqual(goodErrors.length, 0, JSON.stringify(goodErrors));

  const bad = parts.validateSpec(Object.assign({}, base, {
    attenuationDbPerKm: { '1270': 0.4, '1500': 0.4 }
  }));
  const windowError = (bad.issues || []).filter(function (i) {
    return i.level === 'error' && i.field === 'attenuationDbPerKm.1500';
  })[0];
  assert.ok(windowError, 'a window nobody taught the catalogue is an error: ' + JSON.stringify(bad.issues));
  assert.ok(windowError.message.indexOf('1270, 1310, 1330, 1490, 1550') !== -1,
    'the refusal must name the windows that exist: ' + windowError.message);
});

test('a 1270/1330 link answers a verdict instead of throwing, one window per direction', function () {
  // 2.0 km, no joints, no matings.
  //   downstream launches 1270: 2.0 x 0.40 = 0.80 dB -> receive -8.2 - 0.80 = -9.00 dBm
  //     headroom -9.00 - (-14.4) = 5.40 dB; the pair budgets -8.2 - (-14.4) = 6.20 dB, 5.40 left
  //   upstream launches 1330: 2.0 x 0.38 = 0.76 dB -> receive -8.96 dBm, headroom 5.44 dB
  //   the ok band starts at margin + 2 = 5 dB, and both directions clear it
  const down = budget.pointToPoint(circuit(), fixtureRegistry);
  assert.strictEqual(down.wavelength, '1270', 'downstream is priced at the window the U end launches');
  close(down.odnLossDb, 0.8, 0.001, 'downstream ODN loss (2.0 km x 0.40)');
  close(down.rxPowerDbm, -9, 0.001, 'downstream receive power');
  close(down.headroomDb, 5.4, 0.001, 'downstream headroom');
  assert.strictEqual(down.verdict, 'ok');

  const up = budget.pointToPoint(circuit({ direction: 'up' }), fixtureRegistry);
  assert.strictEqual(up.wavelength, '1330', 'upstream is priced at the other window of the same strand');
  close(up.odnLossDb, 0.76, 0.001, 'upstream ODN loss (2.0 km x 0.38)');
  close(up.headroomDb, 5.44, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'ok');
});

test('two U ends are refused: both launch 1270 and neither can hear the other', function () {
  throws(function () {
    budget.pointToPoint(circuit({ cpe: { model: 'sfp-plus-10g-bx10-u' } }), fixtureRegistry);
  }, 'cannot hear each other', 'a pair that is not cross-handed');
});

test('over a cable with no O-band figure the budget refuses by naming the window, not by defaulting', function () {
  // This assertion used to run over g657a2-drop-2 and g652d-loose-12, and it was right then: the
  // catalogue published 1310/1490/1550 on every cable. gh#1041 has since put the O-band keys on the
  // G.652.D and G.657.A1/A2 rows, so the example moved to a class the IEEE table those keys came
  // from does not name - G.657.B3 (g657b3-drop-1) - rather than deleting the case. A 1270 nm launch
  // over it is still a refusal - a missing figure stays missing - but the sentence says the cable,
  // the window and the windows it does publish, which is the difference between a data gap and a
  // mystery.
  const catalogue = new parts.Registry(parts.loadSpecs().specs);
  let message = null;
  try {
    budget.pointToPoint(circuit({ spans: [{ cable: 'g657b3-drop-1', lengthM: 200 }] }), catalogue);
  } catch (err) { message = String(err && err.message); }
  assert.ok(message !== null, 'expected a refusal, got a budget');
  assert.ok(message.indexOf('publishes no attenuation at 1270 nm') !== -1,
    'the refusal must name the window: ' + message);
  assert.ok(message.indexOf('1310, 1490, 1550') !== -1,
    'and says what the cable does publish: ' + message);
});


test('a PON is still refused in the O-band: the carriers did not widen with the windows', function () {
  // Widening WAVELENGTHS must not widen the PON carrier rule. A GPON downstream is 1490 nm (or 1550
  // for an RF overlay) and upstream is 1310 nm; 1270 is a legal *window* the catalogue can now hold,
  // and still not a carrier this plant transmits on.
  const message = (function () {
    try {
      budget.opticalBudget({
        olt: { model: 'gpon-c-plus-8' },
        ont: { model: 'gpon-ont-4ge' },
        wavelength: '1270',
        spans: [{ cable: 'fixture-o-band-drop', lengthM: 1000 }]
      }, fixtureRegistry);
    } catch (err) { return String(err && err.message); }
    return null;
  })();
  assert.ok(message !== null, 'a PON budgeted at 1270 nm must be refused');
  assert.ok(message.indexOf('not 1270 nm') !== -1, 'the refusal must name the carrier rule: ' + message);
});
done();
