'use strict';
// `routeMethod` is `street-graph (N edges, X km)` and the auto-design note says the runs were
// "Routed along N street edges". A graph of ONE street - a single road through an estate, the shape
// most first imports have - printed `street-graph (1 edges, 0.139 km)` and "Routed along 1 street
// edges": a count and the noun it counts disagreeing about one edge, in the two sentences a planner
// reads before they buy cable. docs/AUTO-DESIGN.md writes the shape as `street-graph (N edges, X km)`,
// where N is a count, so the noun has to agree with it; every other sentence in the engine already
// does (the diversity line writes `1 shared segment(s)`, the candidate label `1 splitter site(s)`).
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function p(lat, lon) { return { lat: lat, lon: lon }; }

// 0.002 deg of longitude at 51.5 N is 138.5 m (0.002 x 111320 x cos(51.5)); the exact figure is not
// what this test is about, only the count noun in front of it.
const ONE_ROAD = { edges: [{ id: 'the-road', coords: [p(51.5, -0.1000), p(51.5, -0.0980)] }] };
const TWO_ROADS = { edges: [
  { id: 'west', coords: [p(51.5, -0.1000), p(51.5, -0.0990)] },
  { id: 'east', coords: [p(51.5, -0.0990), p(51.5, -0.0980)] }
] };

// Three houses on the centreline, head end at the west end of the road: both sites are ON the graph,
// so this is a design and not a refusal.
const DEMAND = 'label,lat,lon\nCasa 1,51.5,-0.0994\nCasa 2,51.5,-0.0990\nCasa 3,51.5,-0.0986';
const HEAD_END = { lat: 51.5, lon: -0.0998, name: 'PoP' };

function synthesise(network) {
  return engine.design.synthesise(DEMAND, { headEnd: HEAD_END, technology: 'pon', network: network }, registry);
}

test('a one-edge graph is "1 edge", not "1 edges", in routeMethod and the note', function () {
  const r = synthesise(ONE_ROAD);
  assert.strictEqual(r.ok, true, 'three houses on one road are a design: ' + JSON.stringify(r.notes));
  // "street-graph (1 edge, " - the noun is singular because the count is one.
  assert.strictEqual(r.routeMethod.slice(0, 22), 'street-graph (1 edge, ', 'routeMethod: ' + r.routeMethod);
  const note = r.notes.filter(function (n) { return n.indexOf('Routed along') === 0; })[0];
  assert.ok(note, 'a routed design says how it was routed: ' + JSON.stringify(r.notes));
  assert.strictEqual(note.slice(0, 24), 'Routed along 1 street ed', 'note: ' + note);
  assert.ok(note.indexOf('Routed along 1 street edge (') === 0, 'note: ' + note);
});

test('a two-edge graph keeps the plural it has always printed', function () {
  const r = synthesise(TWO_ROADS);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.routeMethod.slice(0, 23), 'street-graph (2 edges, ', 'routeMethod: ' + r.routeMethod);
  const note = r.notes.filter(function (n) { return n.indexOf('Routed along') === 0; })[0];
  assert.ok(note && note.indexOf('Routed along 2 street edges (') === 0, 'note: ' + note);
});

test('a link over a one-edge graph is "1 edge" too', function () {
  // Two sites 0.004 deg apart on the one road (445 m of duct), same optics at each end.
  const r = engine.link.design({
    sites: { a: { name: 'DC-A', lat: 51.5, lon: -0.0996 }, b: { name: 'DC-B', lat: 51.5, lon: -0.0984 } },
    optics: { a: 'sfp-1g-lx-10km', b: 'sfp-1g-lx-10km' },
    network: ONE_ROAD
  }, registry);
  assert.strictEqual(r.ok, true, JSON.stringify(r.reasons));
  assert.strictEqual(r.routeMethod.slice(0, 22), 'street-graph (1 edge, ', 'routeMethod: ' + r.routeMethod);
});

done();
