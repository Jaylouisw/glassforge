'use strict';
// The clustering pass compares the same pairs over and over. A PON candidate's splitter count climbs
// k + 1 until the radius constraint holds, and every attempt reruns the whole k-means pass - whose
// centres are medoids, so every comparison is one demand point against another. On a 250-property
// estate that was 64,801,321 `distanceM` calls for one split ratio, 6.3 s of a three-candidate design
// (gh#363). `pointDistances` tabulates those pairs once for the whole escalation.
//
// A table is only safe if it answers what it replaces, to the bit. The medoid pick reads
// `cost < bestCost - 1e-6` and the overflow pass reads `Math.abs(dx - dy) > 1e-6`, so a last-bit
// difference can move a house to a different splitter and change the plant. Two consequences are
// pinned here: each cell is filled with `distanceM(points[i], points[j], factor)` in the order the
// caller asks (never mirrored from the other direction - `Math.sin(-x)` is not required to be
// bit-identical to `-Math.sin(x)`), and a centre is always one of the demand points, which is the
// invariant that makes point-to-point tabulation cover every distance the pass measures.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const HEAD_END = { lat: 51.5, lon: -0.12 };

/** A lattice of `n` houses, `stepDeg` apart, offset off any round coordinate. */
function lattice(n, stepDeg) {
  const step = stepDeg || 0.0021;
  const side = Math.ceil(Math.sqrt(n));
  const points = [];
  let i = 0;
  for (let row = 0; row < side && i < n; row++) {
    for (let col = 0; col < side && i < n; col++) {
      i++;
      points.push({
        id: 'h' + i,
        label: 'H' + i,
        lat: 51.5 + 0.0007 + row * step,
        lon: -0.12 + 0.0009 + col * step
      });
    }
  }
  return points;
}

test('the distance table answers what distanceM answers, in either argument order', function () {
  const points = lattice(40);
  const factor = 1.2;
  const between = engine.design.pointDistances(points, factor);
  let checked = 0;
  for (let i = 0; i < points.length; i++) {
    for (let j = 0; j < points.length; j++) {
      // 40 x 40 = 1,600 ordered pairs. The reversed lookup is checked separately rather than assumed
      // equal to the forward one, because the tie-breaks in the pass compare against 1e-6.
      assert.ok(Object.is(between(i, j), engine.geo.distanceM(points[i], points[j]) * factor),
        'd(' + i + ',' + j + ') must be distanceM x factor, exactly; got ' + between(i, j) +
        ' want ' + (engine.geo.distanceM(points[i], points[j]) * factor));
      checked++;
    }
  }
  assert.strictEqual(checked, 1600, 'every ordered pair of the 40 x 40 fixture');
});

test('a cluster centre is one of the demand points - the medoid the table measures', function () {
  // If a centre ever became a mean of its members, every distance in the assignment and medoid loops
  // would stop being point-to-point and the table would answer a different question from the one the
  // pass asks. The fixture's centres must therefore be coordinates that a house already carries, bit
  // for bit, at every ratio and pass count.
  const points = lattice(60);
  const coords = new Map(points.map(function (p) { return [p.id, p]; }));
  let clusters = 0;
  for (const ratio of [4, 8, 16]) {
    for (const iterations of [1, 2, 8]) {
      const out = engine.design.clusterPoints(points, HEAD_END, ratio, 500, 1.2, iterations);
      assert.ok(out.clusters.length > 0, 'ratio ' + ratio + ' clusters the estate');
      for (const cluster of out.clusters) {
        const match = points.some(function (p) {
          return Object.is(p.lat, cluster.centre.lat) && Object.is(p.lon, cluster.centre.lon);
        });
        assert.ok(match, 'a centre at ' + cluster.centre.lat + ',' + cluster.centre.lon +
          ' is not one of the demand points (ratio ' + ratio + ', ' + iterations + ' pass(es))');
        assert.ok(cluster.members.length > 0, 'a returned cluster has members');
        for (const member of cluster.members) assert.ok(coords.has(member.id), 'a member is a demand point');
        clusters++;
      }
    }
  }
  assert.ok(clusters > 0, 'the loops above ran');
});

test('above the table cap the run measures each pair instead of tabulating it', function () {
  // 5,000 houses is 200 MB of doubles, so past `POINT_TABLE_MAX` the closure measures on demand -
  // exactly what every run did before the table existed. The far pair is the one a truncated or
  // row-major-mis-indexed table would get wrong.
  const n = engine.design.POINT_TABLE_MAX + 1;
  const points = lattice(n);
  assert.strictEqual(points.length, n, 'the fixture is one point past the cap');
  const between = engine.design.pointDistances(points, 1);
  const pairs = [[0, 0], [0, n - 1], [n - 1, 0], [n - 1, n - 1], [7, n - 3]];
  for (const [i, j] of pairs) {
    assert.ok(Object.is(between(i, j), engine.geo.distanceM(points[i], points[j])),
      'fallback d(' + i + ',' + j + ')');
  }
});

test('an empty demand list is refused by name, not answered with no clusters', function () {
  // Before the pass walked indices it died on `points[0].lat`, which at least stopped. With indices an
  // unguarded pass returns `{ clusters: [], k: 1 }` - and an empty cluster list is the shape the
  // `kmeansIterations: 0` refusal exists to stop, because a candidate that clusters nobody is still
  // ranked `feasible`. The refusal names the input rather than the symptom.
  const err = throws(function () { engine.design.clusterPoints([], HEAD_END, 8, 500, 1.2, 8); },
    'at least one point', 'an empty demand list');
  assert.ok(err instanceof TypeError, 'a client-caused refusal is a TypeError, so the endpoint answers 400');
});

done();
