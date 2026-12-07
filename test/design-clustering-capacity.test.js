'use strict';
// The splitter-site count on a big estate, and the radius a splitter has to cover (gh#486).
//
// The count used to jump about with the size of the demand. The pass escalated `k` one at a time from
// the ratio floor, re-seeded k-means from the farthest house at every `k`, and accepted the first `k`
// whose clusters all fit the ratio and `maxDropM`. Because each `k` is a different local optimum, a
// bigger estate could land on a *smaller* count: on the 20-wide grid below, 240 houses at 1:8 needed 34
// sites and 260 needed 60, and at 1:32 the ladder read 8, 19, 18, 19, 25, 20, 24, 26, 33, 40.
//
// `clusterPoints` now merges upwards: every house starts as its own cluster and the pair whose union is
// a legal cluster is merged, largest union first and then the closest medoids. A merge is only taken
// when one of the houses in the union is within `maxDropM` of every other and the union fits the
// splitter ratio, so both constraints are tested on the partition that will be built. The count falls
// out of the geometry rather than out of a guessed `k`, and on the ladder below it does not fall as the
// estate grows. It is a greedy cover, not the smallest one: 27 sites for 25 at the floor on 200 houses.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const HEAD_END = { lat: 51.49, lon: -0.12 };

/** `n` houses on a 20-wide grid, 0.0013 deg lat and 0.0019 deg lon apart - the shape gh#486 measured. */
function grid(n, cols) {
  const points = [];
  for (let i = 0; i < n; i++) {
    points.push({
      id: 'd' + (i + 1),
      label: 'House ' + (i + 1),
      lat: 51.5 + Math.floor(i / cols) * 0.0013,
      lon: -0.1 + (i % cols) * 0.0019
    });
  }
  return points;
}

function sites(n) {
  const out = engine.design.clusterPoints(grid(n, 20), HEAD_END, 8, 500, 1.2, 8);
  return { clusters: out.clusters, k: out.k };
}

test('400 houses at 1:8 merge into 53 sites, close to the ratio floor of 50', function () {
  // 400 / 8 = 50 is the floor; 53 is the merge's cover, against the 159 the old full-at-the-share
  // capacity produced and the 59 the first-feasible-k escalation stopped at.
  const out = sites(400);
  assert.strictEqual(out.clusters.length, 53, '400 houses, 1:8, 500 m');
  assert.ok(out.clusters.length <= 2 * Math.ceil(400 / 8),
    'no more than twice the ratio floor, got ' + out.clusters.length + ' for 50');
  for (const cluster of out.clusters) {
    assert.ok(cluster.members.length <= 8, 'a cluster holds at most the splitter ratio, got ' + cluster.members.length);
    // The radius is measured from the medoid and is the constraint `maxDropM` describes: a cluster
    // spanning kilometres on a 500 m limit is the bug this file pins.
    assert.ok(cluster.maxDistM <= 500 + 1e-6, 'a cluster inside maxDropM, got ' + cluster.maxDistM.toFixed(1) + ' m');
  }
});

test('the site count does not fall as the estate grows', function () {
  // The gh#486 symptom: 240 houses needed 34 sites and 260 needed 60 on `main`. The whole ladder now
  // rises - 27, 31, 34, 36, 40, 43, 48, 53, 58, 63 for 200..480 houses at 1:8 - and the pinned list is
  // the regression: a change that makes a bigger estate cheaper must disagree with this line.
  const counts = [200, 240, 260, 280, 300, 320, 360, 400, 440, 480].map(function (n) {
    return sites(n).clusters.length;
  });
  assert.deepStrictEqual(counts, [27, 31, 34, 36, 40, 43, 48, 53, 58, 63], 'the 1:8 ladder');
  for (let i = 1; i < counts.length; i++) {
    assert.ok(counts[i] >= counts[i - 1], 'more houses, no fewer sites: ' + counts.join(', '));
  }
});

test('at 1:32, where the radius rather than the ratio binds, the count still rises', function () {
  // This is the half the previous fixes left open: the ratio floor at 1:32 is 7..15, and the 500 m
  // radius is what decides the count. The first-feasible-k escalation read 8, 19, 18, 19, 25, 20, ...
  // here. Merging towards the largest legal union reads 8, 12, 12, 12, 12, 15, 16, 16, 20, 20.
  const counts = [200, 240, 260, 280, 300, 320, 360, 400, 440, 480].map(function (n) {
    return engine.design.clusterPoints(grid(n, 20), HEAD_END, 32, 500, 1.2, 8).clusters.length;
  });
  assert.deepStrictEqual(counts, [8, 12, 12, 12, 12, 15, 16, 16, 20, 20], 'the 1:32 ladder');
  for (let i = 1; i < counts.length; i++) {
    assert.ok(counts[i] >= counts[i - 1], 'more houses, no fewer sites: ' + counts.join(', '));
  }
});

test('the clustering does not depend on the row order of the demand', function () {
  // `radialOrder` is what makes this true (gh#478) and the coordinate tie-break what extended it to a
  // symmetric grid (gh#479); the capacity fix must not reopen either.
  const points = grid(240, 20);
  const forward = engine.design.clusterPoints(points, HEAD_END, 8, 500, 1.2, 8);
  const backward = engine.design.clusterPoints(points.slice().reverse(), HEAD_END, 8, 500, 1.2, 8);
  assert.strictEqual(forward.clusters.length, backward.clusters.length, 'same site count either way');
  const centres = forward.clusters.map(function (c) { return c.centre.lat + ',' + c.centre.lon; }).sort();
  const reversed = backward.clusters.map(function (c) { return c.centre.lat + ',' + c.centre.lon; }).sort();
  assert.deepStrictEqual(reversed, centres, 'the same splitter positions either way');
});

done();
