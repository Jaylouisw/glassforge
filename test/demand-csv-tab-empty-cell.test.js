'use strict';
// A tab is a delimiter *and* whitespace, and the importer trimmed every record before splitting it.
// On a tab-delimited sheet an empty first cell - the blank name column a spreadsheet leaves, which is
// legal (a comma file's empty label parses) - lost its leading tab with the trim, so the row's cells
// moved one column left: `\t51.5\t-0.1` became `51.5\t-0.1`, the latitude column held the longitude,
// and the row was refused as "latitude or longitude is empty". A sheet with one named address and one
// blank-named address parsed to `points: 1, rejected: 1` - a house dropped with a sentence about a
// coordinate that is in the file.
//
// Cells are trimmed after the split (`splitRow`), so trimming the record first removed nothing from a
// cell and everything from a leading or trailing tab. The `sep=<tab>` directive is already read from
// the raw line for the same reason.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const demand = engine.demand;

test('a tab row with an empty name cell keeps its coordinates', function () {
  const parsed = demand.prepare('name\tlat\tlon\n\t51.5001\t-0.1002\n', {});
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed.rejected));
  assert.deepStrictEqual(parsed.rejected, [], 'nothing rejected');
  close(parsed.points[0].lat, 51.5001, 1e-9);
  close(parsed.points[0].lon, -0.1002, 1e-9);
  // The empty cell is not a name: the same reading a comma file's empty label gets.
  assert.strictEqual(parsed.points[0].label, 'point 1');
});

test('the header keeps its three columns, so the cells line up', function () {
  const parsed = demand.parseCsv('name\tlat\tlon\n\t51.5001\t-0.1002\n', {});
  assert.deepStrictEqual(parsed.meta.header, ['name', 'lat', 'lon'], 'three columns, one empty cell');
  assert.strictEqual(parsed.meta.assumedHeader, false);
  assert.strictEqual(parsed.meta.delimiter, 'tab');
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed.rejected));
});

test('a sheet with one named and one blank-named address keeps both', function () {
  const parsed = demand.prepare('name\tlat\tlon\nCasa 1\t51.5\t-0.1\n\t51.5001\t-0.1002\n', {});
  assert.deepStrictEqual(parsed.rejected, [], JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points.length, 2, 'two houses');
  assert.strictEqual(parsed.points[0].label, 'Casa 1');
  assert.strictEqual(parsed.points[1].label, 'point 2');
  close(parsed.points[1].lat, 51.5001, 1e-9);
  close(parsed.points[1].lon, -0.1002, 1e-9);
});

test('a headerless tab row with an empty name is data, and is placed', function () {
  const parsed = demand.prepare('\t51.5001\t-0.1002\n', {});
  assert.strictEqual(parsed.meta.assumedHeader, true);
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed.rejected));
  close(parsed.points[0].lat, 51.5001, 1e-9);
  close(parsed.points[0].lon, -0.1002, 1e-9);
});

test('a quoted empty name still parses, and so does the comma file', function () {
  const quoted = demand.prepare('name\tlat\tlon\n""\t51.5001\t-0.1002\n', {});
  assert.strictEqual(quoted.points.length, 1, JSON.stringify(quoted.rejected));
  const comma = demand.prepare('name,lat,lon\n,51.5001,-0.1002\n', {});
  assert.strictEqual(comma.points.length, 1, JSON.stringify(comma.rejected));
  close(comma.points[0].lat, 51.5001, 1e-9);
});

test('a genuinely empty longitude is still refused by name, not shifted into place', function () {
  // The fix must not read a missing cell as a coordinate: `name\t51.5\t` has no longitude at all.
  const parsed = demand.parseCsv('name\tlat\tlon\nCasa 1\t51.5\t\n', {});
  assert.strictEqual(parsed.points.length, 0, 'no point without a longitude');
  assert.strictEqual(parsed.rejected.length, 1);
  assert.strictEqual(parsed.rejected[0].reason, 'latitude or longitude is empty');
  assert.strictEqual(parsed.rejected[0].row, 2, 'the file line, not the rank among kept rows');
});

test('a row with more cells than the header is still refused, tab or comma', function () {
  const tab = demand.parseCsv('name\tlat\tlon\nCasa 1\t51.5\t-0.1\tspare\n', {});
  assert.strictEqual(tab.points.length, 0);
  assert.ok(/cells but the header names 3 columns/.test(tab.rejected[0].reason), tab.rejected[0].reason);
  const comma = demand.parseCsv('name,lat,lon\nCasa 1,51.5,-0.1,spare\n', {});
  assert.strictEqual(comma.points.length, 0);
  assert.ok(/cells but the header names 3 columns/.test(comma.rejected[0].reason), comma.rejected[0].reason);
});

done();
