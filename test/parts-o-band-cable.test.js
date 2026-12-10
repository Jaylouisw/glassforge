'use strict';
// The O-band keys on the cable catalogue (gh#1041, catalogue half).
//
// What was wrong: every cable row published 1310/1490/1550 only, so a 10G/25G single-fibre (BiDi)
// circuit - the 1270 nm U end against the 1330 nm D end - validated as rows and then threw
// "publishes no attenuation at 1270 nm" on every span it rode. That refusal was correct (SPEC 8: a
// missing figure stays missing) and the fix belonged in the data, not in the budget.
//
// Where the figures come from: the O-band cable-attenuation table IEEE P802.3ca completed as
// Table 141-15 - 0.47 dB/km over 1260-1280 nm, 0.40 dB/km over 1290-1360 nm for "IEC 60793-2-50
// B-652.D and B-657.A1/A2 SMF; ITU-T G.652.D and G.657.A SMF". Its own footnote says those two
// cells were CALCULATED with G.650.1's spectral model from a 0.4 dB/km at 1310 nm fibre and that all
// values but dispersion are informative, so the rows' notes carry them as a standard's worst-case
// ceiling, not a measurement, and above the 0.35 dB/km the same rows print at 1310.
//
// What this suite pins: the classes that table names carry both keys at those two figures; the two
// classes it does not name (G.654.E, a C-band long-haul glass, and G.657.B3) carry neither, because
// a figure nobody published would be invented; and a 1270/1330 circuit over a catalogue cable now
// answers a verdict in both directions.
const { test, assert, close, throws, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');

const specs = parts.loadSpecs().specs;
const registry = new parts.Registry(specs);
const NAMED = ['G.652.D', 'G.657.A1', 'G.657.A2'];
const UNNAMED = ['G.654.E', 'G.657.B3'];

test('every cable class the O-band table names publishes both windows at its ceilings', function () {
  const rows = specs.filter(function (s) { return s.kind === 'cable' && NAMED.indexOf(s.fiberStandard) !== -1; });
  assert.ok(rows.length >= 80, 'the ladder is the bulk of the catalogue: ' + rows.length);
  for (const row of rows) {
    const att = row.attenuationDbPerKm;
    assert.strictEqual(att['1270'], 0.47, row.model + ': 1260-1280 nm cell of the table');
    assert.strictEqual(att['1330'], 0.4, row.model + ': 1290-1360 nm cell of the table');
    // The three PON windows are untouched by this change - a 1490/1310 budget must read the same
    // figures it did before the O-band arrived.
    assert.ok(att['1310'] > 0 && att['1490'] > 0 && att['1550'] > 0, row.model + ' keeps its PON windows');
    assert.ok(/Table 141-15/.test(row.notes) && /1270/.test(row.notes),
      row.model + ' names where the O-band figure came from');
  }
});

test('a class the table does not name carries no O-band key - the figure is not extrapolated', function () {
  // G.654.E is specified 1530-1625 nm (a C-band long-haul glass) and G.657.B3 is the ultra-bend
  // class the table leaves out; writing 0.47/0.40 on either would be a number no sheet published,
  // which is exactly the defaulting SPEC 8 forbids.
  const rows = specs.filter(function (s) { return s.kind === 'cable' && UNNAMED.indexOf(s.fiberStandard) !== -1; });
  assert.ok(rows.length >= 5, 'both unnamed classes are still in the catalogue: ' + rows.length);
  for (const row of rows) {
    assert.strictEqual(row.attenuationDbPerKm['1270'], undefined, row.model + ' invents no 1270 figure');
    assert.strictEqual(row.attenuationDbPerKm['1330'], undefined, row.model + ' invents no 1330 figure');
  }
});

test('a 10G BiDi circuit over the catalogue drop rung now answers a verdict, both directions', function () {
  // 2.0 km of g657a2-drop-2, no joints, no matings, the 10GBASE-BX10 pair (6.2 dB of budget).
  //   downstream, 1270 nm: 2.0 km x 0.47 = 0.94 dB -> receive -8.2 - 0.94 = -9.14 dBm
  //     headroom -9.14 - (-14.4) = 5.26 dB, and the ok band starts at margin 3 + 2 = 5 dB
  //   upstream, 1330 nm:   2.0 km x 0.40 = 0.80 dB -> receive -8.2 - 0.80 = -9.00 dBm
  //     headroom -9.00 - (-14.4) = 5.40 dB
  const circuit = {
    headEnd: { model: 'sfp-plus-10g-bx10-u' },
    cpe: { model: 'sfp-plus-10g-bx10-d' },
    spans: [{ cable: 'g657a2-drop-2', lengthM: 2000 }],
    splices: 0,
    connectors: 0
  };
  const down = budget.pointToPoint(circuit, registry);
  assert.strictEqual(down.wavelength, '1270', 'downstream is priced at the window the U end launches');
  close(down.odnLossDb, 0.94, 0.001, 'downstream ODN loss (2.0 x 0.47)');
  close(down.rxPowerDbm, -9.14, 0.001, 'downstream receive power');
  close(down.headroomDb, 5.26, 0.001, 'downstream headroom');
  assert.strictEqual(down.verdict, 'ok');

  const up = budget.pointToPoint(Object.assign({}, circuit, { direction: 'up' }), registry);
  assert.strictEqual(up.wavelength, '1330', 'upstream is priced at the other window of the same strand');
  close(up.odnLossDb, 0.8, 0.001, 'upstream ODN loss (2.0 x 0.40)');
  close(up.headroomDb, 5.4, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'ok');
});

test('the 25G BiDi pair prices the feeder rung it will actually ride', function () {
  // 1.0 km of g652d-loose-12. The Cisco 25G row launches -7 dBm into a -15 dBm receiver, 8.0 dB of
  // budget, so downstream headroom is 8.0 - 1.0 x 0.47 = 7.53 dB and upstream 8.0 - 0.40 = 7.60 dB.
  const circuit = {
    headEnd: { model: 'sfp28-25g-bx10-u' },
    cpe: { model: 'sfp28-25g-bx10-d' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }],
    splices: 0,
    connectors: 0
  };
  const down = budget.pointToPoint(circuit, registry);
  close(down.odnLossDb, 0.47, 0.001, '25G downstream ODN loss (1.0 x 0.47)');
  close(down.headroomDb, 7.53, 0.001, '25G downstream headroom (8.0 - 0.47)');
  assert.strictEqual(down.verdict, 'ok');
  const up = budget.pointToPoint(Object.assign({}, circuit, { direction: 'up' }), registry);
  close(up.odnLossDb, 0.4, 0.001, '25G upstream ODN loss (1.0 x 0.40)');
  close(up.headroomDb, 7.6, 0.001, '25G upstream headroom (8.0 - 0.40)');
  assert.strictEqual(up.verdict, 'ok');
});

