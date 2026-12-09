'use strict';
// The merge's winner, not just its count (gh#815).
//
// `mergeClusters` used to find the best pair by re-testing every pair of live clusters after every
// merge: one merge per iteration, O(m2) pair tests per iteration, and most of those tests were the
// same two clusters as the iteration before. On a 40-wide grid that is 338 ms for 400 houses and
// 14.4 s for 1,600 through `POST /api/design/synthesise`, with ~79 % of the run in the merge loop.
//
// The pass now scores each pair once, keeps the score, and finds the winner in a max-heap with lazy
// invalidation, so only the pairs that name the merged cluster are recomputed. The partition is
// required to be *identical* - the merge order, the largest-union-first rule and the tie-breaks are
// deliberate and pinned - so the cost was the only thing allowed to move.
//
// `scanMerge` below is the scan as it was, kept as the oracle: same scoring (`design.mergeCandidate`,
// the function under test shares it), same comparison, same iteration order. The test asserts the heap
// and the scan answer the same clusters on the shapes that make this merge hard - exact grids where
// every gap ties to the last bit, symmetric rings where every coordinate ties, duplicated coordinates,
// and a ratio that does not divide the estate - and then pins the 1,600-house case from the issue.
const { test, assert, done } = require('./harness');
const design = require('../engine/design');

function cmpCoords(a, b) {
  if (a.lat !== b.lat) return a.lat < b.lat ? -1 : 1;
  if (a.lon !== b.lon) return a.lon < b.lon ? -1 : 1;
  return 0;
}

/** The merge as it stood before gh#815: the full scan, over the same scoring. */
function scanMerge(points, ratio, maxDropM, between) {
  const clusters = points.map(function (p, i) { return { members: [i], medoid: i }; });
  for (;;) {
    let best = null;
    for (let a = 0; a < clusters.length; a++) {
      for (let b = a + 1; b < clusters.length; b++) {
        const candidate = design.mergeCandidate(clusters[a], clusters[b], ratio, maxDropM, between);
        if (!candidate) continue;
        let better = false;
        if (!best) better = true;
        else if (candidate.size !== best.size) better = candidate.size > best.size;
        else if (Math.abs(candidate.gap - best.gap) > 1e-9) better = candidate.gap < best.gap;
        else if (cmpCoords(points[candidate.medoid], points[best.medoid]) !== 0) {
          better = cmpCoords(points[candidate.medoid], points[best.medoid]) < 0;
        } else better = candidate.medoid < best.medoid;
        if (better) best = { a: a, b: b, medoid: candidate.medoid, size: candidate.size, gap: candidate.gap };
      }
    }
    if (!best) break;
    const keep = clusters[best.a];
    const drop = clusters[best.b];
    keep.members = keep.members.concat(drop.members).sort(function (x, y) { return x - y; });
    keep.medoid = best.medoid;
    clusters.splice(best.b, 1);
  }
  return clusters;
}

/** Two partitions by the cluster contents and the site each one picked. */
function partition(clusters) {
  return clusters.map(function (c) { return c.medoid + ':' + c.members.join(','); });
}

function samePartition(points, ratio, maxDropM) {
  const between = design.pointDistances(points, 1.2);
  const fast = design.mergeClusters(points, ratio, maxDropM, between);
  const slow = scanMerge(points, ratio, maxDropM, between);
  assert.deepStrictEqual(partition(fast), partition(slow),
    'the heap and the scan disagreed at ' + points.length + ' houses, 1:' + ratio + ', ' + maxDropM + ' m');
  return fast;
}

function grid(n, cols) {
  const points = [];
  for (let i = 0; i < n; i++) {
    points.push({ lat: 51.5 + Math.floor(i / cols) * 0.0013, lon: -0.1 + (i % cols) * 0.0019 });
  }
  return points;
}

