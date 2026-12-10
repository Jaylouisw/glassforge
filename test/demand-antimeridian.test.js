'use strict';
// The antimeridian is a join, not a wall - in a demand list too.
//
// `demand.dedupe` folds the points at one coordinate onto the first of them, and its key is the
// coordinate written to `precision` (6 decimal places, about 0.11 m). Longitude 180 and longitude
// -180 are one meridian - `geo.wrapLon` says so in as many words ("180 and -180 are the same
// meridian, and one value keeps them one node"), `geo.bbox` sorts the longitudes to find the seam,
// and `street.Graph.nodeAt` searches a turn either side of the line for the same reason. The key
// itself was the raw `lat.toFixed(p) + ',' + lon.toFixed(p)`, so a file that writes one property
// twice - once at 180 and once at -180, which is what a GIS export does either side of the line -
// answered two demand points.
//
// Measured on main at 288cce2, two rows at (-16.5, 180) and (-16.5, -180):
//
//   geo.distanceM between them       1.5e-9 m   (the same place)
//   demand.prepare                   points 2, duplicates 0
//   design.synthesise (active)       two home-runs of 127.9 m to one house - 255.8 m of cable
//
// One property is one ONT, one drop and one cable, so the key is measured from a reference
// longitude on the short way round (the arithmetic `engine/street.js` unwraps with) rather than
// subtracted naively.
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const demand = engine.demand;

const FIJI = -16.5;

test('a row at longitude 180 and a row at -180 are one place, named as a duplicate', function () {
  const parsed = demand.prepare([
    { label: 'East', lat: FIJI, lon: 180 },
    { label: 'West', lat: FIJI, lon: -180 }
  ]);
  // 180 - (-180) is a whole turn, so the two spellings are 1.5e-9 m apart by `geo.distanceM`.
  assert.strictEqual(parsed.points.length, 1, 'one property is one point');
  assert.strictEqual(parsed.duplicates, 1);
  assert.strictEqual(parsed.droppedDuplicates.length, 1);
  assert.strictEqual(parsed.droppedDuplicates[0].label, 'West');
  assert.strictEqual(parsed.droppedDuplicates[0].keptLabel, 'East');
  // The kept point is the row that was read, not a rewritten longitude.
  assert.strictEqual(parsed.points[0].lon, 180);
});

test('the CSV path folds the same pair, so the seam is not an array-only fix', function () {
  const parsed = demand.prepare('label,lat,lon\nEast,-16.5,180\nWest,-16.5,-180\n');
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.duplicates, 1);
});

test('two houses a centimetre either side of the line are one place, as the key states', function () {
  // 0.0000002 deg of longitude at 16.5 deg south is 0.021 m - inside the 0.11 m a 6-place key
  // resolves, on either side of the seam.
  const parsed = demand.prepare([
    { label: 'A', lat: FIJI, lon: 179.9999999 },
    { label: 'B', lat: FIJI, lon: -179.9999999 }
  ]);
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.duplicates, 1);
});

test('two houses a kilometre either side of the line are still two properties', function () {
  // 0.02 deg of longitude at 16.5 deg south is 2.1 km: the seam is a join, not a merge.
  const parsed = demand.prepare([
    { label: 'A', lat: FIJI, lon: 179.99 },
    { label: 'B', lat: FIJI, lon: -179.99 }
  ]);
  assert.strictEqual(parsed.points.length, 2);
  assert.strictEqual(parsed.duplicates, 0);
});

test('a design over the folded pair buys one drop, not two', function () {
  const registry = engine.createRegistry();
  const report = engine.design.synthesise(
    [{ label: 'East', lat: FIJI, lon: 180 }, { label: 'West', lat: FIJI, lon: -180 }],
    { headEnd: { lat: FIJI, lon: 179.999, name: 'PoP' } },
    registry
  );
  assert.strictEqual(report.demand.points, 1);
  // The active home-run candidate is one cable per customer: 255.8 m of it was two cables to one
  // house, and the one that buys per house is the one this figure is read off.
  const homeRun = report.candidates.filter(function (c) { return /one cable per customer/.test(c.label); });
  assert.ok(homeRun.length > 0, 'the home-run candidate is in the table');
  homeRun.forEach(function (c) {
    if (c.metrics) assert.strictEqual(c.metrics.onts, 1, 'one ONT for one property: ' + c.label);
  });
});

done();
