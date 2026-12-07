'use strict';
// Clustering was the one place in auto-design that read the *order* of the demand list.
//
// `kmeans` seeded its first centre with the point nearest the head end (strict `<`, so the first of two
// equidistant houses won), placed a cluster's medoid at the first member whose total distance did not
// beat the incumbent by 1e-6, and sent an assignment tie to the lowest centre index. The array is the
// caller's row order (`demand.prepare` numbers rows d1, d2, ...), so a spreadsheet sort - or the same
// export reversed - was a different design:
//
//   - a *seed* tie: a symmetric estate has four houses the same distance from the head end, and the
//     seed landed on whichever house the list named first, rotating the whole clustering with it;
//   - a *medoid* tie: a two-house cluster is always an exact tie, so the splitter site was whichever
//     row came first.
//
// Measured on eight houses in four quadrants around the head end: 35,061.6 fibre-metres one way,
// 52,588.8 with the list reversed (gh#478). Measured on two houses 111 m and 445 m from the head end:
// reversing the list put the splitter on the far house and quoted 11,211 instead of 6,407.4.
//
// `clusterPoints` now sorts the demand into one canonical order (`radialOrder`: nearest the head end
// first, then clockwise from due west) before any pass, so every tie above breaks the same way
// whatever order the rows arrive in. An estate whose rows already run outwards from the exchange sorts
// to itself, which is why nothing else in the suite moved.
//
// Three more ties broke on node id - the farthest-first second seed and the capacity overflow in
// `kmeans`, and the Kruskal edge sort in `minimumSpanningTree` - and an id is a row number too, so a
// grid with many equal-length edges still moved: the 5x5 below quoted 8,044.8 fibre-metres one way and
// 7,523 with the list reversed, a 7% cut in the cable the estate buys (gh#479). All three now break on
// the coordinate (lat, then lon), and the grid test at the foot of this file is the regression case.
//
// It moved more than a tie: on 5a99e37 a coordinate tie-break makes the 256-house 16 x 16 fixture of
// parts-olt-32-ports find 34 sites where the id tie-break finds 28, so gpon-c-plus-32 refused its own
// reference estate. That fixture is now 15 x 16 (32 sites), which is the band the row is about, and the
// seeding instability it exposed is filed as gh#486 rather than hidden here.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

const HEAD_END = { lat: 51.5, lon: -0.1, name: 'HE' };
const D_LAT = 0.002;
const D_LON = 0.003;

/** Four quadrants, two rings: every near house is the same distance from the head end. */
const SYMMETRIC = [
  { label: 'SW near', lat: HEAD_END.lat - D_LAT, lon: HEAD_END.lon - D_LON },
  { label: 'SE near', lat: HEAD_END.lat - D_LAT, lon: HEAD_END.lon + D_LON },
  { label: 'NE near', lat: HEAD_END.lat + D_LAT, lon: HEAD_END.lon + D_LON },
  { label: 'NW near', lat: HEAD_END.lat + D_LAT, lon: HEAD_END.lon - D_LON },
  { label: 'SW far', lat: HEAD_END.lat - 2 * D_LAT, lon: HEAD_END.lon - 2 * D_LON },
  { label: 'SE far', lat: HEAD_END.lat - 2 * D_LAT, lon: HEAD_END.lon + 2 * D_LON },
  { label: 'NE far', lat: HEAD_END.lat + 2 * D_LAT, lon: HEAD_END.lon + 2 * D_LON },
  { label: 'NW far', lat: HEAD_END.lat + 2 * D_LAT, lon: HEAD_END.lon - 2 * D_LON }
];

function design(points) {
  return engine.design.synthesise(points, { headEnd: HEAD_END, technology: 'pon' }, registry);
}

/**
 * The plant read by coordinates rather than ids: `prepare` renumbers the rows, so the same estate in
 * another order legitimately carries other node ids, and an id is not part of the length anybody buys.
 */
function shape(plant) {
  const at = new Map(plant.nodes.map(function (n) { return [n.id, n.lat.toFixed(6) + ',' + n.lon.toFixed(6)]; }));
  return plant.spans.map(function (span) {
    return [span.purpose, at.get(span.from), at.get(span.to), span.cable, span.lengthM].join(' ');
  }).sort().join('\n');
}

