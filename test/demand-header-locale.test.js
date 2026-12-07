'use strict';
// A header in the locale the importer already claims to speak.
//
// `demand.ts` carries Spanish and Portuguese *address* aliases - `direccion`, `endereco` - so an
// address list exported from a Spanish or Portuguese system is a file this importer was written to
// read. Two things stopped it, and neither said so:
//
//   - a real export spells those words with their accents. `Endereço;Latitude;Longitude` matched its
//     coordinates (English spellings) and then did not match `endereco`, so the address column was
//     dropped: every point came back with `address: null`, `rejected: []`, and the plan named its
//     ONTs "point 1" instead of the street the crew drives to. A column silently lost is the
//     silence this module exists to refuse.
//   - a Spanish export spells the coordinates `Latitud`/`Longitud`, which the alias tables never
//     carried, so `Dirección;Latitud;Longitud` was refused as "needs a header naming a latitude and
//     a longitude column" - a refusal that names English words for a file that names them in the
//     language the address alias beside it already accepts.
//
// Measured before the fix: the Portuguese file answered `points: 1, address: null, rejected: []`,
// and the Spanish file threw the refusal above.
const { test, assert, done } = require('./harness');
const demand = require('../engine/demand');

test('a Portuguese export keeps its address: "Endereço" is the alias "endereco"', function () {
  // Semicolon is what a pt-PT/pt-BR spreadsheet exports; Latitude/Longitude matched before the fix,
  // which is why the lost column was silent rather than a refusal.
  const parsed = demand.parseCsv('Endereço;Latitude;Longitude\n"Rua das Flores 12, 2.º";38.7223;-9.1393\n');
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed));
  assert.strictEqual(parsed.points[0].address, 'Rua das Flores 12, 2.º',
    'the address column is what names the drop: ' + JSON.stringify(parsed.points[0]));
  assert.strictEqual(parsed.points[0].lat, 38.7223);
  assert.strictEqual(parsed.points[0].lon, -9.1393);
  assert.deepStrictEqual(parsed.rejected, []);
});

test('a Spanish export imports with its own coordinate words, and its address survives', function () {
  const parsed = demand.parseCsv('Dirección;Latitud;Longitud\n"Calle Mayor 3";40.4155;-3.7074\n');
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed));
  assert.strictEqual(parsed.points[0].address, 'Calle Mayor 3');
  assert.strictEqual(parsed.points[0].lat, 40.4155);
  assert.strictEqual(parsed.points[0].lon, -3.7074);
});

test('the header a UTF-8 spreadsheet writes - a BOM and an accent - reads the same way', function () {
  // Excel writes the BOM on the first cell; `String.prototype.trim` folds it, and the accent is
  // folded by the same normalisation the other two tests need.
  const parsed = demand.parseCsv('\ufeffDirección,Latitud,Longitud\n"Calle Mayor 3",40.4155,-3.7074\n');
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed));
  assert.strictEqual(parsed.points[0].address, 'Calle Mayor 3');
  assert.strictEqual(parsed.points[0].lat, 40.4155);
});

test('the header is reported as the file wrote it, not as the matcher folded it', function () {
  // `meta.header` is what the caller's file says, so a refusal or an import report can quote the
  // column back. Matching folds a copy; it must not rewrite the answer.
  const parsed = demand.parseCsv('Dirección;Latitud;Longitud\n"Calle Mayor 3";40.4155;-3.7074\n');
  assert.deepStrictEqual(parsed.meta.header, ['Dirección', 'Latitud', 'Longitud']);
  assert.strictEqual(parsed.meta.delimiter, ';');
});

test('a header with no coordinate column is still refused, naming what it found', function () {
  // The wider alias table must not turn every word into a coordinate: a street list with no
  // position in it is the same refusal it always was.
  let error = null;
  try {
    demand.parseCsv('Calle;Número\n"Mayor";3\n');
  } catch (err) {
    error = err;
  }
  assert.ok(error, 'a file with no latitude or longitude column cannot be placed on a map');
  assert.ok(/needs a header naming a latitude and a longitude column/.test(error.message), error.message);
  assert.ok(error.message.indexOf('Calle | Número') !== -1,
    'the refusal quotes the columns the file has: ' + error.message);
});

done();
