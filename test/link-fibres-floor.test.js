'use strict';
// `fibres` lets a caller buy a spare strand; it must not let them buy fewer than the optic pair
// crosses. A duplex pair launches each direction on its own fibre, so `fibres: 1` answered `ok` for a
// circuit that needs two. Because `splicesPerJoint` defaults to `fibres`, the answer then billed one
// splice at every joint where two strands cross and 30 m of splice reserve short - on the grid below,
// `splices` 1 and `designM` 592.32 against the pair's own 2 and 622.32 - and on a short run it chose
// `g657a2-drop-1`, a one-fibre drop cable, for two-way 1310 nm traffic. A single-fibre (BiDi) pair is
// the one circuit that rides one strand, and asking for MORE than the pair crosses (2 beside a BiDi
// pair) stays the caller's purchase order. The guard reads the pair through `engine/optic-strands.ts`,
// so a mixed pair or an unknown model keeps the budget's own sentence instead of a fibre count.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const NEAR = { name: 'near', lat: 51.5015, lon: -0.1020 };

// The grid from test/link-bidi-strands.test.js: a side street off the south-west corner makes that
// corner a degree-3 joint, so the south leg crosses one interior joint.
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

const DUPLEX = { a: 'sfp-1g-lx-10km', b: 'sfp-1g-lx-10km' };
const BIDI = { a: 'sfp-1g-bx10-u', b: 'sfp-1g-bx10-d' };

function design(optics, extra) {
  return link.design(Object.assign({
    sites: { a: A, b: B }, network: grid(), optics: optics, protection: 'single'
  }, extra || {}), registry);
}

test('one strand is refused for a duplex pair, naming the pair and the count', function () {
  const err = throws(function () { design(DUPLEX, { fibres: 1 }); },
    'a duplex optic pair needs 2 strands per leg', 'duplex pair on one strand');
  assert.ok(err.message.indexOf('sfp-1g-lx-10km') !== -1,
    'the refusal names the optic the caller chose: ' + err.message);
});

test('a short duplex run is refused before it buys a one-fibre drop cable', function () {
  // 0.0015 deg of latitude is 166.8 m, inside the 300 m drop ceiling (SPEC section 5): the same run
  // that buys g657a2-drop-2 on the pair's own two strands would otherwise have bought drop-1.
  const short = function (fibres) {
    return link.design({
      sites: { a: A, b: NEAR }, optics: DUPLEX, protection: 'single', routeFactor: 1, fibres: fibres
    }, registry);
  };
  throws(function () { short(1); }, 'a duplex optic pair needs 2 strands per leg', 'short duplex run');
  assert.strictEqual(short(2).legs[0].cable, 'g657a2-drop-2');
});

test('an explicit two strands is the duplex pair\'s own count and is unchanged', function () {
  const r = design(DUPLEX, { fibres: 2 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.legs[0].splices, 2);
  // 526.52 m x 1.03 = 542.32 m of cable, plus 2 x 30 m splice reserve and 1 x 20 m closure reserve.
  close(r.bom.designM, 622.32, 0.01, 'BOM design length');
});

test('a single-fibre pair still rides one strand', function () {
  // BX10-U launches 1310 nm and hears 1490; its -D partner is the mirror image, so both directions
  // cross one strand: one splice at the joint and 30 m of splice reserve, not 60.
  const r = design(BIDI, { fibres: 1 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.legs[0].splices, 1);
  close(r.bom.designM, 592.32, 0.01, 'BOM design length');
});

test('an unknown optic keeps the budget\'s sentence, not the strand count', function () {
  const err = throws(function () { design({ a: 'sfp-nope', b: 'sfp-1g-lx-10km' }, { fibres: 1 }); },
    'unknown transceiver model "sfp-nope"', 'unknown optic on one strand');
  assert.strictEqual(err.message.indexOf('strands per leg'), -1,
    'the strand floor must not shadow the unknown-model refusal: ' + err.message);
});

test('a mixed pair keeps the pairing refusal, not the strand count', function () {
  // One duplex end and one single-fibre end cannot light at all (`engine/optic-pair.ts`), and that is
  // the larger fault: two strands would not fix it.
  const err = throws(function () { design({ a: 'sfp-1g-bx10-u', b: 'sfp-1g-lx-10km' }, { fibres: 1 }); },
    'cannot hear each other', 'mixed pair on one strand');
  assert.strictEqual(err.message.indexOf('strands per leg'), -1,
    'the strand floor must not shadow the pair refusal: ' + err.message);
});

done();
