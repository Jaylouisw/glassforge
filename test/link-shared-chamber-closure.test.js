'use strict';
// One chamber is one closure, and that closure is asked for the joint it holds.
//
// A protected pair is two legs, and the diversity report is explicit when they meet: `sharedNodes`
// names the chambers both legs pass through, and the sentence says "one failure in that chamber takes
// out both legs". The bill of materials then ordered **two** closures for that one chamber and sized
// each by a single leg's joint, because it summed `leg.joints.length` over the legs and asked
// `closureForLink` for the splices one leg makes.
//
// Measured on the four-way block below at 24 fibres: both legs pass the degree-4 vertex, each makes 24
// splices, `bom.splices` reads 48 - and `bom.closures` read `{ model: 'mufa-inline-24', count: 2 }`,
// two boxes of 24 splices for one 48-splice joint, with **no warning at all**: `closureForLink` was
// told 24 and the mufa holds 24. A crew has one hole to open and one joint to make in it, so the
// count is one box and the figure it is sized by is both legs' splices.
//
// The rule is the design builder's (`engine/design.js` sizes a closure by its joint, gh#1080), read
// here for a circuit. A link still names the box rather than substituting one - the documented
// warning rule - so a default mufa at a 48-splice chamber is a warning naming the closures that
// would, and naming one of those silences it.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

// A block with two edge-disjoint routes that meet at one degree-4 chamber (v3):
//   south: A - x - M - y - B      north: A - u - M - w - B
// The legs run 1454.08 m and 1688.39 m at this geometry; only the shape matters to the count.
const A = { name: 'DC-West', lat: 51.5000, lon: -0.1000 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0800 };
const M = p(51.5020, -0.0900);
const X = p(51.5010, -0.0950);
const Y = p(51.5010, -0.0850);
const U = p(51.5030, -0.0950);
const W = p(51.5030, -0.0850);
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

function block() {
  return { edges: [
    { id: 'ax', coords: [p(A.lat, A.lon), X] }, { id: 'xm', coords: [X, M] },
    { id: 'my', coords: [M, Y] }, { id: 'yb', coords: [Y, p(B.lat, B.lon)] },
    { id: 'au', coords: [p(A.lat, A.lon), U] }, { id: 'um', coords: [U, M] },
    { id: 'mw', coords: [M, W] }, { id: 'wb', coords: [W, p(B.lat, B.lon)] }
  ] };
}

function design(extra) {
  return link.design(Object.assign({
    sites: { a: A, b: B }, network: block(), optics: ER, fibres: 24
  }, extra || {}), registry);
}

test('the two legs really do share one chamber, which is what makes the count a question', function () {
  const r = design();
  assert.strictEqual(r.legs.length, 2, 'both routes are built');
  assert.strictEqual(r.diversity.sharedNodeCount, 1, 'one chamber is shared');
  assert.strictEqual(r.legs[0].joints[0].nodeId, r.legs[1].joints[0].nodeId, 'both legs name the same node');
  // 24 fibres through the joint on each leg: 24 + 24 = 48 splices to perform, which the BOM states.
  assert.strictEqual(r.bom.splices, 48, 'both legs make 24 splices in the chamber');
});

test('one shared chamber buys ONE closure, not one per leg', function () {
  const r = design();
  assert.strictEqual(r.bom.closures.count, 1,
    'a chamber is one box: got ' + r.bom.closures.count + ' closures at ' + r.diversity.sharedNodeCount + ' shared chamber(s)');
});

test('the joint is sized by both legs, so a box too small for it is named', function () {
  const r = design();
  // The model ordered is still the caller's (`closure` option, default mufa-inline-24): a link names
  // the boxes that would hold the joint rather than substituting one.
  assert.strictEqual(r.bom.closures.model, 'mufa-inline-24', 'the default box is what is ordered');
  const warning = (r.warnings || []).filter(function (w) { return w.indexOf('closure') !== -1; })[0];
  assert.ok(warning, 'a 24-splice mufa cannot hold this chamber\'s 48-splice joint, and nothing said so');
  assert.ok(warning.indexOf('would carry 48 splices') !== -1, 'the warning counts both legs: ' + warning);
  assert.ok(warning.indexOf('fosc-400a4-inline-48') !== -1, 'and names a closure that holds it');

  // Naming one of them orders it and the warning goes: the size asked for is 48, not one leg's 24.
  const satisfied = design({ closure: 'fosc-400a4-inline-48' });
  assert.strictEqual(satisfied.bom.closures.model, 'fosc-400a4-inline-48');
  assert.strictEqual(satisfied.bom.closures.count, 1, 'still one box for the one chamber');
  assert.strictEqual((satisfied.warnings || []).filter(function (w) { return w.indexOf('closure') !== -1; }).length, 0,
    'the box holds the joint, so there is nothing to warn');
});

test('a single leg through the same chamber still buys one closure of its own joint', function () {
  const r = design({ protection: 'single' });
  assert.strictEqual(r.legs.length, 1, 'protection single builds one leg');
  assert.strictEqual(r.bom.closures.count, 1, 'one leg, one chamber, one closure');
  const spec = registry.get('closure', r.bom.closures.model);
  assert.ok(spec.spliceCapacity >= 24, 'the box holds the 24 splices one leg makes');
  // One leg makes 24 splices, so the default mufa holds it and nothing is warned.
  assert.strictEqual((r.warnings || []).filter(function (w) { return w.indexOf('closure') !== -1; }).length, 0);
});

test('two legs that share no chamber still buy a closure each', function () {
  // South A-s1-s2-B with a spur at s1; north A-n1-n2-B with a spur at n1. The spurs make s1 and n1
  // degree-3 joints and no vertex is on both paths, so the count must stay two.
  const S1 = p(51.5010, -0.0960), S2 = p(51.5010, -0.0840);
  const N1 = p(51.4990, -0.0960), N2 = p(51.4990, -0.0840);
  const r = link.design({
    sites: { a: A, b: B }, optics: ER, fibres: 24,
    network: { edges: [
      { id: 'as1', coords: [p(A.lat, A.lon), S1] }, { id: 's1s2', coords: [S1, S2] },
      { id: 's2b', coords: [S2, p(B.lat, B.lon)] },
      { id: 's1t', coords: [S1, p(51.5020, -0.0960)] },
      { id: 'an1', coords: [p(A.lat, A.lon), N1] }, { id: 'n1n2', coords: [N1, N2] },
      { id: 'n2b', coords: [N2, p(B.lat, B.lon)] },
      { id: 'n1t', coords: [N1, p(51.4980, -0.0960)] }
    ] }
  }, registry);
  assert.strictEqual(r.legs.length, 2, 'two routes are built');
  assert.strictEqual(r.diversity.sharedNodeCount, 0, 'the legs share no chamber');
  assert.strictEqual(r.bom.closures.count, 2, 'two chambers, two closures');
});

done();
