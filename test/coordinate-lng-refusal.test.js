'use strict';
// A longitude is `lon`. `lng` is the key every map library and the CSV header alias list use, and a
// coordinate object that carries it used to be read as a point with no longitude at all: a demand row
// was rejected as "latitude or longitude is empty", a headEnd answered "opts.headEnd { lat, lon } is
// required", and a link site answered "sites.a.lat and .lon must be numbers" - three refusals blaming
// a coordinate that was right there in the body under a spelling one key away.
//
// The project edit already refuses `lng` by name (`engine/project.js`: `node.lng is not a field this
// model reads - did you mean "lon"?`). The rule was missing on the three readers that take a
// coordinate object from an API body, and `suggestField` cannot supply it: its one-edit rule needs
// four characters, and `lng` has three (gh#421). The alias stays a CSV *header* convenience (`LON_NAMES`) -
// only a JSON/object row, whose shape the docs fix as `{ lat, lon }`, is refused.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const demand = engine.demand;
const link = engine.link;

const optics = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };
const A = { lat: 51.5000, lon: -0.1020 };
const B = { lat: 51.5000, lon: -0.0960 };

function reasonOf(rows) {
  const parsed = demand.parseArray(rows);
  assert.strictEqual(parsed.points.length, 0, 'the row is refused');
  assert.strictEqual(parsed.rejected.length, 1, 'one row in, one refusal out');
  return parsed.rejected[0].reason;
}

test('a JSON demand row placed with `lng` is refused by name, not as an empty coordinate', function () {
  const reason = reasonOf([{ label: 'Casa 1', lat: 51.5, lng: -0.1 }]);
  assert.ok(reason.indexOf('.lng is not a field') !== -1, 'the refusal names the key the caller wrote: ' + reason);
  assert.ok(reason.indexOf('did you mean "lon"') !== -1, 'and the key that places a point: ' + reason);
  assert.strictEqual(reason.indexOf('latitude or longitude is empty'), -1,
    'the coordinate is not empty - it is under another name: ' + reason);
  // 51.5 N, -0.1 E is a house in Portugal, not a missing longitude.
});

test('`longitude` is the same mistake and is named the same way', function () {
  const reason = reasonOf([{ label: 'Casa 2', lat: 51.5, longitude: -0.1 }]);
  assert.ok(reason.indexOf('.longitude is not a field') !== -1, 'the refusal names the spelling: ' + reason);
  assert.ok(reason.indexOf('did you mean "lon"') !== -1, reason);
});

test('one alias row does not hide the reason behind the estate-wide sentence', function () {
  const err = throws(function () {
    demand.prepare([{ label: 'Casa 3', lat: 51.5, lng: -0.1 }]);
  }, 'no usable demand points', 'an all-rejected list still refuses');
  assert.ok(err.message.indexOf('did you mean "lon"') !== -1,
    'the 400 sentence carries the cause, not "latitude or longitude is empty": ' + err.message);
});

test('a row with `lon` is unchanged, and a second good row still designs', function () {
  const parsed = demand.parseArray([
    { label: 'Casa 4', lat: 51.5008, lon: -0.0990 },
    { label: 'Casa 5', lat: 51.5008, lng: -0.0982 }
  ]);
  assert.strictEqual(parsed.points.length, 1, 'the readable row is kept');
  close(parsed.points[0].lon, -0.0990, 1e-9, 'the row that spelled it lon is the one kept');
  assert.strictEqual(parsed.rejected.length, 1, 'the alias row is still named');
  assert.ok(parsed.rejected[0].reason.indexOf('.lng is not a field') !== -1, parsed.rejected[0].reason);
});

test('the CSV header alias still reads `lng` - that convenience is documented and stays', function () {
  const parsed = demand.prepare('label,lat,lng\nCasa 6,51.5,-0.1');
  assert.strictEqual(parsed.points.length, 1, 'a lng column is a longitude column');
  close(parsed.points[0].lon, -0.1, 1e-9, 'the value under the lng header is read, not dropped');
});

