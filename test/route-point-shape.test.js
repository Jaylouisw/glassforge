'use strict';
// A route point that is not `{ lat, lon }` is refused by the shape that arrived, not by the reader's
// lookup of two properties. Measured on `main` at a3ba7b8:
//
//   length.cableToBuyForRoute([[-0.1, 51.5], [-0.1, 51.6]], {})
//   -> "route point 0 is not a { lat, lon } coordinate - got [-0.1,51.5]"
//
// The value is shown, which is right, but the sentence says a real GeoJSON/KML pair is "not a
// coordinate" and leaves the caller to work out that the *shape* is what is wrong - `engine/street.js`
// already answers the same mistake with "a 2-value array - a point is { lat, lon }, not [lon, lat]",
// and `engine/network.js` refuses a plant route point without guessing an order either. One engine
// must not describe a route point two ways depending on which reader looked at it.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const length = engine.length;

const WEST = { lat: 51.5, lon: -0.1 };
const EAST = { lat: 51.6, lon: -0.1 };

test('a [lon, lat] tuple is named as a tuple, not as a missing lat and lon', function () {
  // KML orders a coordinate `lon,lat`; GeoJSON does too. The pair is the right two numbers in the
  // shape a route does not read, and the refusal has to say so.
  const err = throws(function () {
    length.cableToBuyForRoute([[-0.1, 51.5], [-0.1, 51.6]], {});
  }, 'a 2-value array', 'a two-value array where a point belongs');
  assert.ok(err.message.indexOf('[lon, lat]') !== -1, 'the refusal names the shape: ' + err.message);
  assert.strictEqual(err.message.indexOf('lat undefined'), -1, 'it does not invent a missing lat: ' + err.message);
});

test('a bare pair is not reordered into a guess, even when one order would be valid', function () {
  // [51.5, -0.1] reads as a valid coordinate in either axis order, so any swapped point the refusal
  // suggested would be a 50/50 guess printed as a fact. It names the array and stops.
  const err = throws(function () {
    length.cableToBuyForRoute([[51.5, -0.1], [51.6, -0.1]], {});
  }, 'a 2-value array', 'an ambiguous two-value array');
  assert.strictEqual(err.message.indexOf('{ lat: 51.5'), -1, 'the refusal guessed an order: ' + err.message);
});

test('an object point with a non-numeric lat names the value, not "undefined"', function () {
  const err = throws(function () {
    length.cableToBuyForRoute([{ lat: null, lon: null }, EAST], {});
  }, 'lat null', 'a point whose lat is null');
  assert.ok(err.message.indexOf('lon null') !== -1, err.message);
});

test('an out-of-range latitude is named with the figure that is out of range', function () {
  // `{ lat: 95, lon: 0 }` is a coordinate value, just not one on the globe; "is not a coordinate"
  // sends the caller looking for a typo in a field name that is spelled correctly.
  const err = throws(function () {
    length.cableToBuyForRoute([{ lat: 95, lon: 0 }, EAST], {});
  }, 'lat 95', 'a latitude past the pole');
});

test('a readable route still measures, so the shape check refuses only what it cannot place', function () {
  // 0.1 deg of latitude = 11.13 km at the mean radius; the cable answer is the route form's own
  // figure, so assert it priced the drawn line rather than the refusal path.
  const bought = length.cableToBuyForRoute([WEST, EAST], { overlengthPct: 0, splices: 0 });
  // 11 132 m x 1.00 + 0 splices = 11 132 m; a 2000 m drum rounds to 6 drums = 12 000 m.
  assert.ok(bought.routeM > 11000 && bought.routeM < 11150, 'measured ' + bought.routeM + ' m');
  assert.strictEqual(bought.purchaseM, 12000, 'drums: ' + bought.purchaseM);
});

done();
