'use strict';
// The catalogue's 10 Gb/s single-fibre pair: sfp-plus-10g-bx80-u / -d (gh#1006). The single-fibre
// ladder stopped at 1 Gb/s, so a site-to-site circuit over one leased or already-pulled strand could
// be planned at gigabit and not at ten. The rows are one vendor data sheet (FS SFP-10G-BX80, types A
// and B): launch 0..+5 dBm, sensitivity -22 dBm, overload -7 dBm, 80 km, 1490 nm one way and 1550 nm
// back. 10GBASE-BX80 is not an IEEE class, so this suite tests the rows and the arithmetic they drive.
//
// The band is the interesting part: a 22 dB width shifted two dB up from the 1G BX80 pair, so the
// short end is refused on overload where the 1G pair only warns, and the declared 80 km is marginal
// in both directions rather than ok.
const { test, assert, close, throws, done } = require('./harness');
const engine = require('../engine');

const budget = engine.budget;
const link = engine.link;
const registry = engine.createRegistry();

// 80 km of G.652.D loose tube, no joints, two SC/APC matings.
//   fibre    80 x 0.22 = 17.60 (1490 nm) or 80 x 0.21 = 16.80 (1550 nm)
//   matings  2 x 0.30 = 0.60
//   -> ODN 18.20 dB down, 17.40 dB up; receive is the launch floor 0 minus the ODN.
//   budget = 0 - (-22) = 22.00 dB, so headroom is 3.80 dB down and 4.60 dB up. The ok band starts at
//   margin + 2 = 5 dB, so both read marginal - the pair is honest about its declared reach.
function circuit(overrides) {
  return Object.assign({
    headEnd: { model: 'sfp-plus-10g-bx80-u' },
    cpe: { model: 'sfp-plus-10g-bx80-d' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 80000 }],
    splices: 0,
    connectors: 2
  }, overrides || {});
}

function at(lengthM, direction) {
  const opts = { spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }] };
  if (direction) opts.direction = direction;
  return budget.pointToPoint(circuit(opts), registry);
}

test('the pair is cross-handed on 1490/1550 and publishes no single window', function () {
  const u = registry.get('transceiver', 'sfp-plus-10g-bx80-u');
  const d = registry.get('transceiver', 'sfp-plus-10g-bx80-d');
  assert.ok(u && d, 'both rows load');
  assert.strictEqual(u.txWavelengthNm, 1490, 'data sheet: 1490 nm transmit');
  assert.strictEqual(u.rxWavelengthNm, 1550, 'data sheet: 1550 nm receive');
  assert.strictEqual(d.txWavelengthNm, 1550, 'the mirror transmits on 1550');
  assert.strictEqual(d.rxWavelengthNm, 1490, 'and hears on 1490');
  assert.strictEqual(u.wavelengthNm, undefined, 'a single-fibre row must not also publish wavelengthNm');
  assert.strictEqual(d.wavelengthNm, undefined, 'a single-fibre row must not also publish wavelengthNm');
  // The duplex 10G row beside them must stay the duplex one: one window, read both ways.
  assert.strictEqual(registry.get('transceiver', 'sfp-plus-10g-lr-10km').wavelengthNm, 1310);
  // Data sheet: launch 0..+5, sensitivity -22, overload -7 - a 22 dB arithmetic width.
  close(u.txPowerDbmMin, 0, 0.001, 'data sheet launch floor');
  close(u.txPowerDbmMax, 5, 0.001, 'data sheet launch ceiling');
  close(u.rxSensitivityDbm, -22, 0.001, 'data sheet sensitivity');
  close(u.rxOverloadDbm, -7, 0.001, 'data sheet overload');
  close(u.txPowerDbmMin - u.rxSensitivityDbm, 22, 0.001, 'the pair budget');
  assert.strictEqual(u.speedMbps, 10000, '10G, so it cannot meet a 1G far end');
  assert.strictEqual(u.reachM, 80000);
  assert.strictEqual(d.reachM, 80000);
  const checkU = engine.parts.validateSpec(u);
  const checkD = engine.parts.validateSpec(d);
  assert.ok(checkU.ok, 'the -U row validates: ' + checkU.errors.join('; '));
  assert.ok(checkD.ok, 'the -D row validates: ' + checkD.errors.join('; '));
});