test('the same demand in a different row order is the same plant', function () {
  const forward = design(SYMMETRIC);
  const backward = design(SYMMETRIC.slice().reverse());

  // 35,061.6 fibre-metres either way: eight 365.1 m spans at the 12-fibre floor (35,049.6 = 8 x 365.1 x
  // 12), plus four 1 m splitter tails and eight 1 m drops on 1-fibre cable. The reversed list used to
  // quote 52,588.8 from the same eight houses, with four different splitter sites.
  assert.strictEqual(forward.best.metrics.fibreMetres, 35061.6);
  assert.strictEqual(backward.best.metrics.fibreMetres, forward.best.metrics.fibreMetres,
    'reversing the demand list changed the cable the estate buys');
  assert.strictEqual(shape(backward.plant), shape(forward.plant),
    'reversing the demand list changed the plant');
});

test('a two-house cluster puts its site on the same house whichever row comes first', function () {
  const pair = [
    { label: 'near', lat: HEAD_END.lat + 0.001, lon: HEAD_END.lon },
    { label: 'far', lat: HEAD_END.lat + 0.004, lon: HEAD_END.lon }
  ];
  // The medoid cost is an exact tie (400.3 m apart either way), so the canonical order decides: the
  // southern house is the near one. 6,407.4 fibre-metres = 133.4 m of feeder x 12 + 400.3 m of
  // distribution x 12 (1,600.8 + 4,803.6), + 1 m tail + 2 m of drop. The reversed list used to put the
  // splitter on the far house and quote 11,211 (533.7 m of feeder x 12).
  const forward = design(pair);
  const backward = design(pair.slice().reverse());

  assert.strictEqual(forward.best.metrics.fibreMetres, 6407.4);
  assert.strictEqual(backward.best.metrics.fibreMetres, 6407.4,
    'reversing the demand list changed the cable the pair buys');

  const sites = backward.plant.nodes.filter(function (n) { return n.type === 'splitter'; });
  assert.strictEqual(sites.length, 1);
  assert.strictEqual(sites[0].lat, HEAD_END.lat + 0.001,
    'the splitter site is the near house, not the far one the last row named');
});

/** 25 houses on a 5 x 5 grid, 0.0005 deg apart, served from the south-west corner. */
function grid(n) {
  const out = [];
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      out.push({ label: 'H' + r + '-' + c, lat: HEAD_END.lat + r * 0.0005, lon: HEAD_END.lon + c * 0.0005 });
    }
  }
  return out;
}

test('a symmetric grid designs one plant whatever order its rows arrive in', function () {
  const estate = grid(5);
  // Not merely the reverse: a reverse keeps every other structural relation, so it can pass by luck.
  // This permutation interleaves the rows as well (7 is coprime with 25).
  const shuffled = estate.map(function (_, i) { return estate[(i * 7) % estate.length]; });

  const forward = design(estate);
  const backward = design(estate.slice().reverse());
  const mixed = design(shuffled);

  // 8,013.8 fibre-metres: four 1:8 splitter sites on a five-colour grid, 1,463.4 m of cable (the
  // 8,044.8 of gh#479's increment is pre-gh#486, when a cluster was capped at a perfect share). An id
  // tie-break drew a different MST and a different second seed when the rows were reversed and quoted
  // 7,523.0 - the estate would have bought 7% less cable for the same houses (gh#479).
  assert.strictEqual(forward.best.metrics.fibreMetres, 8013.8);
  assert.strictEqual(backward.best.metrics.fibreMetres, forward.best.metrics.fibreMetres,
    'reversing the demand list changed the cable the grid buys');
  assert.strictEqual(mixed.best.metrics.fibreMetres, forward.best.metrics.fibreMetres,
    'shuffling the demand list changed the cable the grid buys');
  assert.strictEqual(shape(backward.plant), shape(forward.plant),
    'reversing the demand list changed the grid plant');
  assert.strictEqual(shape(mixed.plant), shape(forward.plant),
    'shuffling the demand list changed the grid plant');
});

done();
