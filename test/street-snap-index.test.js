'use strict';
// Snapping a property to the street network was the one all-edges scan in a design run.
//
// `snap` asked `nearestOnEdges`, which projected the property onto every edge in the drawing; an
// auto-design run asks it for every property once per candidate topology. On 2026-12-07 that was
// 1.9 s for 300 properties on a 100 x 100 street grid (10,000 nodes, 19,800 edges), and 250
// properties on 70 x 70 streets made a six-topology synthesise take 6.0 s, of which the scan was
// 3.0 s. The graph now files every edge under the cells its bounding box covers (the scheme
// `splitAtInteriorVertices` already kept privately, now shared with `snap`), so a property is
// projected onto the handful of edges around it instead of the town.
//
// What the index may not change is the answer. These cases hold it to the linear scan's: same edge,
// same distance, and null on both sides of the `maxSnapM` line.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');
const street = engine.street;

const LAT = 51.5;
const LON = -0.1;
const SPACING_M = 100;

function p(lat, lon) { return { lat: lat, lon: lon }; }

/** A 20 x 20 block of 100 m streets, plus a diagonal and a side street off it: a box filter has to
 * survive a long edge (its box is a big square) as well as a short one. */
function lane() {
  const dLat = SPACING_M / 111132.95;
  const dLon = SPACING_M / (111319.49 * Math.cos((LAT * Math.PI) / 180));
  const edges = [];
  for (let r = 0; r < 20; r++) {
    const coords = [];
    for (let c = 0; c < 20; c++) coords.push(p(LAT + r * dLat, LON + c * dLon));
    edges.push({ id: 'r' + r, coords: coords });
  }
  for (let c = 0; c < 20; c++) {
    const coords = [];
    for (let r = 0; r < 20; r++) coords.push(p(LAT + r * dLat, LON + c * dLon));
    edges.push({ id: 'c' + c, coords: coords });
  }
  edges.push({ id: 'diag', coords: [p(LAT + 4 * dLat, LON + 4 * dLon), p(LAT + 17 * dLat, LON + 26 * dLon)] });
  edges.push({ id: 'side', coords: [p(LAT + 9 * dLat, LON + 12 * dLon), p(LAT + 12.5 * dLat, LON + 12.3 * dLon)] });
  return { edges: edges };
}

/** A `n x n` grid of 100 m streets, built straight into the graph. */
function gridGraph(n) {
  const dLat = SPACING_M / 111132.95;
  const dLon = SPACING_M / (111319.49 * Math.cos((LAT * Math.PI) / 180));
  const graph = new street.Graph({});
  const at = [];
  for (let r = 0; r < n; r++) {
    at.push([]);
    for (let c = 0; c < n; c++) at[r].push(graph.nodeAt(p(LAT + r * dLat, LON + c * dLon)));
  }
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const here = graph.nodes.get(at[r][c]);
      if (c + 1 < n) graph.addEdge(at[r][c], at[r][c + 1], [here, graph.nodes.get(at[r][c + 1])]);
      if (r + 1 < n) graph.addEdge(at[r][c], at[r + 1][c], [here, graph.nodes.get(at[r + 1][c])]);
    }
  }
  return { graph: graph, at: at };
}

test('the indexed query names the same edge the full scan picks, and nulls where the scan is too far', function () {
  const graph = street.buildGraph(lane(), {});
  let within = 0;
  for (let i = 0; i < 240; i++) {
    const point = p(LAT + ((i * 37) % 1800) * 8.9e-6, LON + ((i * 53) % 2600) * 9.1e-6);
    const full = street.nearestOnEdges(graph, point);
    const indexed = street.nearestOnEdges(graph, point, 250);
    if (!full || full.distM > 250) {
      assert.strictEqual(indexed, null, 'a point beyond the radius answers null: ' + JSON.stringify(point));
      continue;
    }
    within++;
    assert.ok(indexed, 'a point ' + full.distM.toFixed(2) + ' m from the network has an indexed answer');
    assert.strictEqual(indexed.edgeId, full.edgeId, 'same edge at ' + JSON.stringify(point));
    // The same projection, so the distance the drop is measured with cannot move.
    close(indexed.distM, full.distM, 1e-6, 'distance at ' + JSON.stringify(point));
  }
  // 240 probes over a 2 km block have to land near the streets, or this case proves nothing.
  assert.ok(within > 80, 'only ' + within + ' probe points were within 250 m');
  // And a property two kilometres off the drawing is refused by both sides, not merely by the caller:
  // the radius query has to answer null, not the nearest edge of the block it was given.
  for (const far of [p(LAT + 0.05, LON + 0.05), p(LAT - 0.02, LON - 0.02)]) {
    assert.strictEqual(street.nearestOnEdges(graph, far, 250), null, 'no street within 250 m of ' + JSON.stringify(far));
    assert.strictEqual(street.snap(graph, far, { maxSnapM: 250 }), null, 'the property is unresolved');
  }
});

