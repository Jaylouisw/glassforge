'use strict';
// A routed tree only asks questions about the terminals it was given.
//
// `routedTree` is called once per PON splitter site (gh#363 measured 207 calls for 250 properties
// over three ratio candidates), and every call ran a full Dijkstra over the town even though the
// site's cluster is a few hundred metres across. The search now takes the node ids it must answer
// for and stops once the last of them is settled: the frontier beyond a settled target can never
// improve a distance that is already final, so the tree is the same tree, and the work spent on
// nodes farther from the root than every house in the cluster is not done.
//
// What the early stop may not move is a number. The distances and the parent chain of every target
// are the full search's, bit for bit, and a target the graph cannot reach still makes the search
// drain its frontier and report Infinity - the state `routedTree` turns into `unresolved`.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');
const street = engine.street;

const SPACING_M = 100;
const LAT = 51.5;
const LON = -0.1;
const dLat = SPACING_M / 111132.95;
const dLon = SPACING_M / (111319.49 * Math.cos(LAT * Math.PI / 180));

/** A `n x n` grid of 100 m streets, built straight into the graph. */
function gridGraph(n) {
  const graph = new street.Graph({});
  const at = [];
  for (let r = 0; r < n; r++) {
    at.push([]);
    for (let c = 0; c < n; c++) at[r].push(graph.nodeAt({ lat: LAT + r * dLat, lon: LON + c * dLon }));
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

/** The node ids from `id` back to `rootId` through a parent map, or null when one is unsettled. */
function chain(parent, rootId, id) {
  const out = [id];
  let cursor = id;
  const guard = new Set();
  while (cursor !== rootId) {
    if (guard.has(cursor)) return null;
    guard.add(cursor);
    const step = parent.get(cursor);
    if (!step) return null;
    out.push(step.nodeId);
    cursor = step.nodeId;
  }
  return out;
}

function finiteCount(dist) {
  let n = 0;
  for (const d of dist.values()) if (d !== Infinity) n++;
  return n;
}

test('a targeted search answers every target as the full search does, and settles little else', function () {
  const built = gridGraph(40);
  const graph = built.graph;
  const root = built.at[5][5];
  const targets = new Set();
  for (let r = 5; r <= 8; r++) for (let c = 5; c <= 8; c++) targets.add(built.at[r][c]);

  const full = street.dijkstra(graph, root);
  const near = street.dijkstra(graph, root, { targets: targets });

  for (const id of targets) {
    assert.strictEqual(near.dist.get(id), full.dist.get(id), 'the same distance to target ' + id);
    assert.deepStrictEqual(chain(near.parent, root, id), chain(full.parent, root, id),
      'the same shortest-path chain to target ' + id);
  }
  // The corner 39 blocks away is not on any cluster path. The full search reports it; the earlier
  // stopping one never pops it, because the last target is settled first - the work gh#363 measured.
  assert.ok(isFinite(full.dist.get(built.at[39][39])), 'the full search reaches the far corner');
  assert.strictEqual(near.dist.get(built.at[39][39]), Infinity, 'the targeted search never settles it');
  // A 4 x 4 block of targets cannot require the 1,600-node grid: the frontier out to the farthest
  // target is a few hundred nodes here, with the tie-break and the block boundary adding the rest.
  assert.ok(finiteCount(near.dist) < 500, 'settled ' + finiteCount(near.dist) + ' of 1,600 nodes for a 4 x 4 block');
});

test('an unreachable target drains the frontier, so reachability is reported, not guessed', function () {
  const graph = new street.Graph({});
  const root = graph.nodeAt({ lat: LAT, lon: LON });
  const a = graph.nodeAt({ lat: LAT, lon: LON + dLon });
  const b = graph.nodeAt({ lat: LAT, lon: LON + 2 * dLon });
  const island = graph.nodeAt({ lat: LAT + 5 * dLat, lon: LON + 5 * dLon });
  graph.addEdge(root, a, [graph.nodes.get(root), graph.nodes.get(a)]);
  graph.addEdge(a, b, [graph.nodes.get(a), graph.nodes.get(b)]);
  // `island` is on the map and in no component with the root.
  const targets = new Set([a, b, island]);
  const full = street.dijkstra(graph, root);
  const targeted = street.dijkstra(graph, root, { targets: targets });
  assert.strictEqual(targeted.dist.get(a), full.dist.get(a), 'a reachable target keeps its distance');
  assert.strictEqual(targeted.dist.get(b), full.dist.get(b), 'a reachable target keeps its distance');
  assert.strictEqual(targeted.dist.get(island), Infinity, 'the island is still unreachable');
  assert.strictEqual(targeted.parent.get(island), undefined, 'and has no parent to walk');
});

test('a routed tree is the same tree with the early stop, measured edge by edge', function () {
  const built = gridGraph(20);
  const graph = built.graph;
  const root = built.at[2][2];
  const terminals = [];
  const cells = [[3, 3], [3, 7], [6, 4], [8, 8], [9, 3]];
  cells.forEach(function (cell, i) {
    terminals.push({ id: 'd' + (i + 1), nodeId: built.at[cell[0]][cell[1]], spurM: 0 });
  });
  // A house the graph cannot reach: it must surface in `unresolved`, not be straightened in.
  const marooned = graph.nodeAt({ lat: LAT + 30 * dLat, lon: LON + 30 * dLon });
  terminals.push({ id: 'd6', nodeId: marooned, spurM: 0 });

  const tree = street.routedTree(graph, root, terminals, {});
  assert.deepStrictEqual(tree.unresolved, ['d6'], 'the unreachable house is named');
  assert.ok(tree.edges.length > 0, 'the reachable houses are routed');

  // Every emitted edge is a shortest path between its own endpoints, at the length the full
  // search measures for that pair - the independent way to say "same tree, not an approximate one".
  for (const edge of tree.edges) {
    const run = street.routePath(graph, edge.from, edge.to);
    assert.ok(run, 'edge ' + edge.from + '->' + edge.to + ' is routable');
    // The tree rounds a span to 0.1 m for the bill of materials, so the comparison is to that.
    close(edge.lengthM, run.lengthM, 0.05, 'edge ' + edge.from + '->' + edge.to + ' is a shortest path');
  }
  // The union is counted once: the trunk to (3,3) carries both the (3,7) and the (6,4) branches.
  // The blocks are 100 m, so the union is 21 of them - 1 + 1 + 4 + 3 + 2 + 2 + 6 + 2 - and the
  // haversine of a 0.0009 deg step is a shade under 100 m, hence the 3 m tolerance.
  close(tree.totalM, 2100, 3, 'the tree is 21 blocks of 100 m');
  let pairwise = 0;
  for (const terminal of terminals) {
    const run = street.routePath(graph, root, terminal.nodeId);
    if (run) pairwise += run.lengthM;
  }
  // 2 + 6 + 6 + 12 + 8 blocks of 100 m: charging each house its own route counts the shared
  // trunk once per house, which the tree must not do.
  assert.ok(tree.totalM < pairwise - 1, 'the tree counts the trunk once, not ' + pairwise.toFixed(1) + ' m');
});

done();
