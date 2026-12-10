'use strict';
// The KML importer's `precision` option is refused by name - one rule with the demand importer, which
// has refused it since gh#827.
//
// Measured on main at 579ebb9, a document with two points 400 m apart (`51.5000,-0.1000` and
// `51.5036,-0.1000`): `classify(parsed, { precision: NaN })` answered ONE point with `duplicates: 1`,
// because `toFixed(NaN)` is `toFixed(0)` - two houses, one ONT and one drop. `'6'` and `1.5` were
// coerced to 6 and 1 decimal places, and `-1` / `101` threw
// `RangeError: toFixed() digits argument must be between 0 and 100` - a sentence about a language
// function the caller never wrote. The guard is `assertCoordinatePrecision` in
// `engine/design-fields.ts`, read by `demand.dedupe` and by `kml.classify`.
const { test, assert, throws, done } = require('./harness');
const kml = require('../engine/kml');

function doc(body) {
  return '<?xml version="1.0"?><kml><Document>' + body + '</Document></kml>';
}
function point(name, lat, lon) {
  return '<Placemark><name>' + name + '</name><Point><coordinates>' + lon + ',' + lat +
    ',0</coordinates></Point></Placemark>';
}
// 0.0036 deg of latitude is 400.3 m: two keys at 6 places, one at 0.
const TWO_HOUSES = doc(point('A', 51.5000, -0.1000) + point('B', 51.5036, -0.1000));

test('a precision toFixed cannot write is refused by name, never as a RangeError', function () {
  [-1, 101, 1.5, '6', NaN, true].forEach(function (value) {
    const err = throws(function () { kml.classify(kml.parseKml(TWO_HOUSES), { precision: value }); },
      'precision must be a whole number of decimal places between 0 and 100',
      'classify(precision ' + String(value) + ')');
    assert.strictEqual(err.name, 'TypeError',
      'a client-caused refusal is a TypeError so an HTTP door answers 400: ' + err.name);
    assert.ok(String(err.message).indexOf('toFixed() digits argument') === -1,
      'the refusal names the option, not the language function: ' + err.message);
  });
});

test('a NaN precision no longer folds two houses into one point', function () {
  // The measurement this guard exists for: toFixed(NaN) is toFixed(0), so the 400 m pair keyed alike
  // and `classify` reported `duplicates: 1` - a duplicate the drawing does not contain.
  throws(function () { kml.classify(kml.parseKml(TWO_HOUSES), { precision: NaN }); },
    'whole number of decimal places', 'classify(precision NaN)');
  const six = kml.classify(kml.parseKml(TWO_HOUSES));
  assert.strictEqual(six.points.length, 2, 'the default 6 places keeps the 400 m pair apart');
  assert.strictEqual(six.duplicates, 0, 'and reports no duplicate it did not read');
});

test('the precision the key is written at is unchanged for every legal value', function () {
  // Absent is 6 places (~0.11 m); 0 places is a legal key (~111 km) and still folds the pair; 100 is
  // toFixed's own ceiling and separates it. The guard costs no legal setting.
  assert.strictEqual(kml.classify(kml.parseKml(TWO_HOUSES)).points.length, 2, 'absent -> 6');
  assert.strictEqual(kml.classify(kml.parseKml(TWO_HOUSES), { precision: 6 }).points.length, 2, 'explicit 6');
  assert.strictEqual(kml.classify(kml.parseKml(TWO_HOUSES), { precision: 0 }).points.length, 1, '0 folds');
  assert.strictEqual(kml.classify(kml.parseKml(TWO_HOUSES), { precision: 100 }).points.length, 2, '100 is the ceiling');
});

test('routes are read under the same guard, not only points', function () {
  // A route key is written with the same toFixed, so a precision the point key cannot take is refused
  // before either is read - otherwise a two-line drawing would import and its points would not.
  const line = '<?xml version="1.0"?><kml><Document><Placemark><LineString><coordinates>' +
    '-0.1,51.5,0 -0.1,51.51,0</coordinates></LineString></Placemark></Document></kml>';
  throws(function () { kml.classify(kml.parseKml(line), { precision: 101 }); },
    'whole number of decimal places', 'classify(a line, precision 101)');
  assert.strictEqual(kml.classify(kml.parseKml(line), { precision: 7 }).routes.length, 1,
    'a legal precision still reads the route');
});

done();
