'use strict';
// A KML dedupe precision is refused by name, with the demand importer's own sentence (gh#1133).
//
// `classify` handed `precision` straight to `toFixed`, exactly as `demand.dedupe` did before
// gh#827, so one option was read two ways in one engine. Measured on main at 579ebb9, a document
// with two points 400 m apart answered `points: 1, duplicates: 1` at `precision: NaN`
// (`toFixed(NaN)` is `toFixed(0)`), read `'6'` and `1.5` as a radius nobody asked for, and refused
// `-1`/`101` as `RangeError: toFixed() digits argument must be between 0 and 100` - a sentence
// about a language function, not the option the caller sent.
//
// The rule is the demand importer's: a whole number of decimal places between 0 and 100 (toFixed's
// own range, because the key is the only thing `precision` decides), 6 when absent, and anything
// else refused as a TypeError so the HTTP door can answer 400.
const { test, assert, throws, done } = require('./harness');
const kml = require('../engine/kml');
const demand = require('../engine/demand');

function doc(placemarks) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' + placemarks + '</Document></kml>';
}
function point(name, lon, lat) {
  return '<Placemark><name>' + name + '</name><Point><coordinates>' + lon + ',' + lat + ',0</coordinates></Point></Placemark>';
}

// 51.5000 and 51.5036 are 0.0036 deg of latitude = 0.0036 x 111319.49 = 400.7 m apart, so they are
// two keys at 6 places (~11 cm) and one key at 0 places (both round to 51).
const TWO_POINTS = doc(point('A', -0.1, 51.5000) + point('B', -0.1, 51.5036));

test('a precision toFixed cannot write is refused by name, never as a RangeError', function () {
  // toFixed writes a whole number of decimal places from 0 to 100; a NaN, a fraction, a string, a
  // boolean, null and the two out-of-range integers are not one, and each used to reach it raw.
  [NaN, -1, 101, 1.5, '6', true, null].forEach(function (value) {
    const err = throws(function () { kml.classify(kml.parseKml(TWO_POINTS), { precision: value }); },
      'precision must be a whole number of decimal places between 0 and 100',
      'classify(precision ' + JSON.stringify(value) + ')');
    assert.strictEqual(err.name, 'TypeError',
      'a client-caused refusal is a TypeError so the HTTP door answers 400: ' + err.name);
    assert.strictEqual(err.message.indexOf('toFixed() digits argument'), -1,
      'the refusal must not be a sentence about toFixed: ' + err.message);
    // NaN and Infinity have no JSON spelling, so the quote is `NaN`, not the `null` JSON.stringify
    // would print - a refusal that answered "got null" for a NaN would name the wrong value.
    const quoted = typeof value === 'number' && !isFinite(value) ? String(value) : JSON.stringify(value);
    assert.ok(err.message.indexOf('got ' + quoted) !== -1,
      'the refusal must quote the value it refused: ' + err.message);
  });
});

test('no legal precision folds the two 400 m houses into one point', function () {
  // The guard costs no legal setting, and the default is still 6 places: 400 m apart is two keys.
  assert.strictEqual(kml.classify(kml.parseKml(TWO_POINTS)).points.length, 2, 'default precision 6');
  assert.strictEqual(kml.classify(kml.parseKml(TWO_POINTS), {}).points.length, 2, 'empty options');
  assert.strictEqual(kml.classify(kml.parseKml(TWO_POINTS), { precision: 6 }).points.length, 2, 'explicit 6');
  assert.strictEqual(kml.classify(kml.parseKml(TWO_POINTS), { precision: 100 }).points.length, 2, '100 is the ceiling');
  // 0 places is a legal key: both houses round to 51 and fold - the coarse read the caller asked for,
  // not the one `NaN` used to get by accident.
  const coarse = kml.classify(kml.parseKml(TWO_POINTS), { precision: 0 });
  assert.strictEqual(coarse.points.length, 1, '0 places folds the pair');
  assert.strictEqual(coarse.duplicates, 1, 'the fold is reported as a duplicate');
});

test('one definition serves both importers, so the sentence cannot drift apart', function () {
  // The point of moving the guard into `engine/decimal.ts`: `kml.classify` and `demand.dedupe` are
  // two readers of the same option, and before gh#1133 one refused it and the other coerced it. The
  // identical message is the assertion - two copies of the sentence would pass a keyword check.
  const viaKml = throws(function () { kml.classify(kml.parseKml(TWO_POINTS), { precision: 1.5 }); },
    'precision must be a whole number', 'classify(precision 1.5)');
  const viaDemand = throws(function () { demand.dedupe([{ lat: 51.5, lon: -0.1 }], 1.5); },
    'precision must be a whole number', 'dedupe(precision 1.5)');
  assert.strictEqual(viaKml.message, viaDemand.message, 'one sentence, two entry points');
});

done();
