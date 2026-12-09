'use strict';
// A KML geometry whose coordinates are PRESENT but rejected is refused by value and axis, not by
// count.
//
// `coordinateList` marks a tuple bad when it does not parse as a decimal pair *or* when the pair it
// parses is out of range (`isCoordinate`). Both were only counted, so a `<LineString>` that kept too
// few points said `a LineString with fewer than two readable coordinates` - a sentence that sends a
// planner looking for a coordinate that is missing, when the coordinate is on the line with a
// longitude of 181 or a latitude typed as 91. The importer already names the tuple when a good line
// loses a bend in its middle; the same rule (SPEC 8: a refusal names the failing value) applies when
// nothing survives. Measured on origin/main at 9656d92, `181,51.5,0 182,51.6,0` answered the count
// sentence with `droppedCoordinates: 2`.
//
// The narrow rule must not swallow the plain cases: a line with one readable coordinate and nothing
// rejected still says "fewer than two readable coordinates", and a `Point` keeps the sentence
// `unsupportedReason` gives it (a Point that lost its only tuple is the plain missing case).
const { test, assert, done } = require('./harness');
const kml = require('../engine/kml');

function doc(body) {
  return '<?xml version="1.0"?><kml><Document>' + body + '</Document></kml>';
}

function line(coords) {
  return doc('<Placemark><name>Feeder B</name><LineString><coordinates>' + coords +
    '</coordinates></LineString></Placemark>');
}

test('a line of out-of-range longitudes names the tuple and the axis, not the count', function () {
  // Both tuples parse as numbers and are lon,lat pairs; 181 and 182 are simply outside -180..180.
  const parsed = kml.parseKml(line('181,51.5,0 182,51.6,0'));
  assert.strictEqual(parsed.placemarks.length, 0, 'the line did not become a route');
  assert.strictEqual(parsed.unsupported, 1);
  const reason = parsed.unsupportedPlacemarks[0].reason;
  assert.ok(reason.indexOf('"181,51.5,0"') !== -1, 'names the first rejected tuple: ' + reason);
  assert.ok(reason.indexOf('longitude 181') !== -1, 'names the axis and its value: ' + reason);
  assert.ok(reason.indexOf('-180..180') !== -1, 'names the range it missed: ' + reason);
  assert.strictEqual(reason.indexOf('fewer than two readable coordinates'), -1,
    'the count sentence was the defect: ' + reason);
  assert.strictEqual(parsed.droppedCoordinates, 2, 'both rejected tuples are still counted');
});

test('a latitude out of range is named as the latitude', function () {
  // A file written lat,lon with 181 in the second field puts 181 where the latitude goes.
  const parsed = kml.parseKml(line('51.5,181 51.6,182'));
  const reason = parsed.unsupportedPlacemarks[0].reason;
  assert.ok(reason.indexOf('latitude 181') !== -1, 'names the latitude and its value: ' + reason);
  assert.ok(reason.indexOf('-90..90') !== -1, 'names the latitude range: ' + reason);
});

test('a tuple that is not a decimal figure says so, naming the field', function () {
  // `Number('0x20')` is 32 and `Number('0o10')` is 8; the demand and KML readers both refuse the
  // radix spellings a planner never writes a coordinate in (gh#848). The refusal says which field.
  const parsed = kml.parseKml(line('0x20,51.5 0x21,51.6'));
  const reason = parsed.unsupportedPlacemarks[0].reason;
  assert.ok(reason.indexOf('"0x20"') !== -1, 'names the tuple: ' + reason);
  assert.ok(reason.indexOf('not a decimal figure') !== -1, 'says the field is not a figure: ' + reason);
});

test('one good point beside a rejected one at the end names the point that was lost', function () {
  // Two tuples, the second out of range: nothing is joined (the loss is at the end), but one point
  // is still not a line, so it is refused with the tuple that made it short.
  const parsed = kml.parseKml(line('-0.1,51.5 181,51.6'));
  const reason = parsed.unsupportedPlacemarks[0].reason;
  assert.ok(reason.indexOf('coordinate 2 of 2') !== -1, 'names the position: ' + reason);
  assert.ok(reason.indexOf('longitude 181') !== -1, reason);
  assert.strictEqual(parsed.droppedCoordinates, 1);
});

test('a short line with nothing rejected keeps its own sentence', function () {
  // One readable coordinate and no rejected tuple is the plain missing case, not a value refusal.
  const parsed = kml.parseKml(line('-0.1,51.5'));
  assert.strictEqual(parsed.placemarks.length, 0);
  assert.strictEqual(parsed.unsupportedPlacemarks[0].reason,
    'a LineString with fewer than two readable coordinates');
});

test('a Point keeps the sentence unsupportedReason gives it', function () {
  // The narrow rule is for a line or polygon that needs a minimum number of points. The Point
  // sentence is pinned (test/kml-coordinate-gap.test.js), so it must not be rewritten here.
  const outOfRange = kml.parseKml(doc('<Placemark><name>NAP 10</name><Point>' +
    '<coordinates>181,51.5,0</coordinates></Point></Placemark>'));
  assert.strictEqual(outOfRange.unsupportedPlacemarks[0].reason, 'a Point with no readable coordinate');
  const blank = kml.parseKml(doc('<Placemark><name>NAP 11</name><Point>' +
    '<coordinates>,51.5000,0</coordinates></Point></Placemark>'));
  assert.strictEqual(blank.unsupportedPlacemarks[0].reason, 'a Point with no readable coordinate');
});

test('classify carries the value-named refusal into the skipped list', function () {
  // The reason is user-facing through the import endpoint's `skipped[].reason`; pin the path.
  const classified = kml.classify(kml.parseKml(line('181,51.5,0 182,51.6,0')), {});
  assert.strictEqual(classified.routes.length, 0);
  assert.strictEqual(classified.skipped.length, 1);
  assert.strictEqual(classified.skipped[0].name, 'Feeder B');
  assert.ok(classified.skipped[0].reason.indexOf('longitude 181') !== -1,
    'the skip names the axis: ' + classified.skipped[0].reason);
});

test('a polygon with fewer than three readable points names the tuple it rejected', function () {
  const parsed = kml.parseKml(doc('<Placemark><name>Yard</name><Polygon><outerBoundaryIs>' +
    '<LinearRing><coordinates>-0.1,51.5,0 181,51.6,0</coordinates></LinearRing>' +
    '</outerBoundaryIs></Polygon></Placemark>'));
  assert.strictEqual(parsed.placemarks.length, 0, 'the polygon was refused');
  assert.strictEqual(parsed.unsupportedPlacemarks.length, 1);
  const reason = parsed.unsupportedPlacemarks[0].reason;
  assert.ok(reason.indexOf('longitude 181') !== -1, 'names the axis: ' + reason);
  assert.ok(reason.indexOf('a polygon needs three') !== -1, 'names the minimum: ' + reason);
});

done();
