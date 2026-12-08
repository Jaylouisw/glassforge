'use strict';
// KML written with a space after the comma - `lon, lat, alt`, which some CAD and GIS exports emit
// even though the KML grammar has no whitespace inside a tuple. The reader splits `<coordinates>` on
// whitespace first, so `-0.1, 51.5, 0` became three tokens (`-0.1,`, `51.5,`, `0`) and the two it
// could not read as a lon,lat pair were counted as a gap: the whole LineString was refused with
// `coordinate 3 of 6 ("-0.2,") is not a lon,lat pair`, naming a tuple that a planner looking at the
// file sees as a perfectly ordinary `-0.2, 51.6, 0`. Nothing joins a gap here, because there is no
// gap: a comma cannot start a tuple, so a comma at the end of a token has to continue it.
//
// The tolerance is bounded: a token that is a bare `,` is not a tuple and is never merged with its
// neighbour, so a file that really lost a coordinate between two readable ones still refuses by name
// (`test/kml-coordinate-gap.test.js` owns that sentence, and the last case here pins its boundary).
const { test, assert, close, done } = require('./harness');
const kml = require('../engine/kml');
const geo = require('../engine/geo');

function doc(body) {
  return '<?xml version="1.0"?><kml><Document>' + body + '</Document></kml>';
}

function line(coords) {
  return doc('<Placemark><name>main</name><LineString><coordinates>' + coords +
    '</coordinates></LineString></Placemark>');
}

const A = { lat: 51.5000, lon: -0.1000 };
const B = { lat: 51.6000, lon: -0.1010 };

test('a LineString written lon, lat, alt with spaces reads like the compact form', function () {
  const spaced = kml.parseKml(line('-0.1000, 51.5000, 0 -0.1010, 51.6000, 0'));
  const compact = kml.parseKml(line('-0.1000,51.5000,0 -0.1010,51.6000,0'));
  assert.strictEqual(spaced.placemarks.length, 1, 'the spaced line is a route, not a refused geometry');
  assert.strictEqual(spaced.unsupported, 0);
  assert.strictEqual(spaced.placemarks[0].geometry.coords.length, 2, 'both tuples are placed');
  close(spaced.placemarks[0].geometry.coords[0].lat, A.lat, 1e-9, 'first latitude');
  close(spaced.placemarks[0].geometry.coords[0].lon, A.lon, 1e-9, 'first longitude');
  // The same ground, so the same length: one drawn length, not two readings of it.
  close(spaced.placemarks[0].lengthM, compact.placemarks[0].lengthM, 1e-6, 'one length for one line');
  close(spaced.placemarks[0].lengthM, geo.distanceM(A, B), 0.5, 'measured between the points the file wrote');
  assert.strictEqual(spaced.droppedCoordinates, 0, 'nothing was dropped from a line that lost nothing');
});

test('a two-field tuple with a space after its comma reads as a lon,lat pair', function () {
  const parsed = kml.parseKml(line('-0.1000, 51.5000 -0.1010, 51.6000'));
  assert.strictEqual(parsed.placemarks.length, 1);
  close(parsed.placemarks[0].lengthM, geo.distanceM(A, B), 0.5, 'the spaced pair is measured');
});

test('a Point with spaced fields lands where the file put it', function () {
  const parsed = kml.parseKml(doc('<Placemark><name>NAP 12</name><Point>' +
    '<coordinates>-0.1010, 51.5000, 0</coordinates></Point></Placemark>'));
  assert.strictEqual(parsed.placemarks.length, 1, 'the point is read, not skipped');
  assert.strictEqual(parsed.unsupported, 0);
  const point = parsed.placemarks[0].geometry;
  assert.strictEqual(point.type, 'Point');
  close(point.coords[0].lat, 51.5, 1e-9, 'latitude');
  close(point.coords[0].lon, -0.101, 1e-9, 'longitude');
});

test('a tuple that really is missing between two readable ones is still refused, not joined', function () {
  // The spaces here are the ones the tolerance reads; the two empty tuples are not, and the line is
  // still refused by the tuple it lost rather than trimmed to its ends.
  const parsed = kml.parseKml(line('-0.1000, 51.5000, 0 , , -0.1010, 51.6000, 0'));
  assert.strictEqual(parsed.placemarks.length, 0, 'no route is drawn across the lost coordinate');
  assert.strictEqual(parsed.unsupported, 1);
  assert.ok(parsed.unsupportedPlacemarks[0].reason.indexOf('2 of 4') !== -1,
    'the refusal still names the lost tuple: got ' + parsed.unsupportedPlacemarks[0].reason);
});

done();