test('an edge across the antimeridian is offered from both of its longitudes', function () {
  // `lonSpans` reads 179.9 -> -179.9 as the 200 m it is, and files the edge under both ends of the
  // range. A query at either end must find it; a box read as 359.8 deg wide would have offered it
  // from everywhere and a box read as min > max from nowhere.
  const graph = street.buildGraph({ edges: [
    { id: 'main', coords: [p(10.0, 179.90), p(10.0, -179.90)] },
    { id: 'side', coords: [p(10.0, 179.98), p(10.004, 179.98)] }
  ] }, {});
  for (const point of [p(10.0003, 179.95), p(10.0003, -179.95), p(10.0021, 179.981)]) {
    const full = street.nearestOnEdges(graph, point);
    const indexed = street.nearestOnEdges(graph, point, 250);
    assert.ok(full && indexed, 'a point 40 m from the line has an answer: ' + JSON.stringify(point));
    assert.strictEqual(indexed.edgeId, full.edgeId, 'same edge at ' + JSON.stringify(point));
    close(indexed.distM, full.distM, 1e-6, 'distance');
  }
});

test('an edge split by an earlier snap is offered as its two halves, not as the edge that left', function () {
  const graph = street.buildGraph(lane(), {});
  const dLat = SPACING_M / 111132.95;
  const dLon = SPACING_M / (111319.49 * Math.cos((LAT * Math.PI) / 180));
  // 5.5 m north of row 3, 14 m east of column 3: the row is the nearer street for both points.
  const a = p(LAT + 3 * dLat + 0.00005, LON + 3 * dLon + 0.0002);
  const b = p(LAT + 3 * dLat + 0.00005, LON + 3 * dLon + 0.0002 + dLon);   // 100 m along the row
  const first = street.snap(graph, a, { maxSnapM: 250 });
  const second = street.snap(graph, b, { maxSnapM: 250 });
  assert.ok(first && second, 'both properties are on the block');
  assert.notStrictEqual(first.nodeId, second.nodeId, 'two properties 100 m apart are two nodes');
  for (const pair of [[a, first], [b, second]]) {
    const indexed = street.nearestOnEdges(graph, pair[0], 250);
    assert.ok(indexed, 'the split edge still answers: ' + JSON.stringify(pair[0]));
    assert.ok(graph.edges.has(indexed.edgeId), 'the answer is an edge in the graph, not a removed id');
    // The distance is the property's own drop, which the snap measured before the split.
    close(indexed.distM, pair[1].spurM, 0.02, 'drop at ' + JSON.stringify(pair[0]));
  }
  // And the route between the two properties runs along the street they are both on.
  const run = street.routePath(graph, first.nodeId, second.nodeId);
  assert.ok(run, 'the two nodes are connected');
  close(run.lengthM, 100, 1.5, '100 m apart on the street');
});


test('a T-junction added after the index was built is reached without a rebuild', function () {
  // `planarize` splits the main road where the side street's end lands on it, and those halves go
  // through `addEdge` - which files them in the index snapping already built. A stale index here is
  // the skill's T-junction invariant failing one layer down: the side street would stay a second
  // component and its property would come back "not on the street network".
  const graph = street.buildGraph({ edges: [
    { id: 'main', coords: [p(LAT, LON), p(LAT, LON + 0.01)] }
  ] }, {});
  const first = street.snap(graph, p(LAT + 0.00005, LON + 0.004), { maxSnapM: 250 });
  assert.ok(first, 'the first property snaps, and builds the index');

  graph.addLine({ id: 'side', coords: [p(LAT + 0.002, LON + 0.006), p(LAT, LON + 0.006)] });
  const splits = street.planarize(graph);
  assert.ok(splits >= 1, 'the side street meets the main road where the road had no vertex');

  const property = p(LAT + 0.00005, LON + 0.006);
  const found = street.nearestOnEdges(graph, property, 250);
  assert.ok(found, 'the property on the side street has a street');
  close(found.distM, 0, 0.5, 'the property sits on the side street');
  const snapped = street.snap(graph, property, { maxSnapM: 250 });
  assert.ok(snapped, 'and it snaps');
  // 0.002 deg of longitude at 51.5 is 138.6 m, plus the 5.6 m from the main road up the side street.
  const run = street.routePath(graph, first.nodeId, snapped.nodeId);
  assert.ok(run, 'the two streets are one component');
  close(run.lengthM, 144.2, 2, 'along the main road to the junction, then up the side street');
});

test('300 properties on a 10,000-node street grid snap in the time a design run can wait for', function () {
  const built = gridGraph(100);
  const dLat = SPACING_M / 111132.95;
  const dLon = SPACING_M / (111319.49 * Math.cos((LAT * Math.PI) / 180));
  const points = [];
  for (let i = 0; i < 300; i++) {
    const r = 1 + (i * 37) % 98;
    const c = 1 + (i * 53) % 98;
    points.push(p(LAT + r * dLat + 0.0003, LON + c * dLon - 0.0002));
  }
  const started = Date.now();
  let snapped = 0;
  for (const point of points) if (street.snap(built.graph, point, { maxSnapM: 250 })) snapped++;
  const elapsed = Date.now() - started;
  assert.strictEqual(snapped, 300, 'every property is on the grid');
  // The all-edges scan took 1,912 ms for these 300 on this machine on 2026-12-07; the index takes
  // ~100 ms including the one build. The ceiling is a guard with an order of magnitude of headroom,
  // not a stopwatch - and it is below the scan's figure, so putting the scan back fails it.
  assert.ok(elapsed < 1000, '300 snaps over 19,800 edges took ' + elapsed + ' ms, over the 1,000 ms ceiling');
});

done();
