'use strict';
// Excel writes a non-default list separator as a `sep=<char>` directive line above the header.
//
// A European-locale survey saved with the semicolon separator opens with `sep=;`, and the parser
// read that line as the header: the file was refused with
// `the CSV needs a header naming a latitude and a longitude column ... - found: sep= |`, which
// prints the spreadsheet's own metadata as the row it insists is the header and sends the planner
// looking for a fault the file does not have (gh#684). The directive names the separator, never a
// column, so it sets the delimiter and is not a row - and the line numbers stay file lines, because
// `docs/API.md` promises `row` is the 1-based line of the input, header included.
//
// The directive is only the convention in its exact form: `sep=;extra` is a line that merely begins
// like one, and it stays the header so the refusal names what it says rather than the columns it
// lacks. A file holding nothing but the directive is refused by the directive it carries.
const { test, assert, throws, done } = require('./harness');
const demand = require('../engine/demand');

const EURO = 'sep=;\n' +
  'name;lat;lon\n' +
  'Casa 1;38.7223;-9.1393\n' +
  'Casa 2;38.7101;-9.1502\n';

test('a leading sep=; line sets the delimiter and is not the header', function () {
  const parsed = demand.parseCsv(EURO);
  assert.deepStrictEqual(parsed.rejected, []);
  assert.strictEqual(parsed.points.length, 2);
  assert.deepStrictEqual(parsed.meta.header, ['name', 'lat', 'lon']);
  assert.strictEqual(parsed.meta.delimiter, ';');
  assert.strictEqual(parsed.meta.assumedHeader, false);
  // The header is file line 2, so the first house is line 3 - not line 2, which is what counting
  // only the rows that parsed would say.
  assert.strictEqual(parsed.points[0].row, 3);
  assert.strictEqual(parsed.points[1].row, 4);
  assert.strictEqual(parsed.points[0].label, 'Casa 1');
  assert.strictEqual(parsed.points[0].lat, 38.7223);
  assert.strictEqual(parsed.points[0].lon, -9.1393);
});

test('the importer reads the file end to end, so the server path sees both houses', function () {
  const prepared = demand.prepare(EURO);
  assert.deepStrictEqual(prepared.rejected, []);
  assert.strictEqual(prepared.points.length, 2);
  assert.strictEqual(prepared.points[0].lat, 38.7223);
  assert.strictEqual(prepared.points[1].lon, -9.1502);
});

test('an explicit delimiter still wins, and the directive line is still dropped', function () {
  const text = 'sep=;\nname,lat,lon\nCasa 1,38.7223,-9.1393\n';
  const parsed = demand.parseCsv(text, { delimiter: ',' });
  assert.deepStrictEqual(parsed.rejected, []);
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].lat, 38.7223);
  assert.strictEqual(parsed.points[0].row, 3);
  assert.strictEqual(parsed.meta.delimiter, ',');
  assert.deepStrictEqual(parsed.meta.header, ['name', 'lat', 'lon']);
});

test('the directive is recognised under a blank line or a comment above it', function () {
  const parsed = demand.parseCsv('\n# exported from Excel\nsep=;\nname;lat;lon\nCasa 1;38.7223;-9.1393\n');
  assert.deepStrictEqual(parsed.rejected, []);
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].row, 5);
  assert.strictEqual(parsed.meta.delimiter, ';');
});

test('a line that merely begins like the directive stays the header', function () {
  // `sep=;extra` names no separator this parser reads as one character, so it is a header - and it
  // is refused by what it says, not by a directive the file does not carry.
  const err = throws(function () { demand.parseCsv('sep=;extra\nCasa 1;38.7223;-9.1393\n'); });
  assert.ok(/found: sep= \| extra/.test(err.message), err.message);
  assert.strictEqual(/only its own|nothing else/.test(err.message), false, err.message);
});

test('a file holding nothing but the directive is refused by the directive it carries', function () {
  const err = throws(function () { demand.parseCsv('sep=;\n'); });
  assert.ok(err.message.indexOf('sep=;') !== -1, err.message);
  // Not the missing-columns sentence: the file has no header under the directive, and blaming the
  // columns hides the one line the file does carry.
  assert.strictEqual(err.message.indexOf('latitude and a longitude column'), -1, err.message);
});

test('a bare sep= is not the convention either, and is refused by what it says', function () {
  const err = throws(function () { demand.parseCsv('sep=\nCasa 1;38.7223;-9.1393\n'); });
  assert.ok(/found: sep=/.test(err.message), err.message);
});

done();