/** A seeded jitter, so the corpus is random but the failure is reproducible. */
function jitter(n, cols, seed, spreadDeg) {
  let s = seed >>> 0;
  function next() { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }
  const points = [];
  for (let i = 0; i < n; i++) {
    points.push({
      lat: 51.5 + Math.floor(i / cols) * 0.0013 + (next() - 0.5) * spreadDeg,
      lon: -0.1 + (i % cols) * 0.0019 + (next() - 0.5) * spreadDeg
    });
  }
  return points;
}

test('the heap merge answers exactly the partition the full scan answered', function () {
  let cases = 0;
  for (const n of [1, 2, 3, 7, 13, 24, 36, 60, 100, 150, 220]) {
    for (const ratio of [1, 2, 4, 8, 16, 32]) {
      for (const maxDropM of [80, 250, 500, 2000]) {
        samePartition(grid(n, Math.min(n, 7)), ratio, maxDropM);
        cases++;
      }
    }
  }
  // 264 exact grids: every distance in a grid repeats exactly, so these are the cases where the
  // ordering's gap and coordinate tie-breaks decide most merges.
  assert.strictEqual(cases, 264, 'the grid corpus');
});

test('the heap merge agrees on jittered, symmetric and duplicated-coordinate estates', function () {
  for (const seed of [1, 7, 42, 99, 1234, 98765]) {
    for (const n of [30, 90, 200]) samePartition(jitter(n, 10, seed, 0.0004), 8, 350);
    samePartition(jitter(120, 12, seed, 0.0016), 32, 700);
  }
  // Concentric rings: every house on a ring is equidistant from the head end, and a 2-house merge is
  // an exact tie, so the medoid tie-break carries the whole partition.
  for (const rings of [1, 2, 3, 4]) {
    for (const per of [4, 6, 8, 12]) {
      const points = [];
      for (let r = 1; r <= rings; r++) {
        for (let k = 0; k < per; k++) {
          const angle = (2 * Math.PI * k) / per;
          points.push({ lat: 51.5 + r * 0.002 * Math.sin(angle), lon: -0.1 + r * 0.003 * Math.cos(angle) });
        }
      }
      samePartition(points, 8, 400);
    }
  }
  // Two addresses at one geocode are one point to `between`, so the coordinate cannot break their tie.
  samePartition([
    { lat: 51.5, lon: -0.1 }, { lat: 51.5, lon: -0.1 }, { lat: 51.5, lon: -0.1 },
    { lat: 51.5005, lon: -0.1 }, { lat: 51.5005, lon: -0.1 }
  ], 8, 200);
  samePartition(Array.from({ length: 9 }, function () { return { lat: 51.5, lon: -0.1 }; }), 4, 10);
});

test('a ratio that does not divide the estate still merges the way the scan did', function () {
  // 37 houses at 1:5: the last few clusters are smaller than the ratio, which is where a heap keyed on
  // size walks a different order from the scan unless the position tie-break is carried.
  const merged = samePartition(grid(37, 7), 5, 420);
  assert.ok(merged.length > 0);
});

test('1,600 houses merge in one partition, not one amendment per house', function () {
  // The gh#815 case: 40-wide grid, 500 m, 1:8. It read 14,410 ms through the HTTP surface before the
  // cache; the count is pinned because the merge order decides it, and `clusterPoints` is where the
  // design reads it. 201 sites - the merge's cover, close to the 200 ratio floor.
  const points = grid(1600, 40).map(function (p, i) { return { id: 'd' + (i + 1), lat: p.lat, lon: p.lon }; });
  const out = design.clusterPoints(points, { lat: 51.49, lon: -0.12 }, 8, 500, 1.2, 0);
  assert.strictEqual(out.k, 201, '1,600 houses at 1:8 on a 40-wide grid');
  assert.strictEqual(out.clusters.length, 201);
  for (const cluster of out.clusters) {
    assert.ok(cluster.members.length <= 8, 'a cluster holds at most the splitter ratio');
    assert.ok(cluster.maxDistM <= 500 + 1e-6, 'a cluster inside maxDropM, got ' + cluster.maxDistM.toFixed(1) + ' m');
  }
});

done();