test('the PON windows are unchanged: a GPON budget reads the same figures it did before', function () {
  // 1.0 km of g652d-loose-24 downstream at 1490: 0.22 dB. The O-band keys must not have entered the
  // PON path through a "pick any window" shortcut - the carrier is still what the plant transmits.
  const down = budget.opticalBudget({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    direction: 'down',
    spans: [{ cable: 'g652d-loose-24', lengthM: 1000 }]
  }, registry);
  close(down.odnLossDb, 0.22, 0.001, 'downstream 1490 nm fibre loss (1.0 x 0.22)');
});
test('a BiDi circuit over a cable that publishes no O-band is refused by name, not priced at zero', function () {
  // The other half of gh#1041: the five rows the O-band table does not name carry no key on purpose,
  // so a 1270/1330 pair over one of them must reach the budget and be refused with the window named -
  // never defaulted to 0 dB/km, which would price a whole circuit at a window no sheet published and
  // make a BiDi span look shorter than it is. Measured on main @ 58960da: the message is
  // 'cable "g654e-txf-12" publishes no attenuation at 1270 nm (it publishes 1550 nm) - refusing to assume a fibre loss'.
  const unnamed = specs.filter(function (s) { return s.kind === 'cable' && UNNAMED.indexOf(s.fiberStandard) !== -1; });
  assert.ok(unnamed.length >= 5, 'both unnamed classes are still in the catalogue: ' + unnamed.length);
  for (const row of unnamed) {
    const circuit = {
      headEnd: { model: 'sfp-plus-10g-bx10-u' },
      cpe: { model: 'sfp-plus-10g-bx10-d' },
      spans: [{ cable: row.model, lengthM: 1000 }],
      splices: 0,
      connectors: 0
    };
    throws(function () { budget.pointToPoint(circuit, registry); },
      'publishes no attenuation at 1270 nm', row.model + ' refuses the downstream 1270 nm window');
    throws(function () { budget.pointToPoint(Object.assign({}, circuit, { direction: 'up' }), registry); },
      'publishes no attenuation at 1330 nm', row.model + ' refuses the upstream 1330 nm window');
  }
  // The refusal lists the windows the row does hold, so the reader can see what the cable is worth:
  // a G.654.E row answers 'it publishes 1550 nm', a G.657.B3 row names its three PON windows.
  const txf = throws(function () {
    budget.pointToPoint({ headEnd: { model: 'sfp-plus-10g-bx10-u' }, cpe: { model: 'sfp-plus-10g-bx10-d' },
      spans: [{ cable: 'g654e-txf-12', lengthM: 1000 }], splices: 0, connectors: 0 }, registry);
  }, 'it publishes 1550 nm', 'the refusal lists the windows the row holds');
  assert.ok(/refusing to assume a fibre loss/.test(txf.message), 'the refusal says why it will not default');
});

done();
