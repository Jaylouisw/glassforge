'use strict';
// The 25G rung of the single-fibre (BiDi) ladder: the catalogue had 1G and 10G BiDi rows and 25G
// only in duplex (LR/ER/ZR), so a 25G one-strand link could be drawn but not priced. gh#1041 named
// the 1270/1330 families as what most 10G/25G BiDi quotations use; the 10G rows landed in #1042 and
// #1045, and these two rows are the 25G rung.
//
// THE CLASS IS REAL, THE FIGURES ARE THE SHEET'S. This header used to say the pair carried the
// Cisco table "not an IEEE class", because 802.3cp Clause 159 was read as standardising only the
// 40 km rung (25GBASE-BR40, 1289/1314 nm). It is not: Clause 159 defines 25GBASE-BR10 at 10 km with
// 6.3 dB of maximum channel insertion loss on 1270/1330 nm, and Cisco's own Table 1 lists
// SFP-10/25G-BXD-I and -BXU-I as 25GBASE-BR10 (the 50G sibling row, test/parts-50g-br10.test.js,
// had the clause right from the start). So a test here has to keep BOTH halves: the class the part
// is sold against stays named, and the launch/receive widths stay attributed to the datasheet
// rather than to the clause.
//
// THE O-BAND INPUTS LANDED (gh#1041): every G.652.D / G.657.A1 / G.657.A2 row now publishes 0.47
// dB/km at 1270 nm and 0.40 dB/km at 1330 nm, so the pair prices on the catalogue ladder instead of
// throwing. The refusal the last test pins is the honest remainder of that - a cable class the
// table those keys came from does not name (G.657.B3 here, G.654.E in the catalogue).
const { test, assert, close, throws, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');

// A fixture cable that publishes the O-band, so the pair has an input to price against. It is not a
// catalogue part and claims no product: it borrows the 0.40/0.38 shape of the drop ladder's TEC
// ceiling only so the arithmetic below has numbers, exactly as test/parts-10g-bx10-o-band.test.js does.
const fixtureRegistry = new parts.Registry(
  parts.loadSpecs().specs.concat([
    {
      kind: 'cable', model: 'fixture-o-band-loose', label: 'Fixture: O-band loose tube',
      fiberCount: 12, fibersPerTube: 12, construction: 'loose-tube', use: ['feeder'], drumM: 2000,
      attenuationDbPerKm: { '1270': 0.4, '1310': 0.35, '1330': 0.38, '1490': 0.22, '1550': 0.21 },
      sourceUrl: 'https://example.invalid/fixture-o-band-loose'
    }
  ])
);

function circuit(overrides) {
  return Object.assign({
    headEnd: { model: 'sfp28-25g-bx10-u' },
    cpe: { model: 'sfp28-25g-bx10-d' },
    spans: [{ cable: 'fixture-o-band-loose', lengthM: 1000 }],
    splices: 0,
    connectors: 0
  }, overrides || {});
}

test('the 25G 10 km pair is cross-handed, sold as 25GBASE-BR10, on the Cisco 25G table', function () {
  const specs = parts.loadSpecs().specs;
  const u = specs.filter(function (s) { return s.model === 'sfp28-25g-bx10-u'; })[0];
  const d = specs.filter(function (s) { return s.model === 'sfp28-25g-bx10-d'; })[0];
  assert.ok(u && d, 'both ends of the pair are in the catalogue');
  assert.strictEqual(u.speedMbps, 25000, 'the 25G rung, not the 10G one');
  assert.strictEqual(d.speedMbps, 25000);
  assert.strictEqual(u.txWavelengthNm, 1270, 'the U end launches the low window');
  assert.strictEqual(u.rxWavelengthNm, 1330);
  assert.strictEqual(d.txWavelengthNm, 1330, 'the D end is the mirror image');
  assert.strictEqual(d.rxWavelengthNm, 1270);
  assert.strictEqual(u.wavelengthNm, undefined, 'two window shapes are never both (gh#157)');
  assert.strictEqual(d.wavelengthNm, undefined);
  assert.strictEqual(u.reachM, 10000, 'the sheet 10 km class length');
  assert.strictEqual(d.reachM, 10000);
  // Cisco C78-736950-16 Table 4, 25G row: average launch -7.0..+2.0 dBm, average receive -15.0..+2.0.
  assert.strictEqual(u.txPowerDbmMin, -7);
  assert.strictEqual(u.txPowerDbmMax, 2);
  assert.strictEqual(u.rxSensitivityDbm, -15);
  assert.strictEqual(u.rxOverloadDbm, 2);
  assert.strictEqual(d.txPowerDbmMin, -7);
  assert.strictEqual(d.rxSensitivityDbm, -15);
  assert.strictEqual(u.polish, 'upc', 'simplex LC/UPC mates the UPC connector rows');
  assert.ok(u.sourceUrl.indexOf('https://') === 0, u.sourceUrl);
  assert.strictEqual(u.sourceUrl, d.sourceUrl, 'one sheet covers both directions of this module');
  // This used to require the phrase 'NOT an IEEE 802.3 class', because both notes said 802.3cp
  // Clause 159 standardised only the 40 km rung. It does not: Clause 159 defines 25GBASE-BR10 at
  // 10 km with 6.3 dB of maximum channel insertion loss on 1270/1330 nm, and Cisco's own Table 1
  // lists SFP-10/25G-BXU-I / -BXD-I as 25GBASE-BR10. The guard is now the honest pair of
  // assertions: the note names the class the part is sold against AND says the figures are the
  // sheet's, not the clause's - so an edit can neither pass a vendor part off as a class limit nor
  // quietly drop the class the part is sold as.
  ['u', 'd'].forEach(function (end) {
    const note = end === 'u' ? u.notes : d.notes;
    assert.ok(note.indexOf('25GBASE-BR10') !== -1, 'the class it is sold against: ' + note);
    assert.ok(note.indexOf('not the clause') !== -1, "the figures are the sheet's, not the clause's: " + note);
    assert.strictEqual(note.indexOf('NOT an IEEE 802.3 class'), -1,
      'Clause 159 defines 25GBASE-BR10 too, so the blanket denial is gone: ' + note);
  });
  assert.ok(u.notes.indexOf('purchased') !== -1 && d.notes.indexOf('purchased') !== -1,
    'both notes carry the replace-with-the-part-bought caveat');
});

test('the pair budgets 8.0 dB, one window per direction, over a cable that publishes the O-band', function () {
  // 1.0 km, no joints, no matings.
  //   downstream launches 1270: 1.0 x 0.40 = 0.40 dB -> receive -7.0 - 0.40 = -7.40 dBm
  //     headroom -7.40 - (-15.0) = 7.60 dB; the pair budgets -7.0 - (-15.0) = 8.00 dB
  //   upstream launches 1330: 1.0 x 0.38 = 0.38 dB -> receive -7.38 dBm, headroom 7.62 dB
  const down = budget.pointToPoint(circuit(), fixtureRegistry);
  assert.strictEqual(down.wavelength, '1270');
  close(down.budgetDb, 8, 0.001, 'link budget');
  close(down.odnLossDb, 0.4, 0.001, 'downstream ODN loss');
  close(down.rxPowerDbm, -7.4, 0.001, 'downstream receive power');
  close(down.headroomDb, 7.6, 0.001, 'downstream headroom');
  assert.strictEqual(down.verdict, 'ok');

  const up = budget.pointToPoint(circuit({ direction: 'up' }), fixtureRegistry);
  assert.strictEqual(up.wavelength, '1330', 'upstream is priced at the other window of the same strand');
  close(up.odnLossDb, 0.38, 0.001, 'upstream ODN loss');
  close(up.headroomDb, 7.62, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'ok');
});

test('the printed 10 km fails its own loss budget on G.652.D, and the note says 9.4 km', function () {
  // The 1270 nm direction is the binding one, on g652d-loose-12 (0.47 dB/km at 1270 nm) with two
  // SC/APC matings (2 x 0.30 = 0.60 dB):
  //   10 km: ODN 4.70 + 0.60 = 5.30 dB -> receive -7.0 - 5.30 = -12.30 dBm
  //          headroom -12.30 - (-15.0) = 2.70 dB, 0.30 dB short of the 3 dB margin -> fail
  //    9 km: 4.23 + 0.60 = 4.83 dB -> headroom 8.00 - 4.83 = 3.17 dB -> marginal
  //          3 dB is reached at (5.00 - 0.60) / 0.47 = 9.36 km, so 9.4 km is the last pass.
  const catalogue = new parts.Registry(parts.loadSpecs().specs);
  function verdict(lengthM) {
    return budget.pointToPoint(circuit({
      spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }], connectors: 2
    }), catalogue);
  }
  const ten = verdict(10000);
  assert.strictEqual(ten.wavelength, '1270', 'the U end launches the window its span is priced at');
  close(ten.odnLossDb, 5.3, 0.001, '10 km at 0.47 dB/km plus two matings');
  close(ten.headroomDb, 2.7, 0.001, 'the printed 10 km is 0.30 dB short of the margin');
  assert.strictEqual(ten.verdict, 'fail', 'a BR10 link at its own class length does not clear the margin');
  const nine = verdict(9000);
  close(nine.headroomDb, 3.17, 0.001, '9 km still reads marginal');
  assert.strictEqual(nine.verdict, 'marginal');
});