test('80 km is marginal in both directions, each priced at its own window', function () {
  const down = budget.pointToPoint(circuit(), registry);
  assert.strictEqual(down.wavelength, '1490');
  close(down.odnLossDb, 18.2, 0.001, 'downstream ODN loss at 1490 nm');
  close(down.rxPowerDbm, -18.2, 0.001, 'downstream receive power');
  close(down.headroomDb, 3.8, 0.001, 'downstream headroom');
  close(down.budgetDb, 22, 0.001, 'launch floor minus sensitivity');
  assert.strictEqual(down.verdict, 'marginal');

  const up = budget.pointToPoint(circuit({ direction: 'up' }), registry);
  // 80.0 km x 0.21 = 16.80 + 0.60 = 17.40; receive -17.40; headroom 22 - 17.40 = 4.60.
  assert.strictEqual(up.wavelength, '1550');
  close(up.odnLossDb, 17.4, 0.001, 'upstream ODN loss at 1550 nm');
  close(up.rxPowerDbm, -17.4, 0.001, 'upstream receive power');
  close(up.headroomDb, 4.6, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'marginal');
});

test('the usable band starts at 29.091 km, where the floor stops blinding the far optic', function () {
  // The +5 dBm ceiling is 12 dB above the -7 dBm overload, and the engine prices overload at the
  // FLOOR: the receive has to sit at or below -7 dBm even at a 0 dBm launch.
  //   28 km:     28 x 0.22 = 6.16 + 0.60 = 6.76 -> receive -6.76, 0.24 dB over -> fail, 6 dB pad
  //   29 km:     6.38 + 0.60 = 6.98 -> receive -6.98, 0.02 dB over -> still fail
  //   29.091 km: 6.40002 + 0.60 = 7.00 -> receive -7.00, on the limit -> ok
  const tight = at(28000);
  assert.strictEqual(tight.verdict, 'fail', 'a 28 km span is too loud at the launch floor');
  assert.ok(tight.attenuator, 'and the refusal names the pad that fixes it');
  // 5 - (-7) = 12 dB the fibre must lose; 6.76 is present, so 5.24 dB is missing and rounds to 6.
  assert.strictEqual(tight.attenuator.padDb, 6, '28 km needs a 6 dB pad');
  close(tight.odnLossDb, 6.76, 0.001, '28 km at 1490 nm');

  const almost = at(29000);
  close(almost.odnLossDb, 6.98, 0.001, '29 km at 1490 nm');
  assert.strictEqual(almost.verdict, 'fail', '2 hundredths of a dB short is still over overload');

  const first = at(29091);
  close(first.odnLossDb, 7.0, 0.002, '0.22 x 29.091 + 0.6 = 7.00');
  close(first.rxPowerDbm, -7.0, 0.002, 'the receive lands on the overload limit');
  assert.strictEqual(first.verdict, 'ok', 'the first length that reads ok downstream');
});

test('a short span is refused on overload and names the pad it needs', function () {
  // 2 km: 0.44 + 0.60 = 1.04 dB; receive -1.04 is 5.96 dB above -7; the pad holds the far optic
  // inside overload even at the 5 dBm top of the window, so 5 - (-7) - 1.04 = 10.96 -> 11 dB.
  const short = at(2000);
  assert.strictEqual(short.verdict, 'fail');
  assert.ok(short.attenuator, 'the failure carries the pad');
  assert.strictEqual(short.attenuator.padDb, 11, '2 km needs 11 dB of pad');
  close(short.attenuator.overDb, 10.96, 0.001, 'how far the top of the window overshoots');
  assert.ok(short.reasons.some(function (r) { return r.indexOf('above its overload point') !== -1; }),
    short.reasons.join(' | '));

  // The same row on a span the fibre can carry at 40 km: 8.80 + 0.60 = 9.40, receive -9.40, and
  // 22 - 9.40 = 12.60 dB of headroom - comfortably inside the band that reads ok.
  const mid = at(40000);
  close(mid.odnLossDb, 9.4, 0.001, '40 km at 1490 nm');
  close(mid.headroomDb, 12.6, 0.001, '40 km headroom');
  assert.strictEqual(mid.verdict, 'ok');
});

