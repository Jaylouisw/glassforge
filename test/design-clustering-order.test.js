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
// The farthest-first second seed and the capacity overflow in `kmeans`, and the Kruskal edge sort in
// `minimumSpanningTree`, still break a tie on node id - a row number - so a large symmetric grid still
// moves (a 5x5 quotes 8,692.9 one way and 8,128.5 the other). That is gh#479, not this test, and it is
// not a re-pin: on 5a99e37 a coordinate tie-break makes the 256-house 16 x 16 fixture of
// parts-olt-32-ports find 34 sites where this engine finds 28, so gpon-c-plus-32 refuses its own
// reference estate - and the other direction of that same tie-break finds 23. It is a clustering-quality
// decision before it is a determinism fix; `gh issue view 479` carries the measurements.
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

done();
