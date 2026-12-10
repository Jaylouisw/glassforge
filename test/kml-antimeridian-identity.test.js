'use strict';
// The antimeridian is a join: two spellings of one meridian are one drawing.
//
// `kml.classify` keys a placemark on its coordinate, `lat.toFixed(6) + ',' + lon.toFixed(6)`. Raw
// longitude made `180` and `-180` two keys, so the same street exported once either side of the line
// arrived as two routes (two spans, twice the cable) and the same closure as two points. Everything
// else in the engine already folds the seam - `geo.wrapLon`, `geo.lonDelta`, `street.Graph.nodeAt`,
// `street.lonSpans` - so the key was the last reader subtracting longitudes naively (gh#1059).
const { test, assert, close, done } = require('./harness');
const kml = require('../engine/kml');
const street = require('../engine/street');

function doc(placemarks) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' + placemarks + '</Document></kml>';
}
function line(name, coords) {
  return '<Placemark><name>' + name + '</name><LineString><coordinates>' +
    coords.map(function (c) { return c.lon + ',' + c.lat + ',0'; }).join(' ') +
    '</coordinates></LineString></Placemark>';
}
function point(name, c) {
  return '<Placemark><name>' + name + '</name><Point><coordinates>' +
    c.lon + ',' + c.lat + ',0</coordinates></Point></Placemark>';
}
function classify(placemarks, opts) {
  return kml.classify(kml.parseKml(doc(placemarks)), opts);
}

// One 0.01 deg street at lat -16.5 runs 0.01 x 111319.49 x cos(16.5) = 1066.2 m.
// The same line, twice: once from the meridian spelled -180, once spelled 180.
const LINE = [{ lat: -16.5, lon: -180 }, { lat: -16.5, lon: -179.99 }];
const LINE_OTHER_SPELLING = [{ lat: -16.5, lon: 180 }, { lat: -16.5, lon: -179.99 }];

test('a point written at 180 and at -180 is one point', function () {
  const res = classify(point('East', { lat: -16.5, lon: 180 }) + point('West', { lat: -16.5, lon: -180 }));
  assert.strictEqual(res.points.length, 1);
  assert.strictEqual(res.duplicates, 1);
  // The kept row is the first read and keeps its own spelling: a fold is identity, not a rewrite.
  assert.strictEqual(res.points[0].name, 'East');
  assert.strictEqual(res.points[0].lon, 180);
});

test('the same street spelled either side of the line is one route, not two', function () {
  const res = classify(line('East', LINE) + line('West', LINE_OTHER_SPELLING));
  assert.strictEqual(res.routes.length, 1);
  assert.strictEqual(res.duplicates, 1);
  // 0.01 deg x 111319.49 x cos(16.5) = 1066.2 m, charged once. Before the fold: 2 routes, 2132.4 m.
  assert.strictEqual(Math.round(res.routes[0].lengthM), 1066);
});

test('the fold in classify does not weaken the graph, which folds a drawing on its own', function () {
  // `street.buildGraph` already merges a coincident drawing geometrically - a routed design costs the
  // same either way - so this is a guard, not the bug: the plan the caller builds from these routes
  // must still be one 1066.2 m street, not two.
  const res = classify(line('East', LINE) + line('West', LINE_OTHER_SPELLING));
  const graph = street.buildGraph(res.routes);
  assert.strictEqual(graph.edges.size, 1);
  assert.strictEqual(graph.nodes.size, 2);
  close(graph.stats().lengthM, 1066.2, 1, 'one street, measured once');
});

test('a figure a hair inside the line folds once it rounds out to it', function () {
  // 1e-7 deg of longitude at lat -16.5 is 111319.49 x cos(16.5) x 1e-7 = 1.1 cm, so the two rows are
  // 2.1 cm apart - inside the 0.11 m a 6-place key resolves - and one rounds out to 180.000000.
  const res = classify(
    point('West', { lat: -16.5, lon: 179.9999999 }) +
    point('East', { lat: -16.5, lon: -179.9999999 })
  );
  assert.strictEqual(res.points.length, 1);
  assert.strictEqual(res.duplicates, 1);
});

test('two houses 0.02 deg either side of the line stay two houses', function () {
  // 0.02 deg is 2.1 km at this latitude: a real gap, and the seam does not shorten it.
  const res = classify(
    point('West', { lat: -16.5, lon: 179.99 }) +
    point('East', { lat: -16.5, lon: -179.99 })
  );
  assert.strictEqual(res.points.length, 2);
  assert.strictEqual(res.duplicates, 0);
});

test('the same line drawn the other way round is still one line', function () {
  const res = classify(line('Out', LINE) + line('Back', LINE.slice().reverse()));
  assert.strictEqual(res.routes.length, 1);
  assert.strictEqual(res.duplicates, 1);
});

test('a line that crosses the seam is one street, either way round', function () {
  // 179.99 to -179.99 is 0.02 deg the short way - 2.1 km - not 359.98 deg round the planet.
  const crossing = [{ lat: -16.5, lon: 179.99 }, { lat: -16.5, lon: -179.99 }];
  const res = classify(
    line('Crossing', crossing) +
    line('Crossing again', crossing.slice().reverse())
  );
  assert.strictEqual(res.routes.length, 1);
  assert.strictEqual(res.duplicates, 1);
  assert.strictEqual(Math.round(res.routes[0].lengthM), 2132);
});

test('two streets of the same shape on opposite sides of the planet stay two', function () {
  // Measuring a vertex from the line's own reference makes every key a shape. The frame - the
  // reference longitude itself - has to be in the key too, or a street from 0 to 1 deg and one from
  // 180 to -179 (the same deltas, half a planet apart) fold into one and the second is dropped.
  const near = [{ lat: -16.5, lon: 0 }, { lat: -16.5, lon: 1 }];
  const far = [{ lat: -16.5, lon: 180 }, { lat: -16.5, lon: -179 }];
  const res = classify(line('Near', near) + line('Far', far));
  assert.strictEqual(res.routes.length, 2);
  assert.strictEqual(res.duplicates, 0);
});

test('a drawing away from the seam keys exactly as it did', function () {
  const res = classify(
    point('NAP 12', { lat: 51.501, lon: -0.101 }) +
    point('NAP 13', { lat: 51.501, lon: -0.1 }) +
    point('NAP 12 again', { lat: 51.501, lon: -0.101 })
  );
  // 0.001 deg apart is two closures; the repeated one is the duplicate. 2 points, 1 dropped.
  assert.strictEqual(res.points.length, 2);
  assert.strictEqual(res.duplicates, 1);
  assert.deepStrictEqual(res.points.map(function (p) { return p.lon; }), [-0.101, -0.1]);
});

test('the precision option still sets how coarse a duplicate may be', function () {
  // At 3 places a 0.0004 deg pair (-0.1 vs -0.0996) shares a key; at 6 places it does not.
  const coords = point('A', { lat: 51.5, lon: -0.1 }) + point('B', { lat: 51.5, lon: -0.0996 });
  assert.strictEqual(classify(coords, { precision: 3 }).points.length, 1);
  assert.strictEqual(classify(coords, { precision: 6 }).points.length, 2);
});

done();
