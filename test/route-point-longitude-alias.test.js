'use strict';
// A route point placed with `lng` is refused by the key the caller wrote, not as an axis that is
// missing.
//
// `coordinate-lng-refusal` swept the four coordinate readers that take an object from an API body - a
// demand row, a head-end, a link site and a project node - after `lng` (the key every map library but
// GeoJSON uses) was read as a point with no longitude and each reader blamed a coordinate the body
// carried. The three readers of a **route point** were missed, and each answered with the reader's own
// lookup instead of the value (gh#895):
//
//   length.cableToBuyForRoute([{ lat: 51.5, lng: -0.1 }, { lat: 51.6, lon: -0.1 }])
//   -> "route point 0 of 2 is not a { lat, lon } coordinate - got lat 51.5, lon undefined"
//
// A caller greps their body for `lon undefined` and finds a longitude they typed. `design-fields`
// already carries the sentence for this mistake (`longitudeAliasProblem`, `latitudeAliasProblem`) and
// `suggestField` cannot reach it - `lng` has three characters and its one-edit rule needs four - so
// each route-point reader consults the alias list before the shape sentence. The shape sentence still
// owns a point that really is short an axis.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const length = engine.length;
const network = engine.network;
const street = engine.street;

const WEST = { lat: 51.5, lon: -0.1 };
const EAST = { lat: 51.6, lon: -0.1 };

test('the drawn-route form names `lng` instead of reporting the longitude undefined', function () {
  const err = throws(function () {
    length.cableToBuyForRoute([{ lat: 51.5, lng: -0.1 }, EAST], {});
  }, '.lng is not a field', 'a point placed with the map-library key');
  assert.ok(err.message.indexOf('did you mean "lon"') !== -1, 'it names the key that places a point: ' + err.message);
  assert.strictEqual(err.message.indexOf('lon undefined'), -1,
    'the longitude is in the body, under another name: ' + err.message);
});

test('`latitude` on a route point is the same mistake and is named the same way', function () {
  const err = throws(function () {
    length.cableToBuyForRoute([WEST, { latitude: 51.6, lon: -0.1 }], {});
  }, '.latitude is not a field', 'a point placed with the CSV header word');
  assert.ok(err.message.indexOf('did you mean "lat"') !== -1, err.message);
});

test('a saved span route names the key, so the save gate and the drawn-route form agree', function () {
  const plant = {
    nodes: [
      { id: 'o1', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n1', type: 'ont', model: 'gpon-ont-1ge', lat: 51.6, lon: -0.1 }
    ],
    spans: [{
      id: 's1', from: 'o1', to: 'n1', cable: 'g652d-loose-12', lengthM: 1000,
      route: [{ lat: 51.5, lng: -0.1 }, { lat: 51.6, lon: -0.1 }]
    }]
  };
  const verdict = network.validate(plant, registry);
  const routeError = verdict.errors.filter(function (e) { return e.indexOf('route point 0') !== -1; })[0];
  assert.ok(routeError, 'the route point is refused: ' + verdict.errors.join(' | '));
  assert.ok(routeError.indexOf('.lng is not a field') !== -1, 'it names the key: ' + routeError);
  assert.ok(routeError.indexOf('did you mean "lon"') !== -1, routeError);
});

test('a network edge point names the key before it measures the street', function () {
  const err = throws(function () {
    street.buildGraph({ edges: [{ id: 'e1', coords: [{ lat: 51.5, lng: -0.1 }, { lat: 51.6, lon: -0.1 }] }] });
  }, '.lng is not a field', 'an edge point placed with the map-library key');
  assert.ok(err.message.indexOf('did you mean "lon"') !== -1, err.message);
});

test('a point that really is short an axis keeps the shape sentence', function () {
  // The alias rule is narrow on purpose: `{ lat: 51.5 }` names no longitude at all, so the shape
  // sentence is still the true one - and it must not be replaced with a suggestion of `lon` for a key
  // nobody typed.
  const err = throws(function () {
    length.cableToBuyForRoute([{ lat: 51.5 }, EAST], {});
  }, 'lon undefined', 'half a pair');
  assert.strictEqual(err.message.indexOf('did you mean'), -1, 'no key was mistyped: ' + err.message);
});

test('a readable route still measures, so the alias check refuses only what it cannot place', function () {
  // 0.1 deg of latitude = 11.13 km at the mean radius; priced at 0% overlength and no splices, a
  // 2000 m drum rounds to 6 drums = 12 000 m.
  const bought = length.cableToBuyForRoute([WEST, EAST], { overlengthPct: 0, splices: 0 });
  close(bought.routeM, 11132, 20, 'the drawn route still measures');
  assert.strictEqual(bought.purchaseM, 12000, 'drums: ' + bought.purchaseM);
});

done();