test('an auto-design headEnd placed at lat/lng names the key instead of demanding lat/lon', function () {
  const err = throws(function () {
    engine.design.synthesise([{ label: 'Casa 7', lat: 51.5008, lon: -0.0990 }],
      { headEnd: { lat: 51.5, lng: -0.1 } }, registry);
  }, 'did you mean "lon"', 'the headEnd alias is refused');
  assert.ok(err.message.indexOf('headEnd.lng') !== -1, 'the refusal names the object: ' + err.message);
  assert.strictEqual(err.message.indexOf('{ lat, lon } is required'), -1,
    'the caller sent a longitude; the sentence may not say one is required: ' + err.message);
});

test('a link site placed at lat/lng names the key instead of "must be numbers"', function () {
  const err = throws(function () {
    link.design({ sites: { a: { lat: 51.5, lng: -0.102 }, b: B }, optics: optics }, registry);
  }, 'did you mean "lon"', 'the site alias is refused');
  assert.ok(err.message.indexOf('sites.a.lng') !== -1, 'the refusal names the site: ' + err.message);
  assert.strictEqual(err.message.indexOf('must be numbers'), -1,
    'lat is a number and lng is one key away from lon: ' + err.message);
});

test('a JSON demand row placed with `latitude` is named, not called empty', function () {
  // The mirror of the `lng` row above. A row that carries `latitude` has a latitude; the JSON shape
  // the docs fix is `{ lat, lon }`, so the alias is refused by name rather than read as an empty
  // coordinate and reported as "latitude or longitude is empty" - a sentence that says the value the
  // row carries is missing, and sends the caller to send the row again.
  const reason = reasonOf([{ label: 'Casa 8', latitude: 51.5, lon: -0.1 }]);
  assert.ok(reason.indexOf('.latitude is not a field') !== -1, 'the refusal names the key the caller wrote: ' + reason);
  assert.ok(reason.indexOf('did you mean "lat"') !== -1, 'and the key that places a point: ' + reason);
  assert.strictEqual(reason.indexOf('latitude or longitude is empty'), -1,
    'the coordinate is not empty - it is under another name: ' + reason);
});

test('`latitud` is the CSV header alias, and a JSON row keeps the header word', function () {
  // `engine/demand` reads `latitud` as a CSV *header* alias (`LAT_NAMES`), so a row lifted from a
  // Spanish export keeps the header's word. As a JSON key it names no `lat`, which is the same
  // mistake as `latitude` and is refused by the same sentence.
  const reason = reasonOf([{ label: 'Casa 9', latitud: 51.5, lon: -0.1 }]);
  assert.ok(reason.indexOf('.latitud is not a field') !== -1, reason);
  assert.ok(reason.indexOf('did you mean "lat"') !== -1, reason);
  assert.strictEqual(reason.indexOf('latitude or longitude is empty'), -1, reason);
});

test('a link site placed at `latitude` names the key instead of "must be numbers"', function () {
  // The longitude twin of this case is above; the latitude half was missing from the same loop, so
  // `sites.a.latitude` was answered with 'sites.a.lat and .lon must be numbers' - a sentence naming
  // a coordinate the body carries, under a spelling one key from `lat`.
  const err = throws(function () {
    link.design({ sites: { a: { latitude: 51.5, lon: -0.102 }, b: B }, optics: optics }, registry);
  }, 'did you mean "lat"', 'the site alias is refused');
  assert.ok(err.message.indexOf('sites.a.latitude') !== -1, 'the refusal names the site: ' + err.message);
  assert.strictEqual(err.message.indexOf('must be numbers'), -1,
    'lat is one key away from the word the caller wrote: ' + err.message);
});

test('a site that spells both keys is refused too - one placement, one spelling', function () {
  const err = throws(function () {
    link.design({ sites: { a: { lat: 51.5, lon: -0.102, lng: -0.102 }, b: B }, optics: optics }, registry);
  }, 'did you mean "lon"', 'two spellings of one axis is a caller confusion, not metadata');
  assert.ok(err.message.indexOf('sites.a.lng') !== -1, err.message);
});

done();
