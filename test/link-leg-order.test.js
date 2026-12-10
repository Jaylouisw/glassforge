'use strict';
// Which leg is the A-leg.
//
// `link.design` labels the legs from the order `street.diversePaths` returns, and every warning,
// budget row and leased segment is scoped to that label (`A-leg: fails upstream ...`,
// `thirdParty[].leg: "a"`). That order is documented as "by length, then by edge-id sequence", and
// docs/AUTO-DESIGN.md's table reads A-leg 526.5 m / B-leg 637.7 m - the shorter route is the A-leg.
//
// The key used to start with `lengthM.toFixed(3)` and was compared as a string, which only agrees
// with "by length" while both legs have the same number of integer digits: `"1710.240"` sorts before
// `"909.710"`. On a pair that crosses a digit boundary the A-leg was the LONGER route, and a lease
// scoped `leg: "a"` was charged to the duct the caller did not mean.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

const A = { name: 'DC-West', lat: 51.0000, lon: 3.0000 };
const B = { name: 'DC-East', lat: 51.0000, lon: 3.0130 };
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

// Two routes between the sites: the direct street, and the long way round the block. The sphere's
// figures are pi x R / 180 = 111194.9 m per degree:
//   0.0130 deg of longitude at 51 N = 0.0130 x 111194.9 x cos(51) = 909.7 m   (shorter)
//   2 x 0.0036 deg of latitude     = 2 x 0.0036 x 111194.9       = 800.6 m
//   plus the same 0.0130 deg east  = 909.7 m                     -> 1710.3 m  (longer)
// 909.7 and 1710.3 have different integer digit counts, which is the shape the string key got wrong.
function block() {
  return { edges: [
    { id: 'direct', coords: [p(51.0000, 3.0000), p(51.0000, 3.0130)] },
    { id: 'loop', coords: [p(51.0000, 3.0000), p(51.0036, 3.0000), p(51.0036, 3.0130), p(51.0000, 3.0130)] }
  ] };
}

function design(extra) {
  return link.design(Object.assign({ sites: { a: A, b: B }, network: block(), optics: ER }, extra || {}), registry);
}

test('the shorter routed leg is the A-leg, whichever digit count its length has', function () {
  const r = design();
  assert.strictEqual(r.legs.length, 2, 'both routes are built');
  assert.ok(r.legs[0].routedM < r.legs[1].routedM,
    'legs are ordered by length: got ' + r.legs[0].routedM + ' then ' + r.legs[1].routedM);
  close(r.legs[0].routedM, 909.7, 0.5, 'A-leg runs the direct street (0.0130 deg of longitude at 51 N)');
  close(r.legs[1].routedM, 1710.3, 1.0, 'B-leg goes round the block (909.7 + 2 x 400.3)');
  assert.strictEqual(r.legs[0].id, 'a', 'the first leg is labelled A');
  assert.strictEqual(r.legs[1].id, 'b', 'the second leg is labelled B');
});

test('a leased segment scoped to the A-leg rides the shorter road', function () {
  // A lease the caller puts on the A-leg is priced into that leg's ODN and BOM. If the A-leg is the
  // long way round, the loss is charged to a duct the caller did not scope it to.
  const r = design({ thirdParty: [{ provider: 'CityFibre', lengthM: 120, lossDb: 0.8, leg: 'a' }] });
  assert.strictEqual(r.legs[0].id, 'a');
  close(r.legs[0].routedM, 909.7, 0.5, 'the A-leg the lease is scoped to is the direct street');
  close(r.legs[0].leasedM, 120, 0.001, 'the A-leg carries the lease');
  close(r.legs[1].leasedM, 0, 0.001, 'the B-leg does not');
});

test('the diversity sentence names the shorter leg first', function () {
  const r = design();
  const sentence = r.diversity.sentence;
  const lengths = r.legs.map(function (leg) { return leg.routedM; });
  const shorter = Math.min.apply(null, lengths).toFixed(1);
  const longer = Math.max.apply(null, lengths).toFixed(1);
  assert.ok(sentence.indexOf(shorter) !== -1 && sentence.indexOf(longer) !== -1,
    'both legs are named: ' + sentence);
  assert.ok(sentence.indexOf(shorter) < sentence.indexOf(longer),
    'the shorter leg reads first: ' + sentence);
});

done();
