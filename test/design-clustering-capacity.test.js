'use strict';
// The splitter-site count on a big estate, and the cluster a splitter has to cover (gh#486).
//
// The clustering used to balance the houses across `k` centres exactly - the capacity was
// `ceil(n / k)`, the perfect share - so at the `k` the ratio asks for every cluster was full and the
// overflow repair had nowhere to put a house: it dropped it into whichever cluster had room, however
// far away. On 400 houses on a 20 x 20 grid at 1:8 that produced clusters spanning 2.6 km and 156
// splitter sites for a floor of 50 - three times the plant, and a number that fell when a bigger
// estate happened to land in a better local optimum (400 houses: 156 sites, 480: 144, 520: 158).
//
// The capacity is now the splitter ratio - the actual constraint - and the assignment places the
// most-constrained house first, so a cluster fills to at most `ratio` members near its centre. The
// same 400-house estate is 56 sites, 480 is 74, 520 is 83.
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

test('400 houses at 1:8 cluster into 56 sites, not the 156 a full-at-the-share capacity produced', function () {
  // 400 / 8 = 50 is the floor; 100 is twice it, which the old capacity cleared by 56 sites.
  const out = sites(400);
  assert.strictEqual(out.clusters.length, 56, '400 houses, 1:8, 500 m');
  assert.ok(out.clusters.length <= 2 * Math.ceil(400 / 8),
    'no more than twice the ratio floor, got ' + out.clusters.length + ' for 50');
  for (const cluster of out.clusters) {
    assert.ok(cluster.members.length <= 8, 'a cluster holds at most the splitter ratio, got ' + cluster.members.length);
    // The radius is measured from the medoid, and it is the constraint `maxDropM` describes - a
    // cluster that spans 2.6 km on a 500 m limit is the bug this file pins.
    assert.ok(cluster.maxDistM <= 500 + 1e-6, 'a cluster inside maxDropM, got ' + cluster.maxDistM.toFixed(1) + ' m');
  }
});

test('the site count does not fall as the estate grows', function () {
  // The gh#486 symptom: 240 houses needed 67 sites and 260 needed 37. Sampled at 1:8 the count now
  // rises with the demand - 28, 37, 41, 56 for 200, 240, 260 and 400 houses.
  const counts = [200, 240, 260, 400].map(function (n) { return sites(n).clusters.length; });
  assert.deepStrictEqual(counts, [28, 37, 41, 56], 'the sampled ladder');
  for (let i = 1; i < counts.length; i++) {
    assert.ok(counts[i] >= counts[i - 1], 'more houses, no fewer sites: ' + counts.join(', '));
  }
});

test('the clustering does not depend on the row order of the demand', function () {
  // `radialOrder` is what makes this true (gh#478); the capacity fix must not reopen it. The site
  // count is the coarse read; the plant's first span is what a reversed list used to move.
  const points = grid(240, 20);
  const forward = engine.design.clusterPoints(points, HEAD_END, 8, 500, 1.2, 8);
  const backward = engine.design.clusterPoints(points.slice().reverse(), HEAD_END, 8, 500, 1.2, 8);
  assert.strictEqual(forward.clusters.length, backward.clusters.length, 'same site count either way');
  const centres = forward.clusters.map(function (c) { return c.centre.lat + ',' + c.centre.lon; }).sort();
  const reversed = backward.clusters.map(function (c) { return c.centre.lat + ',' + c.centre.lon; }).sort();
  assert.deepStrictEqual(reversed, centres, 'the same splitter positions either way');
});

done();
