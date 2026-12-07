'use strict';
// A span over DROP_CABLE_MAX_M is a cable run, so the rung it takes must be a distribution one - and
// `cableFor` alone cannot say that, because it matches on fibre count.
//
// The catalogue's flat-drop family now reaches twelve fibres (`g657a2-drop-12`, the Prysmian ResiLink
// ADF sheet), so a caller who stocks that rung plus a distribution cable wrote a ladder whose
// smallest fitting rung is a drop. Measured on this engine at c15b775, two houses 480.4 m apart on
// `ladder: ['g657a2-drop-12', 'g652d-loose-24']`: the 480.4 m feeder bought the 12-fibre drop and
// every PON candidate was refused with
//
//   the cable ladder names no cable that carries 480.4 m: g657a2-drop-12 is a 12-fibre drop cable and
//   drop cable is the last leg, at most 300 m - d1-s-root-d2 is 480.4 m; add a distribution cable at
//   12 fibres or more to the ladder
//
// - advice the ladder had already followed, and `g652d-loose-24` was in it all along. A link read the
// same rule the other way: `link.design` never calls `dropClassRefusals`, so a 600 m leg on that
// ladder was quoted on drop cable with no refusal at all.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const DESIGN = engine.design;
const DROP_12 = 'g657a2-drop-12';
const DROP_24 = 'g652d-loose-24';
// Richest first is how a ladder is written, but the order must not decide this rule.
const LADDER = [DROP_12, DROP_24];
const LADDER_REVERSED = [DROP_24, DROP_12];

test('over 300 m the span takes a distribution rung, in either ladder order', function () {
  // 301 m is the first metre past the limit; both orderings carry a 12-fibre floor rung, loose-24.
  assert.strictEqual(DESIGN.cableForSpan(2, 301, LADDER, registry).model, DROP_24,
    '301 m on a drop-12-first ladder must not buy drop cable');
  assert.strictEqual(DESIGN.cableForSpan(2, 301, LADDER_REVERSED, registry).model, DROP_24,
    'the ladder order must not decide it');
  assert.strictEqual(DESIGN.cableForSpan(2, 480.4, LADDER, registry).model, DROP_24,
    'the 480.4 m feeder from the measured estate');
  assert.strictEqual(DESIGN.cableForSpan(12, 301, LADDER, registry).model, DROP_24,
    'twelve fibres is still a run, not a drop, past 300 m');
});

test('300 m exactly is still a drop, so the boundary did not move', function () {
  // SPEC section 5: "300 m exactly is inside the rule".
  assert.strictEqual(DESIGN.cableForSpan(2, 300, LADDER, registry).model, DROP_12,
    '300 m is the last metre of a drop');
  assert.strictEqual(DESIGN.cableForSpan(7, 100, LADDER, registry).model, DROP_12,
    'a short seven-fibre span keeps the flat-drop 12, as the flat-drop suite already asserts');
});

test('a ladder with no distribution rung still answers with its drop, so the refusal can name it', function () {
  // The refusal exists for this shape: nothing in the ladder can be pulled 301 m. Answering the drop
  // rung is what lets `dropClassRefusals` say which rung to add instead of the caller guessing.
  assert.strictEqual(DESIGN.cableForSpan(2, 301, [DROP_12], registry).model, DROP_12,
    'a drop-only ladder has nothing else to offer');
});

test('the 480.4 m estate designs on the distribution rung instead of being refused', function () {
  // Head end 100 m back from A, B 400 m past A: the d1 -> d2 span measures 480.4 m on this ladder.
  const demand = [{ label: 'A', lat: 51.5000, lon: -0.1 }, { label: 'B', lat: 51.5036, lon: -0.1 }];
  const out = DESIGN.synthesise(demand, {
    headEnd: { lat: 51.4991, lon: -0.1 }, technology: 'pon', ladder: LADDER, includeAllPlants: true
  }, registry);
  assert.ok(out.ok, 'the estate is feasible: ' + JSON.stringify(
    out.candidates.map(function (c) { return [c.label, c.feasible, c.reasons.slice(0, 2)]; })));

  const long = out.plant.spans.filter(function (s) { return s.lengthM > DESIGN.DROP_CABLE_MAX_M; });
  assert.strictEqual(long.length, 1, 'one span is over the limit: ' +
    JSON.stringify(long.map(function (s) { return [s.id, s.lengthM, s.cable]; })));
  assert.strictEqual(long[0].cable, DROP_24, 'the 480.4 m span is bought on the distribution rung');
  // And the short feeder behind it is untouched: a drop rung at 120.1 m is still a drop.
  const short = out.plant.spans.filter(function (s) { return s.id === 'f-root-site-1'; })[0];
  assert.strictEqual(short.cable, DROP_12, 'the 120.1 m feeder still buys the flat-drop 12');
});

