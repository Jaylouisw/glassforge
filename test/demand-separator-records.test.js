'use strict';
// A quoted field that spans lines is one field whatever the separator is.
//
// `splitRow` honours any one-character delimiter (`assertDelimiter`: "Any one character works") and
// RFC 4180 lets a quoted field hold a line break, so the two have to agree about where a field
// starts. The record splitter did not: it only opened a quote after `,`, `;` or a tab - the three
// separators its author had in mind - and treated a quote after any other separator as text. On a
// `|`-delimited survey (a `sep=|` directive is supported, and the importer's own refusal suggests
// the character) `Unit 4|"12 High St\nFlat 2"|51.5|-0.1` was cut at the address's line break:
// measured before the fix, that row came back as two `rejected` rows reading "latitude or longitude
// is empty" and the house was lost, while the same file written with `;` placed it.
//
// The comment filter read the same three characters, so a pipe file's `#12 Calle 3|51.5|-0.1` - the
// street-number label the comma file already keeps - carried no comma, looked like a comment, and
// disappeared with no `rejected` entry: the silent one-house-short answer, one separator over.
const { test, assert, done } = require('./harness');
const demand = require('../engine/demand');

test('a `|` file keeps a quoted address that spans lines as one point', function () {
  // Line 1 is the directive, line 2 the header, line 3 the address's first line; its break sits
  // inside the record, so the second house starts on line 5 (2 + the record's own newline).
  const csv = 'sep=|\n' +
    'label|address|lat|lon\n' +
    'Unit 4|"12 High St\nUnit 4"|51.5|-0.1\n' +
    'Unit 5|7 Low Rd|51.6|-0.2\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.meta.delimiter, '|');
  assert.strictEqual(parsed.points.length, 2, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.rejected.length, 0,
    'the tail of the split address used to be rejected as a row: ' + JSON.stringify(parsed.rejected));
  // The break is folded to a space, the rule `splitRow` keeps for every delimiter: a field becomes a
  // node name and a line of the printed plan, neither of which carries a newline into its table.
  assert.strictEqual(parsed.points[0].address, '12 High St Unit 4');
  assert.strictEqual(parsed.points[0].row, 3);
  assert.strictEqual(parsed.points[1].row, 5, 'the embedded newline still counts as a line of the file');
});

test('a pipe survey with no directive is read with its own separator', function () {
  // The sniffer knew `,`, `;` and a tab, so this header was refused for naming no axis even though
  // it names both - the refusal printed the very row it claimed was unreadable.
  const csv = 'label|address|lat|lon\nUnit 4|"12 High St\nUnit 4"|51.5|-0.1\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.meta.delimiter, '|');
  assert.deepStrictEqual(parsed.meta.header, ['label', 'address', 'lat', 'lon']);
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points[0].address, '12 High St Unit 4');
});

test('a caller-chosen separator that is not one of the sniffer\'s still spans lines', function () {
  // `x` is a separator `assertDelimiter` accepts ("even `x`"), so the record splitter has to accept
  // it too: the field after the first `x` is a field start, whatever the character is.
  const csv = 'labelxaddressxlatxlon\nUnit 4x"12 High\nSt"x51.5x-0.1\n';
  const parsed = demand.parseCsv(csv, { delimiter: 'x' });
  assert.strictEqual(parsed.meta.delimiter, 'x');
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points[0].address, '12 High St');
});

test('a `#` label in a pipe file is a row, not a comment', function () {
  const csv = 'sep=|\nlabel|lat|lon\n#12 Calle 3|51.5|-0.1\nUnit 5|51.6|-0.2\n';
  const parsed = demand.parseCsv(csv);
  assert.deepStrictEqual(parsed.points.map(function (p) { return p.label; }), ['#12 Calle 3', 'Unit 5']);
  assert.strictEqual(parsed.rejected.length, 0, 'a placed row is not a rejection either');
});

test('a bare `#` sentence stays a comment in a pipe file', function () {
  const csv = 'sep=|\nlabel|lat|lon\n# survey notes\nCasa|51.5|-0.1\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].label, 'Casa');
});

test('a comma header still keeps the comma on a tie, and a pipe inside a quoted cell is text', function () {
  // The guard for adding `|` to the sniffer: 3 commas against 1 pipe, and the pipe sits inside
  // quotes anyway - `sniffDelimiter` skips quoted cells, so only the commas are counted.
  const parsed = demand.parseCsv('label,address,lat,lon\nH1,"A|B",51.5,-0.1\n');
  assert.strictEqual(parsed.meta.delimiter, ',');
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].address, 'A|B');
});

test('an unterminated quote still falls back to the line-by-line reading', function () {
  // `splitRecords` returns `null` when the quotes never balance, whatever the separator is; the
  // caller then reads the file one line at a time rather than swallowing every later row.
  const csv = 'sep=|\nlabel|lat|lon\n"Stray|51.5|-0.1\nSecond|51.5004|-0.1002\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed.points));
  assert.strictEqual(parsed.points[0].label, 'Second');
  assert.strictEqual(parsed.rejected.length, 1, JSON.stringify(parsed.rejected));
});

done();
