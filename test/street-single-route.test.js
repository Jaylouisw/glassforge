'use strict';
// A graph with exactly one route between two sites is ONE leg, not two copies of that route.
//
// street.diversePaths documents a "single-route" answer (GLOSSARY.md), and link.design has the
// sentence ("one leg only: the graph offers a single route between the sites") and the warning built
// for it - but the fallback search could never return it. On a corridor with no second path the
// weighted search answers with the first path again, and the code reported two legs that share every
// metre. Measured on the 415.3 m one-duct corridor below before this fix: legs.length 2, both legs
// edges ['e1'], sharedM 415.3, and bom.cableM 830.6 - two cables bought for one trench, which is a
// purchase error rather than a diversity report, and a "second leg" no planner can build.
//
// The corridor stays unprotected; the answer now says that in one sentence instead of two legs that
// contradict it. An alternate that shares only part of the route is still two legs with its metres
// reported - this is not a broader collapse of the fallback.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');
const street = engine.street;
const link = engine.link;

const registry = engine.createRegistry();
function p(lat, lon) { return { lat: lat, lon: lon }; }

// A corridor drawn as one edge, and the same corridor drawn as two halves so the multi-edge case is
// covered as well.
function corridor(split) {
  return street.buildGraph({ edges: split
    ? [
      { id: 'west', coords: [p(51.5, -0.1020), p(51.5, -0.0990)] },
      { id: 'east', coords: [p(51.5, -0.0990), p(51.5, -0.0960)] }
    ]
    : [{ id: 'duct', coords: [p(51.5, -0.1020), p(51.5, -0.0960)] }] });
}

function endsOf(graph) {
  const nodes = Array.from(graph.nodes.values());
  let west = nodes[0];
  let east = nodes[0];
  for (const node of nodes) {
    if (node.lon < west.lon) west = node;
    if (node.lon > east.lon) east = node;
  }
  return { west: west, east: east };
}

test('a corridor with no second route is one leg, not two copies of the same route', function () {
  [false, true].forEach(function (split) {
    const graph = corridor(split);
    const ends = endsOf(graph);
    const out = street.diversePaths(graph, ends.west.id, ends.east.id);
    assert.strictEqual(out.method, 'single-route', 'the method the graph actually offers');
    assert.strictEqual(out.legs.length, 1, 'one route exists, so one leg is built');
    assert.strictEqual(out.disjoint, false, 'one route is not a protected pair');
    assert.strictEqual(out.sharedM, 0, 'there is no second leg to share metres with');
    assert.deepStrictEqual(out.shared, [], 'no shared segment is named when there is one leg');
    assert.deepStrictEqual(out.sharedNodes, [], 'no shared joint is named either');
    // The one leg is still the whole corridor, so the length is unchanged.
    close(out.legs[0].lengthM, 415.3, 0.5, 'the leg is the route itself');
  });
});

test('a link on that corridor buys one cable and says it is unprotected', function () {
  const A = { name: 'DC-West', lat: 51.5, lon: -0.1020 };
  const B = { name: 'DC-East', lat: 51.5, lon: -0.0960 };
  const r = link.design({
    sites: { a: A, b: B },
    network: { edges: [{ id: 'duct', coords: [p(51.5, -0.1020), p(51.5, -0.0960)] }] },
    optics: { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' }
  }, registry);
  assert.strictEqual(r.ok, true, r.reasons.join(' | '));
  assert.strictEqual(r.legs.length, 1, 'one leg built');
  assert.strictEqual(r.protection.legs, 1);
  assert.strictEqual(r.protection.achieved, false, 'a single route is not protection');
  assert.strictEqual(r.diversity.method, 'single-route');
  assert.strictEqual(r.diversity.sharedM, null, 'there is no second leg, so no shared metres');
  // 415.3 m of route, bought once: the BOM used to carry one line per leg and buy 830.6 m.
  close(r.bom.cableM, 415.3, 0.5, 'one cable for the one trench');
  close(r.legs[0].routedM, 415.3, 0.5, 'the leg covers the corridor');
  assert.ok(r.diversity.sentence.indexOf('single route') !== -1, r.diversity.sentence);
  assert.ok(r.warnings.some(function (w) { return w.indexOf('not diverse') !== -1; }), r.warnings.join(' | '));
});

test('an alternate that shares only the trunk is still two legs, with its metres', function () {
  // A-M-B direct, and A-M-C-B round the block: the only exit from A is A-M, so no edge-disjoint
  // pair exists, but there IS a second route and it shares exactly the trunk.
  const graph = street.buildGraph({ edges: [
    { id: 'trunk', coords: [p(51.5, -0.1000), p(51.5, -0.0990)] },
    { id: 'lower', coords: [p(51.5, -0.0990), p(51.5, -0.0980)] },
    { id: 'riser', coords: [p(51.5, -0.0990), p(51.5010, -0.0990)] },
    { id: 'upper', coords: [p(51.5010, -0.0990), p(51.5, -0.0980)] }
  ] });
  const nodes = Array.from(graph.nodes.values());
  const west = nodes.filter(function (n) { return Math.abs(n.lon + 0.1) < 1e-9; })[0];
  const east = nodes.filter(function (n) { return Math.abs(n.lon + 0.098) < 1e-9; })[0];
  const out = street.diversePaths(graph, west.id, east.id);
  assert.strictEqual(out.method, 'fewest-shared-metres');
  assert.strictEqual(out.legs.length, 2);
  // The trunk is 0.001 deg of longitude at 51.5 N = 69.2 m, shared by both legs.
  close(out.sharedM, 69.2, 0.3, 'shared metres are the trunk, not the whole route');
  assert.strictEqual(out.shared.length, 1);
  assert.ok(graph.edges.has(out.shared[0].edgeId), 'the shared segment names a real edge');
});

done();
