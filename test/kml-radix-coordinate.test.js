'use strict';
// A KML coordinate is read with `Number(text)`, and `Number()` is not a decimal reader:
// `Number('0x33')` is 51, `Number('0o17')` is 15 and `Number('0b110011')` is 51. So a tuple that
// names no coordinate in any spelling a survey writes - `0x33,0o17` - imported as a point at
// **51,15**, inside every range check, and `classify` reported it as an ordinary demand point with
// nothing unsupported (gh#848). The demand importer refuses the same spellings for the same reason
// (`Number('0x33')` is a plausible Dutch latitude, gh#759), and `/api/design/splitter` refuses them
// for a ratio (gh#840). This is the KML side of that rule: the raw text has to be a decimal literal
// - sign, digits, optional fraction, optional exponent - before it is a figure. A blank field is
// already refused for the adjacent reason (`Number('')` is 0); a prefixed one now is too.
const { test, assert, done } = require('./harness');
const kml = require('../engine/kml');

function doc(body) {
  return '<?xml version="1.0"?><kml><Document>' + body + '</Document></kml>';
}

test('a radix spelling is not a coordinate', function () {
  // `Number('0x33')` is 51 and `Number('0o17')` is 15; neither is a tuple anybody surveyed.
  assert.deepStrictEqual(kml.parseCoordinates('0x33,0o17'), [], '0x33,0o17 is not a point');
  assert.deepStrictEqual(kml.parseCoordinates('0b110011,0'), [], '0b110011 is not a longitude');
  assert.deepStrictEqual(kml.parseCoordinates('51.5,0x10'), [], 'the second field is tested too');
});

test('a decimal literal still reads, exponent and sign included', function () {
  // The KML tuple is lon,lat: 5.15e1 is 51.5 and +0.10 is 0.1, so this is 51.5,0.1.
  assert.deepStrictEqual(kml.parseCoordinates('5.15e1,+0.10'), [{ lat: 0.1, lon: 51.5 }],
    'a spreadsheet writes 5.15e1 and +0.10');
  assert.deepStrictEqual(kml.parseCoordinates('-0.1,51.5'), [{ lat: 51.5, lon: -0.1 }],
    'the ordinary spelling is unchanged');
});

test('a Point whose only coordinate is a radix spelling is refused by name, not placed', function () {
  const parsed = kml.parseKml(doc('<Placemark><name>P</name><Point><coordinates>0x33,0o17</coordinates></Point></Placemark>'));
  assert.strictEqual(parsed.placemarks.length, 0, 'the point did not become a placemark');
  assert.strictEqual(parsed.unsupported, 1, 'one geometry was refused');
  assert.strictEqual(parsed.unsupportedPlacemarks[0].reason, 'a Point with no readable coordinate');
});

test('classify does not turn a radix-spelled point into a demand point', function () {
  // The bug's consequence: `classify` answered one ordinary point at 51,15 and `unsupported: 0`,
  // so an importer placed a house in the North Sea with no refusal anywhere in the chain.
  const result = kml.classify(kml.parseKml(doc(
    '<Placemark><name>P</name><Point><coordinates>0x33,0o17</coordinates></Point></Placemark>')));
  assert.deepStrictEqual(result.points, [], 'no point was placed');
  assert.strictEqual(result.unsupported, 1, 'the refusal reached the classifier');
});

if (typeof done === 'function') done();