test('the last length that reads ok downstream is 74.5 km, not the declared 80', function () {
  // 74.5 km x 0.22 = 16.39 + 0.60 = 16.99; headroom 22 - 16.99 = 5.01 -> just inside the ok band.
  const ok = at(74500);
  close(ok.headroomDb, 5.01, 0.001, 'headroom at 74.5 km');
  assert.strictEqual(ok.verdict, 'ok');
  // 75.0 km x 0.22 = 16.50 + 0.60 = 17.10; headroom 4.90 -> marginal, still inside the reach.
  const tight = at(75000);
  close(tight.headroomDb, 4.9, 0.001, 'headroom at 75 km');
  assert.strictEqual(tight.verdict, 'marginal');
  // Upstream the band reaches further because 1550 nm is the cheaper window:
  // 78.09 km x 0.21 = 16.3989 + 0.60 = 16.999 -> headroom 5.001, still ok.
  const up = at(78090, 'up');
  close(up.headroomDb, 5.001, 0.002, 'headroom at 78.09 km upstream');
  assert.strictEqual(up.verdict, 'ok');
});

test('the declared 80 km reach, not the loss budget, stops an 81 km run', function () {
  const over = at(81000);
  assert.strictEqual(over.verdict, 'fail');
  assert.ok(over.reasons[0].indexOf('81000 m') !== -1, over.reasons[0]);
  assert.ok(over.reasons[0].indexOf('reaches 80000 m') !== -1, over.reasons[0]);
  // Its headroom (22 - 18.42 = 3.58 dB) is still inside the 22 dB the optics can afford, so reach
  // and loss are two separate refusals and this one is the reach.
  close(over.headroomDb, 3.58, 0.001, 'headroom at 81 km');
});

test('only the mirror pairs: the same hand, a 1G far end and a duplex optic are refused', function () {
  throws(function () {
    budget.pointToPoint(circuit({ cpe: { model: 'sfp-plus-10g-bx80-u' } }), registry);
  }, 'each receiver on the other end', 'two -U optics cannot hear each other');
  throws(function () {
    budget.pointToPoint(circuit({ cpe: { model: 'sfp-1g-bx80-d' } }), registry);
  }, 'different rates (10000 and 1000 Mb/s)', 'a 10G optic cannot meet a 1G one');
  throws(function () {
    budget.pointToPoint(circuit({ cpe: { model: 'sfp-plus-10g-lr-10km' } }), registry);
  }, 'each receiver on the other end', 'a duplex 1310 optic is not a BiDi partner');
});

// The point of the row: a 10G circuit that occupies ONE strand. A side street hangs off the
// south-west corner, so the route passes one degree-3 junction.
function p(lat, lon) { return { lat: lat, lon: lon }; }
const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
function grid() {
  return { edges: [
    { id: 'north', coords: [p(51.5010, -0.1020), p(51.5010, -0.0960)] },
    { id: 'south', coords: [p(51.4995, -0.1020), p(51.4995, -0.0960)] },
    { id: 'a-north', coords: [p(51.5000, -0.1020), p(51.5010, -0.1020)] },
    { id: 'a-south', coords: [p(51.5000, -0.1020), p(51.4995, -0.1020)] },
    { id: 'b-north', coords: [p(51.5000, -0.0960), p(51.5010, -0.0960)] },
    { id: 'b-south', coords: [p(51.5000, -0.0960), p(51.4995, -0.0960)] },
    { id: 'side', coords: [p(51.4995, -0.1020), p(51.4950, -0.1025)] }
  ] };
}

test('a 10G single-fibre circuit bills one strand: one splice at the joint, not two', function () {
  const bidi = link.design({
    sites: { a: A, b: B }, network: grid(), protection: 'single',
    optics: { a: 'sfp-plus-10g-bx80-u', b: 'sfp-plus-10g-bx80-d' }
  }, registry);
  assert.strictEqual(bidi.legs.length, 1);
  assert.strictEqual(bidi.legs[0].splices, 1, 'one strand crosses the joint once');
  // The duplex row over the same grid bills two, which is what makes the one above a fact about the
  // pair rather than about the router.
  const duplex = link.design({
    sites: { a: A, b: B }, network: grid(), protection: 'single',
    optics: { a: 'sfp-plus-10g-lr-10km', b: 'sfp-plus-10g-lr-10km' }
  }, registry);
  assert.strictEqual(duplex.legs[0].splices, 2, 'a duplex pair crosses it twice');
});

done();
