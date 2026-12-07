'use strict';
// A refusal is a report, and it has to describe the thing that failed - not a design that was never
// built.
//
// gh#567. On a graph of two roads that never meet, with one site on each, both sites snapped onto the
// network and the refusal was about the gap *between* two components. The report said
// `sites.a.onNetwork: null` and `sites.b.onNetwork: null` (so a planner goes hunting for a site 66 m
// from the nearest duct), `diversity.method: "straight-line"` beside `routeMethod:
// "street-graph (2 edges, 0.692 km)"` (no straight line was measured - context.method was still the
// pre-graph default), `protection` with no `method` key at all (it has one on every success), and a
// note claiming "Both legs are routed along the 2-edge duct/street graph" in the same object whose
// `reasons` says no route was found.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

// Two roads that never meet, one site on each, both sites OFF the centreline (a property is not on
// the street): the refusal is about the space between the roads, not about a site that missed.
function splitLink() {
  return link.design({
    sites: {
      a: { name: 'A', lat: 51.4902, lon: -0.0995 },
      b: { name: 'B', lat: 51.5102, lon: -0.0995 }
    },
    network: { edges: [
      { id: 'w', coords: [p(51.4900, -0.1000), p(51.4900, -0.0950)] },
      { id: 'e', coords: [p(51.5100, -0.1000), p(51.5100, -0.0950)] }
    ] },
    optics: ER
  }, registry);
}

test('a graph that does not connect the sites still reports where each site snapped', function () {
  const r = splitLink();
  assert.strictEqual(r.ok, false, 'two components cannot make a circuit');
  assert.deepStrictEqual(r.legs, [], 'a refusal has no legs');
  assert.ok(r.routeMethod.indexOf('street-graph') === 0, 'the method tried is the graph: ' + r.routeMethod);
  // Both sites are ON the network. Null here is the snap-failure answer, and using it for this
  // refusal sent the planner after the wrong fault (gh#567: `sitesOf(opts, null)`). 0.0002 deg of
  // latitude is 22.26 m (0.0002 x 111320) - the drop the site would have had.
  assert.ok(r.sites.a.onNetwork && r.sites.a.onNetwork.nodeId, 'site A snapped: ' + JSON.stringify(r.sites.a));
  assert.ok(r.sites.b.onNetwork && r.sites.b.onNetwork.nodeId, 'site B snapped: ' + JSON.stringify(r.sites.b));
  close(r.sites.a.spurM, 22.26, 0.1, 'site A spurM');
  close(r.sites.b.spurM, 22.26, 0.1, 'site B spurM');
  assert.ok(/different components/.test(r.reasons[0]), r.reasons[0]);
  // Nothing was measured, so no method is claimed - and both envelopes keep the same shape, which is
  // what `protection.method` is for on a success.
  assert.strictEqual(r.diversity.method, null, 'a route that was never measured has no method');
  assert.strictEqual(r.protection.method, null, 'the two envelopes must agree on the method');
  assert.deepStrictEqual(r.notes, [], 'a refusal does not describe legs it never built: ' + JSON.stringify(r.notes));
});

test('a site that never reached the graph is null, and the reason names that site', function () {
  const r = link.design({
    sites: {
      a: { name: 'A', lat: 51.5000, lon: -0.1000 },
      b: { name: 'B', lat: 51.5400, lon: -0.1000 }   // 4.4 km north of the only road
    },
    network: { edges: [{ id: 'road', coords: [p(51.5000, -0.1010), p(51.5000, -0.0990)] }] },
    optics: ER
  }, registry);
  assert.strictEqual(r.ok, false);
  // A was tried first and is on the road; B is the site the reason is about, and null is its answer.
  assert.ok(r.sites.a.onNetwork && r.sites.a.onNetwork.nodeId, 'A is on the road: ' + JSON.stringify(r.sites.a));
  assert.strictEqual(r.sites.b.onNetwork, null, 'B never reached the graph');
  assert.strictEqual(r.sites.b.spurM, null);
  assert.ok(/site B \(B\)/.test(r.reasons[0]) && /not on the network/.test(r.reasons[0]), r.reasons[0]);
  assert.strictEqual(r.diversity.method, null);
  assert.strictEqual(r.protection.method, null);
});

test('a design that was built carries the same method in both envelopes', function () {
  // The block from test/link-design.test.js: north and south streets, no crossing, so the only routes
  // are one round each side - the minimum-cost edge-disjoint pair.
  const grid = { edges: [
    { id: 'north', coords: [p(51.5010, -0.1020), p(51.5010, -0.0960)] },
    { id: 'south', coords: [p(51.4995, -0.1020), p(51.4995, -0.0960)] },
    { id: 'a-north', coords: [p(51.5000, -0.1020), p(51.5010, -0.1020)] },
    { id: 'a-south', coords: [p(51.5000, -0.1020), p(51.4995, -0.1020)] },
    { id: 'b-north', coords: [p(51.5000, -0.0960), p(51.5010, -0.0960)] },
    { id: 'b-south', coords: [p(51.5000, -0.0960), p(51.4995, -0.0960)] }
  ] };
  const sites = { a: { name: 'DC-West', lat: 51.5000, lon: -0.1020 }, b: { name: 'DC-East', lat: 51.5000, lon: -0.0960 } };
  const routed = link.design({ sites: sites, network: grid, optics: ER }, registry);
  assert.strictEqual(routed.ok, true);
  assert.strictEqual(routed.diversity.method, 'suurballe');
  assert.strictEqual(routed.protection.method, routed.diversity.method,
    'protection.method and diversity.method are one fact, not two');

  // A graph-less circuit is the one case that really is straight-line, and it still says so.
  const straight = link.design({ sites: sites, optics: ER }, registry);
  assert.strictEqual(straight.diversity.method, 'straight-line');
  assert.strictEqual(straight.protection.method, 'straight-line');
});

done();