test('a feeder between two splitter sites over the limit is a distribution run too', function () {
  // gh#551's fix reached `cableForSpan` - the terminal tree, the splitter tail and the circuit - but
  // `emitFeederTree` chose its cable with `cableFor`, which matches on fibre count alone. Measured on
  // `main` at 687f6fb, two splitter sites 576.8 m apart (480.4 m of straight line x1.2) on this
  // ladder: PON 1:8, 1:16 and 1:32 all answered `feasible: false` with
  //   the cable ladder names no cable that carries 576.8 m: g657a2-drop-12 is a 12-fibre drop cable
  //   and drop cable is the last leg, at most 300 m - f-site-1-site-2 is 576.8 m; add a distribution
  //   cable at 12 fibres or more to the ladder
  // - advice the ladder already followed - while the same 576.8 m span in an active tree bought
  // loose-24. The feeder was the last real span still asking the length-blind chooser.
  const dLat = 480.4 / 111132.95;
  const out = DESIGN.synthesise([
    { label: 'd1', lat: 51.5000, lon: -0.1000 },
    { label: 'd2', lat: 51.5000 + dLat, lon: -0.1000 }
  ], { headEnd: { lat: 51.4990, lon: -0.1000, model: 'gpon-b-plus-8' }, ladder: LADDER, includeAllPlants: true }, registry);
  const pon = out.candidates.filter(function (c) { return /^PON 1:8/.test(c.label); })[0];
  assert.ok(pon, 'the estate designed a 1:8 candidate: ' + JSON.stringify(out.candidates.map(
    function (c) { return [c.label, c.feasible, c.reasons.slice(0, 1)]; })));
  assert.deepStrictEqual(pon.reasons, [], 'a feeder over 300 m is not a refusal');
  assert.strictEqual(pon.feasible, true, 'the two-site estate is feasible');
  const feeder = pon.plant.spans.filter(function (s) { return s.purpose === 'feeder' && s.lengthM > 300; });
  assert.strictEqual(feeder.length, 1, 'one feeder is over the limit');
  assert.strictEqual(feeder[0].id, 'f-site-1-site-2');
  assert.strictEqual(feeder[0].cable, DROP_24, 'the 576.8 m feeder is bought on the distribution rung');
  // And the short feeder behind it is untouched: 133.4 m is still a drop.
  const shortFeeder = pon.plant.spans.filter(function (s) { return s.id === 'f-root-site-1'; })[0];
  assert.strictEqual(shortFeeder.cable, DROP_12, 'the 133.4 m feeder still buys the flat-drop 12');
});

test('a circuit leg over 300 m is quoted on the distribution rung too', function () {
  // `link.design` calls `cableForSpan` for each leg and never calls `dropClassRefusals`, so before the
  // fix this leg's BOM was 600 m of flat drop: a purchase for a product nobody pulls 600 m.
  const sites = { a: { name: 'A', lat: 51.5000, lon: -0.1000 }, b: { name: 'B', lat: 51.5000, lon: -0.1085 } };
  const out = engine.link.design({
    sites: sites,
    optics: { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' },
    ladder: LADDER,
    protection: 'single'
  }, registry);
  assert.strictEqual(out.legs.length, 1, 'one straight-line leg with no network');
  assert.ok(out.legs[0].ownM > DESIGN.DROP_CABLE_MAX_M,
    'the leg is over the limit: ' + out.legs[0].ownM + ' m');
  assert.strictEqual(out.legs[0].cable, DROP_24, 'the leg is bought on the distribution rung');
  assert.deepStrictEqual(out.bom.cable.map(function (row) { return row.model; }), [DROP_24],
    'and the cable BOM carries only that model');
});

done();
