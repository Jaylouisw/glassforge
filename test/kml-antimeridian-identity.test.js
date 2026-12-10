'use strict';
// One drawing at longitude 180 and at -180 is ONE drawing.
//
// `kml.keyOf` keyed every vertex on its raw longitude, `lat.toFixed(p) + ',' + lon.toFixed(p)`, so
// the two spellings of one meridian were two keys: the identical street re-exported with `180` on
// one row and `-180` on the next was two routes, and `classify.routeM` added its length twice. The
// rest of the engine already treats the seam as a join - `geo.wrapLon` says "180 and -180 are the
// same meridian, and one value keeps them one node", `geo.bbox` finds the seam before it answers,
// `street.Graph.nodeAt` searches either side of the line, `street.lonSpans` unwraps a polyline, and
// `demand.dedupe` keys a point the short way round (gh#1057/gh#1058). The KML importer was the
// remaining reader subtracting raw figures, and a duplicate that survives to `street.buildGraph` is
// a street counted twice in the plan.
//
// The wrap must not over-merge: two points 0.02 deg apart across the seam are 2.1 km apart and stay
// two, and a route that crosses the line is still one route, not a reason to fold its vertices.
const { test, assert, done } = require('./harness');
const kml = require('../engine/kml');

function doc(body) {
  return '<?xml version="1.0"?><kml><Document>' + body + '</Document></kml>';
}

function route(name, coords) {
  return '<Placemark><name>' + name + '</name><LineString><coordinates>' + coords +
    '</coordinates></LineString></Placemark>';
}

function point(name, lon, lat) {
  return '<Placemark><name>' + name + '</name><Point><coordinates>' + lon + ',' + lat +
    ',0</coordinates></Point></Placemark>';
}

test('the same street drawn at lon 180 and lon -180 is one route, not two', function () {
  // One segment, 179.99 deg to the seam. It is the SEAM ENDPOINT that is spelled two ways: 180 on
  // one export, -180 on the next. (179.99->180 and -180->-179.99 would be two different 0.01 deg
  // segments on opposite sides of the line, which is why the first draft of this test failed for a
  // reason that was not the bug.)
  // 0.01 deg of longitude at lat -16.5 on the 6,371,008.8 m sphere: 6,371,008.8 x cos(16.5 deg) x
  // 0.01 x pi/180 = 1,066.2 m.
  const parsed = kml.parseKml(doc(
    route('Feeder B', '179.99,-16.5,0 180,-16.5,0') +
    route('Feeder B', '179.99,-16.5,0 -180,-16.5,0')
  ));
  assert.strictEqual(parsed.placemarks.length, 2, 'the parser read both placemarks');
  const c = kml.classify(parsed);
  assert.strictEqual(c.routes.length, 1, 'one drawing, one route');
  assert.strictEqual(c.duplicates, 1, 'the second spelling is reported as a duplicate');
  // Both spellings are the same 1,066.2 m line; counting it twice answered 2,132.4 m.
  assert.strictEqual(c.routeM, 1066.2, 'the street is measured once: ' + c.routeM);
});

test('the seam spelling survives the direction fold', function () {
  // routeKey folds direction by comparing the vertex list both ways. A per-vertex wrap keeps that
  // property: the reversed copy written at -180 is still the same key as the one written at 180.
  const parsed = kml.parseKml(doc(
    route('Feeder B', '179.99,-16.5,0 180,-16.5,0') +
    route('Feeder B', '-180,-16.5,0 179.99,-16.5,0')
  ));
  const c = kml.classify(parsed);
  assert.strictEqual(c.routes.length, 1, 'reversed and re-spelled is still one line');
  assert.strictEqual(c.duplicates, 1);
});

test('a point at lon 180 and lon -180 is one closure, not two', function () {
  const parsed = kml.parseKml(doc(point('NAP 3', 180, -16.5) + point('NAP 3', -180, -16.5)));
  const c = kml.classify(parsed);
  assert.strictEqual(c.points.length, 1, 'one place, one point');
  assert.strictEqual(c.duplicates, 1);
});

test('two points 0.02 deg either side of the line stay two', function () {
  // 179.99 to -179.99 is 0.02 deg = 2,134.8 m: a real gap, not a spelling of one place.
  const parsed = kml.parseKml(doc(point('East', 179.99, -16.5) + point('West', -179.99, -16.5)));
  const c = kml.classify(parsed);
  assert.strictEqual(c.points.length, 2, 'a real 2.1 km gap is not folded');
  assert.strictEqual(c.duplicates, 0);
});

test('a route that crosses the seam is not folded into a different crossing', function () {
  // Two crossings 0.02 deg apart at their ends are different lines; only the spelling of the
  // meridian itself is one place. If the wrap keyed by reference longitude instead of per vertex,
  // these two would still differ - this pins that the fix does not start folding neighbours.
  const parsed = kml.parseKml(doc(
    route('Crossing 1', '179.99,-16.5,0 -179.99,-16.5,0') +
    route('Crossing 2', '179.98,-16.5,0 -179.98,-16.5,0')
  ));
  const c = kml.classify(parsed);
  assert.strictEqual(c.routes.length, 2, 'two different crossings, two routes');
  assert.strictEqual(c.duplicates, 0);
});

done();
