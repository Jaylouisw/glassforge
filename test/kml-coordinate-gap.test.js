'use strict';
// A KML route that loses a coordinate in its middle used to be imported as the points either side,
// joined by a straight line: the tuple was *counted* (`routes[].dropped`, `droppedCoordinates`) but
// the geometry was kept, so a street that turns at the missing vertex came in as a straight line
// that is not there and the junction stopped being a node. `engine/street.js` refuses the same input
// on the JSON side ("dropping it would join the street across the gap"); this is the KML side of that
// rule. A tuple lost at either *end* only shortens the route - nothing is joined - and is still
// trimmed and counted, which is the behaviour the importer has had since gh#134.
const { test, assert, close, done } = require('./harness');
const kml = require('../engine/kml');
const street = require('../engine/street');

function doc(body) {
  return '<?xml version="1.0"?><kml><Document>' + body + '</Document></kml>';
}

// Two readable points 0.1 deg of latitude apart, with the bend between them unreadable: keeping the
// survivors would quote 11,113 m of street as one straight run.
const GAPPED = doc('<Placemark><name>Feeder B</name><LineString>' +
  '<coordinates>-0.1000,51.5000,0 , , -0.1000,51.6000,0</coordinates></LineString></Placemark>');

test('a line with an unreadable tuple between two readable ones is refused, not joined', function () {
  const parsed = kml.parseKml(GAPPED);
  assert.strictEqual(parsed.placemarks.length, 0, 'the line did not become a route');
  assert.strictEqual(parsed.unsupported, 1, 'one geometry was refused');
  assert.strictEqual(parsed.unsupportedPlacemarks.length, 1);
  const entry = parsed.unsupportedPlacemarks[0];
  assert.strictEqual(entry.name, 'Feeder B', 'the refusal names the placemark');
  // The element holds four tuples and the two blank ones are numbers 2 and 3; the refusal names the
  // first of them, because that is the one whose bend was lost.
  assert.ok(entry.reason.indexOf('2 of 4') !== -1,
    'the refusal names the tuple: got ' + entry.reason);
  assert.ok(/join/i.test(entry.reason), 'the refusal says why it is refused: got ' + entry.reason);
  assert.strictEqual(parsed.droppedCoordinates, 2, 'both lost tuples are still counted');
});

test('the refusal reaches classify as a named skip, and no length is quoted for it', function () {
  const classified = kml.classify(kml.parseKml(GAPPED));
  assert.strictEqual(classified.routes.length, 0, 'no route is drawn across the gap');
  assert.strictEqual(classified.routeM, 0, 'no metres are quoted for a route that is not there');
  assert.strictEqual(classified.skipped.length, 1);
  assert.strictEqual(classified.skipped[0].name, 'Feeder B');
  assert.strictEqual(classified.skipped[0].type, 'unsupported');
});

test('the street graph never contains the line the file did not draw', function () {
  // One good street beside the gapped one: the import keeps what it can read and refuses the rest,
  // so the graph carries the good line and nothing joining 51.5000 to 51.6000.
  const text = doc('<Placemark><name>Main</name><LineString>' +
    '<coordinates>-0.1010,51.5000 -0.1000,51.5000</coordinates></LineString></Placemark>' +
    '<Placemark><name>Feeder B</name><LineString>' +
    '<coordinates>-0.1000,51.5000,0 , , -0.1000,51.6000,0</coordinates></LineString></Placemark>');
  const graph = street.buildGraph(text, {});
  assert.strictEqual(graph.stats().edges, 1, 'only the readable street is an edge');
  const joins = Array.from(graph.edges.values()).filter(function (edge) {
    const lats = edge.geometry.map(function (p) { return p.lat; });
    return Math.max.apply(null, lats) > 51.55;
  });
  assert.strictEqual(joins.length, 0, 'no edge runs up to 51.6 - the gap was not closed');
});

test('a tuple lost at the END still trims the route, and is counted', function () {
  // A truncated export loses its last tuple. Nothing is joined by dropping an end, so this is the
  // documented trim: the route quotes the length of the points it still has.
  const text = doc('<Placemark><name>Feeder C</name><LineString>' +
    '<coordinates>-0.1000,51.5000,0 -0.1010,51.5000,0 -0.1010,</coordinates></LineString></Placemark>');
  const parsed = kml.parseKml(text);
  assert.strictEqual(parsed.placemarks.length, 1, 'the readable two points are still a route');
  assert.strictEqual(parsed.unsupported, 0, 'a trimmed route is not a refused one');
  // -0.0010 deg of longitude at 51.5 N is 0.0010 x 111320 x cos(51.5) = 69.2 m.
  close(parsed.placemarks[0].lengthM, 69.2, 0.5, 'the route is measured on what it has');
  assert.strictEqual(parsed.placemarks[0].geometry.dropped, 1);
  assert.strictEqual(parsed.droppedCoordinates, 1);
});

test('a placemark with one readable line and one gapped line keeps the readable one', function () {
  const text = doc('<Placemark><name>Multi</name><MultiGeometry>' +
    '<LineString><coordinates>-0.1010,51.5000 -0.1000,51.5000</coordinates></LineString>' +
    '<LineString><coordinates>-0.1000,51.5000 , -0.1000,51.6000</coordinates></LineString>' +
    '</MultiGeometry></Placemark>');
  const parsed = kml.parseKml(text);
  assert.strictEqual(parsed.placemarks.length, 1, 'the readable line is imported');
  assert.strictEqual(parsed.unsupported, 1, 'the gapped line is refused by count');
  assert.strictEqual(parsed.unsupportedPlacemarks[0].name, 'Multi', 'and by name');
});

test('a Point with no readable tuple keeps the sentence it always had', function () {
  // The narrow rule above must not take over the plain case: a Point that lost its only coordinate
  // is still "a Point with no readable coordinate", which is what a caller sees today.
  const text = doc('<Placemark><name>NAP 10</name><Point>' +
    '<coordinates>,51.5000,0</coordinates></Point></Placemark>');
  const parsed = kml.parseKml(text);
  assert.strictEqual(parsed.placemarks.length, 0);
  assert.strictEqual(parsed.unsupportedPlacemarks[0].reason, 'a Point with no readable coordinate');
});

test('a Point whose first tuple is unreadable is refused, not moved to a later one', function () {
  // A `<Point>` is one coordinate. Reading the second tuple put the closure somewhere the file never
  // placed it - the same silence as a joined line, one node smaller.
  const text = doc('<Placemark><name>NAP 9</name><Point>' +
    '<coordinates>,51.5000,0 -0.1000,51.6000,0</coordinates></Point></Placemark>');
  const parsed = kml.parseKml(text);
  assert.strictEqual(parsed.placemarks.length, 0, 'no point is invented');
  assert.strictEqual(parsed.unsupported, 1);
  assert.strictEqual(parsed.unsupportedPlacemarks[0].name, 'NAP 9');
});

done();
