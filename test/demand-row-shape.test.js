'use strict';
// A data row with more cells than the header states.
//
// `parseCsv` reads `row[latIdx]` / `row[lonIdx]` and never compared the row's length with the
// header's, so an extra cell shifted nothing and was dropped - which is only harmless when the cell
// is genuinely spare. An address list whose label carries an unquoted comma (`Calle 3, 12`) writes
// its coordinates one column right, and the first three cells are read as `label, lat, lon`:
//
//   label,lat,lon
//   Calle 3, 12,51.5,-0.1
//
// answered one point, label "Calle 3", lat 12, lon 51.5 - a house in the Gulf of Aden, 51.5 deg of
// longitude from the street it names, and neither figure out of range, so every check downstream
// passed. A design in the wrong country is worse than a refusal: the header states the column
// count, so a row that disagrees with it is refused by its line and told to quote the field.
//
// Two boundaries are held here so the guard stays narrow. A trailing empty cell is a spreadsheet's
// comma and carries nothing, so it is not a shape disagreement. And a list with **no** header has
// stated no shape: the first three cells are the documented convention (`parseCsv` calls it
// `assumedHeader`), so a fourth cell there is still read past rather than refused.
const { test, assert, throws, done } = require('./harness');
const demand = require('../engine/demand');

test('an unquoted comma in a label is refused by row, not read as a shifted coordinate', function () {
  const parsed = demand.parseCsv('label,lat,lon\n' +
    'Calle 3, 12,51.5,-0.1\n' +
    'Casa 2,51.5004,-0.1002\n');
  // The good row still parses; only the row whose shape disagrees with the header is refused.
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed.points));
  assert.strictEqual(parsed.points[0].label, 'Casa 2');
  assert.strictEqual(parsed.points[0].lat, 51.5004);
  assert.strictEqual(parsed.rejected.length, 1, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.rejected[0].row, 2);
  // 4 cells against a 3-column header: 12 and 51.5 are the 2nd and 3rd cells, in range, and were
  // read as lat/lon before this guard.
  assert.ok(/4 cells/.test(parsed.rejected[0].reason), parsed.rejected[0].reason);
  assert.ok(/3 columns|names 3/.test(parsed.rejected[0].reason), parsed.rejected[0].reason);
  assert.ok(/quote/i.test(parsed.rejected[0].reason), parsed.rejected[0].reason);
  // The figure that used to appear: no point is left in the Gulf of Aden.
  assert.deepStrictEqual(parsed.points.filter(function (p) { return p.lat === 12 && p.lon === 51.5; }), []);
});

test('a demand list of nothing but shifted rows is refused with that reason, not designed', function () {
  const err = throws(function () {
    demand.prepare('label,lat,lon\nCalle 3, 12,51.5,-0.1\n');
  });
  assert.ok(/no usable demand points/.test(err.message), err.message);
  assert.ok(/4 cells/.test(err.message), err.message);
});

test('a trailing empty cell is a spreadsheet comma, not a shape disagreement', function () {
  const parsed = demand.parseCsv('label,lat,lon\nCasa 1,51.5,-0.1,\n');
  assert.strictEqual(parsed.rejected.length, 0, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].label, 'Casa 1');
});

test('a quoted label still carries its comma, and is not the row this guard refuses', function () {
  const parsed = demand.parseCsv('label,lat,lon\n"Calle 3, 12",51.5,-0.1\n');
  assert.strictEqual(parsed.rejected.length, 0, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].label, 'Calle 3, 12');
  assert.strictEqual(parsed.points[0].lat, 51.5);
});

test('a row with no header has stated no shape, so a fourth cell is still read past', function () {
  // The documented assumption when there is no header: the first row is read as label, lat, lon and
  // `assumedHeader` says so. Refusing a fourth cell there would refuse a file that never promised a
  // column count, so the guard is the header's.
  const parsed = demand.parseCsv('Casa 1,51.5,-0.1,notes\n');
  assert.strictEqual(parsed.meta.assumedHeader, true);
  assert.strictEqual(parsed.rejected.length, 0, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].lat, 51.5);
  assert.strictEqual(parsed.points[0].lon, -0.1);
});

test('the refused row sits on its own line, comment and blank lines above it counted', function () {
  const parsed = demand.parseCsv('# survey 2026-12\n' +
    '\n' +
    'label,lat,lon\n' +
    'Calle 3, 12,51.5,-0.1\n' +
    'Casa 2,51.5004,-0.1002\n');
  assert.strictEqual(parsed.rejected.length, 1, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.rejected[0].row, 4);
  assert.strictEqual(parsed.points.length, 1);
});

done();
