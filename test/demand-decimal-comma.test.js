'use strict';
// A decimal comma is the coordinate format of the exports this importer already reads by header.
//
// `demand.ts` carries Spanish and Portuguese header aliases on purpose (`direccion`, `endereco`,
// `latitud`, `longitud`; `test/demand-header-locale.test.js`), and the spreadsheet that writes those
// words writes `38,7223` - which `Number` answers NaN for. The file was refused as
// `latitude/longitude are not numbers`, so the importer understood the header of a pt-PT export and
// then blamed the caller's figures for the format the file chose (gh#462).
//
// A comma in a cell is only ever safe to read when the comma cannot be the delimiter: the row quoted
// it (RFC 4180) or the delimiter is `;`. Both cases are tested below, and so are the cells that are
// still not numbers - the rule added a reading, it did not add a guess. `demand.prepare` is the entry
// the server calls; the expected figures are the ones written in the file.
const { test, assert, done } = require('./harness');
const demand = require('../engine/demand');

test('a pt-PT export with decimal commas imports with its addresses and its figures', function () {
  const parsed = demand.prepare(
    'Endereço;Latitude;Longitude\n' +
    '"Rua das Flores 12, 2.º";38,7223;-9,1393\n' +
    '"Rua do Sol 4";38,7101;-9,1502\n');
  assert.strictEqual(parsed.points.length, 2, JSON.stringify(parsed.rejected));
  assert.deepStrictEqual(parsed.rejected, []);
  // 38,7223 is 38.7223; -9,1393 is -9.1393.
  assert.strictEqual(parsed.points[0].lat, 38.7223);
  assert.strictEqual(parsed.points[0].lon, -9.1393);
  assert.strictEqual(parsed.points[0].address, 'Rua das Flores 12, 2.º',
    'the address column survives beside the decimal comma: ' + JSON.stringify(parsed.points[0]));
  assert.strictEqual(parsed.points[1].lat, 38.7101);
  assert.strictEqual(parsed.points[1].lon, -9.1502);
  assert.strictEqual(parsed.meta.delimiter, ';');
});

test('the same file with full stops reads exactly the same - the comma is a reading, not a rewrite', function () {
  const dotted = demand.prepare('Endereço;Latitude;Longitude\n"Rua do Sol 4";38.7101;-9.1502\n');
  const comma = demand.prepare('Endereço;Latitude;Longitude\n"Rua do Sol 4";38,7101;-9,1502\n');
  assert.strictEqual(dotted.points.length, 1);
  assert.strictEqual(comma.points.length, 1);
  assert.strictEqual(comma.points[0].lat, dotted.points[0].lat);
  assert.strictEqual(comma.points[0].lon, dotted.points[0].lon);
});

test('a quoted cell in a comma-delimited file is a decimal, because the quotes are what kept the comma', function () {
  const parsed = demand.prepare('label,lat,lon\nA,"51,5074","-0,1273"\n');
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points[0].lat, 51.5074);
  assert.strictEqual(parsed.points[0].lon, -0.1273);
});

test('an unquoted decimal comma in a comma-delimited file is still a column shift, not a coordinate', function () {
  // `A,51,5,-0.1` is four cells against a three-column header: the comma *is* the delimiter, so the
  // row is refused by its shape (the sentence names quoting) rather than read as a latitude of 51.5.
  const parsed = demand.prepare('label,lat,lon\nA,51,5,-0.1\nB,51.51,-0.11\n');
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed.points));
  assert.strictEqual(parsed.points[0].lat, 51.51);
  assert.strictEqual(parsed.rejected.length, 1);
  assert.ok(/cells/.test(parsed.rejected[0].reason), parsed.rejected[0].reason);
  assert.ok(/quoted/.test(parsed.rejected[0].reason), parsed.rejected[0].reason);
});

test('a cell that is still not one number is still refused by name', function () {
  // Two commas is neither a decimal nor a coordinate; `1,2,3` must not become 1.23 or 123.
  // `parseCsv` is the reader under test: `prepare` also refuses a list with no usable point left,
  // which would hide *why* the row went.
  const twoCommas = demand.parseCsv('label;lat;lon\nA;"1,2,3";-9,1\n');
  assert.strictEqual(twoCommas.points.length, 0);
  assert.ok(/not numbers/.test(twoCommas.rejected[0].reason), twoCommas.rejected[0].reason);

  const text = demand.parseCsv('label;lat;lon\nA;"north";-9,1\n');
  assert.strictEqual(text.points.length, 0);
  assert.ok(/not numbers/.test(text.rejected[0].reason), text.rejected[0].reason);

  const trailing = demand.parseCsv('label;lat;lon\nA;"51,";-9,1\n');
  assert.strictEqual(trailing.points.length, 0, '51, names no digit after the comma');
});

test('the decimal is still range-checked: 1000,5 is out of range, not a latitude', function () {
  const parsed = demand.parseCsv('label;lat;lon\nA;1000,5;-9,1\n');
  assert.strictEqual(parsed.points.length, 0);
  assert.ok(/out of range/.test(parsed.rejected[0].reason), parsed.rejected[0].reason);
});

test('the JSON row path reads the same comma, because it is the same reader', function () {
  const parsed = demand.prepare([
    { label: 'a', lat: '38,7223', lon: '-9,1393' },
    { label: 'b', lat: 38.71, lon: '-9.15' }
  ]);
  assert.strictEqual(parsed.points.length, 2, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points[0].lat, 38.7223);
  assert.strictEqual(parsed.points[0].lon, -9.1393);
  // and a row that is not a number is still the refusal it always was
  const bad = demand.parseArray([{ label: 'c', lat: '1,2,3', lon: '0' }]);
  assert.strictEqual(bad.points.length, 0);
  assert.ok(/not numbers/.test(bad.rejected[0].reason), bad.rejected[0].reason);
});

done();
