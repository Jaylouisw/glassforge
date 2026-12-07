'use strict';
// Drop cable is the last leg: one cable, at most `DROP_CABLE_MAX_M` (300 m, SPEC §5). The PON and
// active builders enforce that through `dropClassRefusals`, and a saved plant that breaks it is
// warned by `network.validate` (gh#456). A circuit was the one reader left silent: `cableForSpan`
// falls back to the ladder's largest rung when the ladder names no distribution cable at the span's
// fibre count, and `link.cableForFibres` checked the fibre count and never the length - so a 415 m
// DC-to-DC leg on `ladder: ['g657a2-drop-12']` came back `ok: true` and the BOM bought an 800 m drum
// of flat drop (gh#589). The same ladder refuses the same span through `design.synthesise`.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

// One duct running due east-west at 51.5000. 0.006 deg of longitude at 51.5 is 415.32 m, which is a
// building-to-building run; 0.0029 deg is 200.74 m, which is a drop.
const LONG = { edges: [{ id: 'duct', coords: [p(51.5, -0.1020), p(51.5, -0.0960)] }] };
const SHORT = { edges: [{ id: 'duct', coords: [p(51.5, -0.1020), p(51.5, -0.0991)] }] };
const A = { name: 'DC-West', lat: 51.5, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5, lon: -0.0960 };
const NEAR = { name: 'Casa', lat: 51.5, lon: -0.0991 };
const LR = { a: 'sfp-plus-10g-lr-10km', b: 'sfp-plus-10g-lr-10km' };

function corridor(sites, network, extra) {
  return Object.assign({ sites: sites, network: network, optics: LR, protection: 'single' }, extra || {});
}

test('a ladder of only drop rungs cannot buy a 415 m leg, and the refusal names the rung to add', function () {
  const err = throws(function () {
    link.design(corridor({ a: A, b: B }, LONG, { ladder: ['g657a2-drop-12'], fibres: 12 }), registry);
  }, 'at most 300 m', 'a 415.32 m leg on g657a2-drop-12');
  // 415.32 m is the corridor; the sentence carries the figure that left the class, the product's
  // class and the smallest distribution rung that carries the fibres asked for.
  assert.ok(String(err.message).indexOf('g657a2-drop-12') !== -1, err.message);
  assert.ok(String(err.message).indexOf('415.3') !== -1, 'the leg length: ' + err.message);
  assert.ok(String(err.message).indexOf('g652d-loose-12') !== -1,
    'the smallest distribution cable that carries 12 fibres: ' + err.message);
  // A caller's own shape is worth naming: a ladder is a purchase order, so the sentence says where
  // to put the rung rather than only that this one is wrong.
  assert.ok(/ladder/.test(String(err.message)), err.message);
});

test('the same leg on a ladder with a distribution rung is bought on it, unchanged', function () {
  const r = link.design(corridor({ a: A, b: B }, LONG,
    { ladder: ['g657a2-drop-12', 'g652d-loose-12'], fibres: 12 }), registry);
  assert.strictEqual(r.ok, true, String(r.reasons));
  close(r.legs[0].ownM, 415.32, 0.2, 'the corridor leg');
  assert.strictEqual(r.legs[0].cable, 'g652d-loose-12', 'smallest distribution rung, not the drop');
  assert.strictEqual(r.bom.cable.length, 1);
  assert.strictEqual(r.bom.cable[0].model, 'g652d-loose-12');
});

test('a drop cable named by hand is refused on a long leg with the same sentence', function () {
  // `cable` bypasses the ladder entirely (`cableForFibres(opts.cable ? registry.get(...) : ...)`), so
  // the length rule has to be read on the named cable too - the one place both shapes converge.
  const err = throws(function () {
    link.design(corridor({ a: A, b: B }, LONG, { cable: 'g657a2-drop-12', fibres: 12 }), registry);
  }, 'at most 300 m', 'g657a2-drop-12 named by hand on a 415.32 m leg');
  assert.ok(String(err.message).indexOf('415.3') !== -1, err.message);
});

test('200 m is a drop: the rule is the leg length, not the product', function () {
  // 0.0029 deg of longitude at 51.5 is 200.74 m, inside `DROP_CABLE_MAX_M`. Two fibres over it are
  // a drop and the ladder's smallest rung is the right answer - the refusal above must not spread to
  // every circuit that names drop cable.
  const r = link.design(corridor({ a: A, b: NEAR }, SHORT, { ladder: ['g657a2-drop-12', 'g657a2-drop-2'] }), registry);
  assert.strictEqual(r.ok, true, String(r.reasons));
  close(r.legs[0].ownM, 200.74, 0.2, 'the short leg');
  assert.strictEqual(r.legs[0].cable, 'g657a2-drop-2', 'two fibres over a 200 m leg are a drop');
});

test('the fibre count is still refused first: a 24-fibre circuit cannot be bought on drop-2 at any length', function () {
  // Two rules meet on one cable, and the count is the one the caller can act on first: there is no
  // ladder that makes 24 strands fit a 2-fibre cable, while a distribution rung fixes the length.
  const err = throws(function () {
    link.design(corridor({ a: A, b: B }, LONG, { cable: 'g657a2-drop-2', fibres: 24 }), registry);
  }, 'carries 2 fibres but this link asks for 24', '24 fibres on g657a2-drop-2');
  assert.ok(String(err.message).indexOf('at most 300 m') === -1,
    'the count is the fault, so the length clause must not be what the caller is told: ' + err.message);
});

done();