test('two U ends are refused, and so is a 25G end against a 10G partner', function () {
  throws(function () {
    budget.pointToPoint(circuit({ cpe: { model: 'sfp28-25g-bx10-u' } }), fixtureRegistry);
  }, 'cannot hear each other', 'two U ends both launch 1270 nm');
  // The window pair lines up (25G D hears 1270, 10G U launches 1270) but one side runs at half
  // the rate, which is a refusal of its own - a link is one rate end to end.
  throws(function () {
    budget.pointToPoint(circuit({ cpe: { model: 'sfp-plus-10g-bx10-u' } }), fixtureRegistry);
  }, 'different rates', '25G against a 10G end');
});

test('over a cable with no O-band figure the budget still refuses by naming 1270 nm', function () {
  // This used to run over g652d-loose-12, because no catalogue cable published the O-band. The
  // default ladder does now (gh#1041), so the case moved to G.657.B3 (g657b3-drop-1), a class the
  // IEEE table those keys came from does not name: the 25G row is selectable, the circuit is
  // refused because the cable has no O-band figure, and the sentence names the cable, the window
  // asked for and the windows it does publish (SPEC section 8).
  const catalogue = new parts.Registry(parts.loadSpecs().specs);
  let message = null;
  try {
    budget.pointToPoint(circuit({ spans: [{ cable: 'g657b3-drop-1', lengthM: 1000 }] }), catalogue);
  } catch (err) { message = String(err && err.message); }
  assert.ok(message !== null, 'expected a refusal, got a budget');
  assert.ok(message.indexOf('publishes no attenuation at 1270 nm') !== -1, message);
  assert.ok(message.indexOf('1310, 1490, 1550') !== -1, message);
});
done();
