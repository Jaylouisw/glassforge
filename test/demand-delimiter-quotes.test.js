'use strict';
// The delimiter is the one the header is written in - counted outside quoted cells only.
//
// `sniffDelimiter` counted every candidate separator in the raw header line, including the ones
// *inside* a quoted cell. A semicolon survey whose label column is a quoted, comma-bearing address -
// the shape a spreadsheet writes for `"Calle, número, piso";Latitud;Longitud` - therefore looked
// comma-heavy and was split on the comma. The header became one mangled cell, `Latitud` and
// `Longitud` were no longer columns, and `parseCsv` refused a file that names both:
//
//   the CSV needs a header naming a latitude and a longitude column
//   (lat/latitude/latitud/y, lon/lng/long/longitude/longitud/x)
//   - found: Calle, número, piso;Latitud
//
// A refusal that prints the column it says is missing sends the planner looking for a fault in a
// file that has none. A quoted cell is one field whatever it contains (RFC 4180), so the delimiter
// that separates fields is the one that appears between quote-off spans - the same `atFieldStart`
// rule `splitRow` and `splitRecords` already apply.
const { test, assert, done } = require('./harness');
const demand = require('../engine/demand');

test('a semicolon file parses when its header cell is a quoted address with commas', function () {
  const csv = '"Calle, número, piso";Latitud;Longitud\n' +
    'Casa 1;51.5000;-0.1200\n' +
    'Casa 2;51.5100;-0.1300\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.meta.delimiter, ';',
    'the semicolon separates the fields; the commas are inside one quoted cell');
  assert.strictEqual(parsed.points.length, 2, 'both houses are placed: ' + JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points[0].lat, 51.5);
  assert.strictEqual(parsed.points[0].lon, -0.12);
});

test('the quoted address stays one column, so the axes keep their own', function () {
  const csv = '"Calle, número, piso";Latitud;Longitud\nCasa 1;51.5;-0.12\n';
  const parsed = demand.parseCsv(csv);
  assert.deepStrictEqual(parsed.meta.header, ['Calle, número, piso', 'Latitud', 'Longitud'],
    'a quoted cell is one column, not three');
  assert.strictEqual(parsed.points[0].lat, 51.5);
  assert.strictEqual(parsed.points[0].lon, -0.12);
});

test('a tab file parses when its header cell is a quoted address with commas', function () {
  const csv = '"Calle, número, piso"\tLatitud\tLongitud\nCasa 1\t51.5\t-0.12\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.meta.delimiter, 'tab');
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].lon, -0.12);
});

test('a comma file is still comma when a quoted header cell holds semicolons', function () {
  const csv = '"A; B; C; D",lat,lon\nCasa 1,51.5,-0.12\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.meta.delimiter, ',');
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].lat, 51.5);
});

test('a doubled quote inside a quoted cell does not end the quote early', function () {
  const csv = '"Calle ""El Sol"", 3";lat;lon\nCasa 1;51.5;-0.12\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.meta.delimiter, ';');
  assert.strictEqual(parsed.points.length, 1);
});

test('an inch mark in an unquoted header cell does not open a quote', function () {
  // `12" duct` is a label, not a quoted section: the semicolons after it still separate the header.
  const csv = '12" duct;lat;lon\nCasa 1;51.5;-0.12\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.meta.delimiter, ';');
  assert.strictEqual(parsed.points.length, 1);
});

test('a header that names no axis is still refused after the quoted cells are skipped', function () {
  let message = '';
  try {
    demand.parseCsv('"Calle, número, piso";Nombre;Notas\nCasa 1;A;B\n');
  } catch (err) {
    message = err.message;
  }
  assert.ok(/the CSV needs a header naming a latitude and a longitude column/.test(message),
    'skipping quoted cells must not invent the columns: ' + JSON.stringify(message));
});

done();
