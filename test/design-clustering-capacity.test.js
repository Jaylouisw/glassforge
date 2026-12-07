'use strict';
// The splitter-site count on a big estate, and the radius a splitter has to cover (gh#486).
//
// The clustering balanced the houses across `k` centres exactly - the capacity was `ceil(n / k)`, the
// perfect share - so at the `k` the ratio asks for every cluster was exactly full and the overflow
// repair had nowhere to put a house: it dropped it into whichever cluster had a free seat, however
// far away. On 400 houses on a 20 x 20 grid at 1:8 that produced 159 splitter sites for a floor of 50
// (3.2x the plant), on 480 houses 144, on 600 houses 180 - and the count fell as the estate grew
// (240 houses: 34 sites, 260: 60), because a larger estate happened to land in a better local optimum.
//
// The capacity is now the splitter ratio - the actual constraint - and the assignment places the
// most-constrained house first, so a cluster fills to at most `ratio` members near its own centre.
// The same 400-house estate is 59 sites, 480 is 74, 600 is 109, and one 600-house clustering drops
// from 25.5 s to 0.9 s.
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

test('400 houses at 1:8 cluster into 59 sites, not the 159 a full-at-the-share capacity produced', function () {
  // 400 / 8 = 50 is the floor; 100 is twice it, which the old capacity cleared by 59 sites.
  const out = sites(400);
  assert.strictEqual(out.clusters.length, 59, '400 houses, 1:8, 500 m');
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
  // The gh#486 symptom: 240 houses needed 34 sites and 260 needed 60. Sampled at 1:8 the count now
  // rises with the demand - 33, 37, 39, 59 for 200, 240, 260 and 400 houses.
  const counts = [200, 240, 260, 400].map(function (n) { return sites(n).clusters.length; });
  assert.deepStrictEqual(counts, [33, 37, 39, 59], 'the sampled ladder');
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
