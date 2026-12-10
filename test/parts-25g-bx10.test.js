'use strict';
// The 25G rung of the single-fibre (BiDi) ladder: the catalogue had 1G and 10G BiDi rows and 25G
// only in duplex (LR/ER/ZR), so a 25G one-strand link could be drawn but not priced. gh#1041 named
// the 1270/1330 families as what most 10G/25G BiDi quotations use; the 10G rows landed in #1042 and
// #1045, and these two rows are the 25G rung. They carry Cisco product figures, not an IEEE class:
// 802.3cp Clause 159 standardises the 40 km single-fibre link (25GBASE-BR40, 1289/1314 nm), not a
// 10 km 1270/1330 device. The O-band cable figure is still missing, so the last assertion here pins
// the refusal that should flip - not be deleted - when a cable sheet printing 1270 and 1330 arrives.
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

test('the 25G 10 km pair is cross-handed and carries the Cisco 25G table, not a class', function () {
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
  assert.ok(u.notes.indexOf('NOT an IEEE 802.3 class') !== -1,
    'a vendor 25G BiDi must not be passed off as a standard class: ' + u.notes);
  assert.ok(d.notes.indexOf('NOT an IEEE 802.3 class') !== -1, d.notes);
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
