'use strict';
// The 50G rung of the single-fibre (BiDi) ladder. The catalogue's 50G rows were all duplex
// (qsfp28-50g-lr-10km, -fr-2km, -er-40km, -zr-80km), so a 50G circuit with one strand in the duct
// had no optic: IEEE 802.3cp-2021 Clause 160 standardises 50GBASE-BR10 - one 26.5625 GBd PAM4
// carrier, 10 km, 6.3 dB of channel insertion loss, 1270 nm one way and 1330 nm the other. Those two
// windows are exactly the O-band pair gh#1041 gave every cable, which is what makes the row
// budgetable: the assertions below run on the catalogue cable, not a fixture, because g652d-loose-12
// publishes 0.47 dB/km at 1270 and 0.40 at 1330.
const { test, assert, close, throws, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');

const registry = new parts.Registry(parts.loadSpecs().specs);

// Site A (head end, downstream) on the U end, site B on the D end; two SC/APC matings, no joints.
function circuit(overrides) {
  return Object.assign({
    headEnd: { model: 'qsfp28-50g-br10-u' },
    cpe: { model: 'qsfp28-50g-br10-d' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 10000 }],
    connectors: { model: 'sc-apc', count: 2 },
    splices: 0
  }, overrides || {});
}

test('the 50G pair is cross-handed and carries the 50GBASE-BR10 figures', function () {
  const specs = parts.loadSpecs().specs;
  const u = specs.filter(function (s) { return s.model === 'qsfp28-50g-br10-u'; })[0];
  const d = specs.filter(function (s) { return s.model === 'qsfp28-50g-br10-d'; })[0];
  assert.ok(u && d, 'both ends of the pair are in the catalogue');
  assert.strictEqual(u.speedMbps, 50000, 'the 50G rung, the one the catalogue had only in duplex');
  assert.strictEqual(d.speedMbps, 50000);
  assert.strictEqual(u.txWavelengthNm, 1270, 'the -U end launches the low window (802.3cp BR10)');
  assert.strictEqual(u.rxWavelengthNm, 1330);
  assert.strictEqual(d.txWavelengthNm, 1330, 'the -D end is the mirror image');
  assert.strictEqual(d.rxWavelengthNm, 1270);
  assert.strictEqual(u.wavelengthNm, undefined, 'two window shapes are never both (gh#157)');
  assert.strictEqual(d.wavelengthNm, undefined);
  assert.strictEqual(u.reachM, 10000, 'BR10 is the 10 km class length');
  assert.strictEqual(d.reachM, 10000);
  // Smartoptics datasheet 5.0, SO-QSFP28-50GE-BX10D-2733 / -3327: average output per lane
  // -4.5..+4.2 dBm, receiver minimum input -10.8 dBm, receiver overload +4.2 dBm. The same four
  // figures run through the HUBER+SUHNER CQB-700A07, Gigalight GBS-3327500-LRT and E-link rows.
  assert.strictEqual(u.txPowerDbmMin, -4.5);
  assert.strictEqual(u.txPowerDbmMax, 4.2);
  assert.strictEqual(u.rxSensitivityDbm, -10.8);
  assert.strictEqual(u.rxOverloadDbm, 4.2);
  assert.strictEqual(d.txPowerDbmMin, -4.5);
  assert.strictEqual(d.rxSensitivityDbm, -10.8);
  assert.strictEqual(u.polish, 'upc', 'simplex LC/PC mates the UPC connector rows');
  assert.ok(u.sourceUrl.indexOf('https://') === 0, u.sourceUrl);
  assert.strictEqual(u.sourceUrl, d.sourceUrl, 'one sheet covers both directions of this pair');
  assert.ok(u.notes.indexOf('802.3cp Clause 160') !== -1, 'the note names the clause that defines BR10');
  assert.ok(u.notes.indexOf('REQUIRES FEC') !== -1, 'the 50G pre-FEC caveat is stated: ' + u.notes);
  assert.ok(u.notes.indexOf('purchased') !== -1 && d.notes.indexOf('purchased') !== -1,
    'both notes carry the replace-with-the-part-bought caveat');
});

