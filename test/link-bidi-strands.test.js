'use strict';
// A circuit occupies the strands its optics use: a duplex pair is two strands (one each way), a
// single-fibre (BiDi) pair is ONE. The link's `fibres` default was the duplex constant, so a U/D
// circuit - 1310 nm one way and 1490 nm back down the same strand - was billed as a two-strand one:
// a joint quoted 2 splices and 60 m of splice reserve for a joint that crosses one strand, and a
// short run bought 2-fibre drop cable for a circuit that needs one fibre. The pair's own windows say
// which it is (`engine/optic-window.ts`), so the default is read from them; an explicit `fibres` is
// still honoured, because pulling a spare strand is the caller's decision.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };

// The block from test/link-design.test.js, with a side street hanging off the south-west corner: the
// corner becomes a degree-3 junction, so the south leg passes one joint. A bend alone is not a joint
// (`jointNodes` skips degree-2 vertices), which is why the plain grid has none.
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

// 1000BASE-BX10-U and -D: the cross-handed pair, so both directions ride one strand.
const BIDI = { a: 'sfp-1g-bx10-u', b: 'sfp-1g-bx10-d' };
const DUPLEX = { a: 'sfp-1g-lx-10km', b: 'sfp-1g-lx-10km' };

function design(optics, extra) {
  return link.design(Object.assign({
    sites: { a: A, b: B }, network: grid(), optics: optics, protection: 'single'
  }, extra || {}), registry);
}

test('a single-fibre pair bills one strand: one splice at a joint, not two', function () {
  const r = design(BIDI);
  assert.strictEqual(r.ok, true);
  const leg = r.legs[0];
  assert.strictEqual(leg.joints.length, 1, 'the side street makes the corner a joint');
  assert.strictEqual(leg.spliceEvents, 1);
  // One strand through one joint is one splice for the crew to make.
  assert.strictEqual(leg.splices, 1);
  assert.strictEqual(r.bom.splices, 1);
  // South leg 526.52 m x 1.03 overlength = 542.32 m of cable, plus 1 x 30 m splice reserve and
  // 1 x 20 m closure reserve = 592.32 m. On two strands the same joint bought 622.32 m (60 + 20 m).
  close(r.bom.designM, 592.32, 0.01, 'BOM design length');
});

test('a duplex pair is still two strands: one splice each way', function () {
  const r = design(DUPLEX);
  const leg = r.legs[0];
  assert.strictEqual(leg.splices, 2);
  // 542.32 m x 1.03 over 526.52 m, plus 2 x 30 m splice reserve and 1 x 20 m closure reserve.
  close(r.bom.designM, 622.32, 0.01, 'BOM design length');
});

test("a caller's own fibre count wins over the optic pair's default", function () {
  // A planner who wants a spare strand beside the working one says so; the engine does not argue.
  const r = design(BIDI, { fibres: 2 });
  assert.strictEqual(r.legs[0].splices, 2);
  assert.strictEqual(r.bom.splices, 2);
});

test('a short single-fibre run buys 1-fibre drop cable, a duplex one buys 2-fibre', function () {
  // 0.0015 deg of latitude is 166.8 m, inside the 300 m drop ceiling (SPEC section 5).
  const sites = { a: A, b: { name: 'near', lat: 51.5015, lon: -0.1020 } };
  const short = function (optics) {
    return link.design({ sites: sites, optics: optics, protection: 'single', routeFactor: 1 }, registry);
  };
  assert.strictEqual(short(BIDI).legs[0].cable, 'g657a2-drop-1');
  assert.strictEqual(short(DUPLEX).legs[0].cable, 'g657a2-drop-2');
});

done();
