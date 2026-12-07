'use strict';
// A header that names the same axis twice has to say which column places the point.
//
// The importer matches a header cell against the alias tables (`lat`/`latitude`/`latitud`/`y`, and
// the longitude words) and `indexOfAny` answers with the FIRST match. So a file carrying two
// latitude columns - `lat,latitude` from two merged exports, or the same `lat` pasted twice by a
// spreadsheet - was read from one of them and the other was dropped: every point landed at the
// first column's latitude, `rejected` stayed empty and no sentence said a column had been ignored.
// Measured on main at 09cbe25: `lat,latitude,lon` with `51.5,51.9,-0.1` answered one point at
// 51.5,-0.1 - 44 km from the 51.9 the same row also named.
//
// A row carries one latitude, so the header has to name one column for it. The refusal names both
// columns and their positions, because "keep one" is only actionable when the file says which two
// words are fighting. Label and address columns are not checked: they do not place the point, so a
// file with both `label` and `address` is not ambiguous.
const { test, assert, done } = require('./harness');
const demand = require('../engine/demand');

function refusal(fn) {
  try { fn(); } catch (err) { return err.message; }
  return null;
}

test('two latitude columns are refused, naming both and their columns', function () {
  // Before the fix this parsed silently to 51.5 - the row's 51.9 was never read.
  const message = refusal(function () {
    demand.parseCsv('lat,latitude,lon\n51.5,51.9,-0.1\n');
  });
  assert.ok(message, 'a header naming two latitude columns was accepted silently');
  assert.ok(message.indexOf('latitude columns') !== -1, message);
  assert.ok(message.indexOf('"lat" (column 1)') !== -1, message);
  assert.ok(message.indexOf('"latitude" (column 2)') !== -1, message);
});

test('the same latitude word twice is refused too - a pasted column is one column too many', function () {
  const message = refusal(function () {
    demand.parseCsv('Lat,LAT,lon\n51.5,51.9,-0.1\n');
  });
  assert.ok(message, 'a duplicated latitude column was accepted silently');
  assert.ok(message.indexOf('latitude columns') !== -1, message);
});

test('two longitude columns are refused, naming both and their columns', function () {
  const message = refusal(function () {
    demand.parseCsv('label,lat,lon,x\nA,51.5,-0.1,-0.2\n');
  });
  assert.ok(message, 'a header naming two longitude columns was accepted silently');
  assert.ok(message.indexOf('longitude columns') !== -1, message);
  assert.ok(message.indexOf('"lon" (column 3)') !== -1, message);
  assert.ok(message.indexOf('"x" (column 4)') !== -1, message);
});

test('one aliased column of each axis still parses - aliases are not duplicates of each other', function () {
  // `y`/`x` are the alias spellings a GIS export uses; a header may pick any ONE of them per axis.
  const parsed = demand.parseCsv('label,y,x\nA,51.5,-0.1\n');
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed));
  assert.strictEqual(parsed.points[0].lat, 51.5);
  assert.strictEqual(parsed.points[0].lon, -0.1);
});

test('label and address columns are not an ambiguity - they do not place the point', function () {
  const parsed = demand.parseCsv('label,address,lat,lon\nA,"1 High St",51.5,-0.1\n');
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed));
  assert.strictEqual(parsed.points[0].lat, 51.5);
});

test('a header-less file assumes label,lat,lon and is not touched by the check', function () {
  const parsed = demand.parseCsv('A,51.5,-0.1\nB,51.6,-0.2\n');
  assert.strictEqual(parsed.points.length, 2, JSON.stringify(parsed));
  assert.strictEqual(parsed.meta.assumedHeader, true);
});

done();