test('the pair budgets 6.3 dB of channel loss on a cable that publishes both O-band windows', function () {
  // 10 km of g652d-loose-12, two SC/APC matings (2 x 0.30 = 0.60 dB).
  //   downstream launches 1270 at 0.47: ODN 4.70 + 0.60 = 5.30 -> receive -9.80, headroom 1.00
  //   upstream   launches 1330 at 0.40: ODN 4.00 + 0.60 = 4.60 -> receive -9.10, headroom 1.70
  const down = budget.pointToPoint(circuit(), registry);
  assert.strictEqual(down.wavelength, '1270');
  close(down.budgetDb, 6.3, 0.001, 'launch floor -4.5 minus sensitivity -10.8, the class channel loss');
  close(down.odnLossDb, 5.3, 0.001, '10 x 0.47 + 0.60');
  close(down.rxPowerDbm, -9.8, 0.001, '-4.5 - 5.30');
  close(down.headroomDb, 1, 0.001, '-9.80 against -10.80');
  assert.strictEqual(down.verdict, 'fail', '1.0 dB of reserve is under the 3 dB default margin');
  assert.ok(down.reasons.join(' ').indexOf('design margin') !== -1, down.reasons);
  assert.ok(down.reasons.join(' ').indexOf('reaches') === -1, 'inside reach, out of margin: ' + down.reasons);

  const up = budget.pointToPoint(circuit({ direction: 'up' }), registry);
  assert.strictEqual(up.wavelength, '1330', 'upstream is priced at the other window of the same strand');
  close(up.odnLossDb, 4.6, 0.001, '10 x 0.40 + 0.60');
  close(up.rxPowerDbm, -9.1, 0.001, '-4.5 - 4.60');
  close(up.headroomDb, 1.7, 0.001, '-9.10 against -10.80');
  assert.strictEqual(up.verdict, 'fail', 'the cheaper direction is still under the margin');

  // The same 6.3 dB is 50GBASE-LR's channel loss at 1310 nm - BR10 is a BiDi LR1, not a new budget.
  const lr = registry.get('transceiver', 'qsfp28-50g-lr-10km');
  close(lr.txPowerDbmMin - lr.rxSensitivityDbm, 6.3, 0.001, '50GBASE-LR spends the same 6.3 dB');
});

test('the ok band ends at 1.49 km downstream, and a short span needs no pad', function () {
  // margin + 2 dB = 5.0 dB of headroom, so ODN <= 6.3 - 5.0 = 1.3 dB, and (1.3 - 0.60) / 0.47 = 1.49 km.
  const inside = budget.pointToPoint(circuit({ spans: [{ cable: 'g652d-loose-12', lengthM: 1490 }] }), registry);
  close(inside.odnLossDb, 1.3, 0.001, '1.49 x 0.47 + 0.60');
  close(inside.headroomDb, 5, 0.001, '6.30 - 1.30');
  assert.strictEqual(inside.verdict, 'ok', '5.00 dB of headroom is the top of the ok band');
  const past = budget.pointToPoint(circuit({ spans: [{ cable: 'g652d-loose-12', lengthM: 2000 }] }), registry);
  close(past.headroomDb, 4.76, 0.001, '6.30 - (2.0 x 0.47 + 0.60)');
  assert.strictEqual(past.verdict, 'marginal', 'between the margin and margin + 2');

  // The launch ceiling +4.2 dBm equals the receive maximum, so the loudest short span still lands
  // under overload: 500 m spends 0.835 dB, so receive is 4.2 - 0.835 = 3.365 dBm against 4.2.
  const loud = budget.pointToPoint(circuit({
    spans: [{ cable: 'g652d-loose-12', lengthM: 500 }], txDbm: 4.2
  }), registry);
  close(loud.odnLossDb, 0.835, 0.001, '0.5 x 0.47 + 0.60');
  close(loud.rxPowerDbm, 3.37, 0.001, '4.2 - 0.835 = 3.365, reported at two places');
  assert.strictEqual(loud.verdict, 'ok');
  assert.ok(loud.reasons.join(' ').indexOf('pad') === -1, 'no attenuator is asked for: ' + loud.reasons);
});

test('two U ends are refused, a 25G partner is refused, and 10,001 m is out of reach', function () {
  throws(function () {
    budget.pointToPoint(circuit({ cpe: { model: 'qsfp28-50g-br10-u' } }), registry);
  }, 'cannot hear each other', 'two U ends both launch 1270 nm');
  throws(function () {
    budget.pointToPoint(circuit({ cpe: { model: 'sfp28-25g-bx10-d' } }), registry);
  }, 'different rates', 'a 25G end against a 50G end');
  // The reach is the sheet's 10 km even though both windows have figures: 10,001 m names it.
  const over = budget.pointToPoint(circuit({ spans: [{ cable: 'g652d-loose-12', lengthM: 10001 }] }), registry);
  assert.strictEqual(over.verdict, 'fail');
  assert.ok(over.reasons.join(' ').indexOf('reaches 10000 m') !== -1, over.reasons);
});
done();
