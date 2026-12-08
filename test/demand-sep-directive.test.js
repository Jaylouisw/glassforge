'use strict';
// Excel writes a `sep=<char>` directive line above the header when a file's list separator is not the
// reader's default - the European `sep=;` a semicolon survey arrives with. The importer read that line
// as the header and refused a file whose second line names both axes:
//
//   the CSV needs a header naming a latitude and a longitude column ... - found: sep= |
//
// A refusal that prints the line it just insisted was a header sends the planner looking for a fault
// the file does not have. The directive is the spreadsheet's metadata for the *reader* (it names the
// separator, never a column), so it is read as the delimiter and dropped, and the header below it is
// the header. A line that merely begins like one (`sep=;extra`) is still a line, and still refused by
// what it says.
const { test, assert, done } = require('./harness');
const demand = require('../engine/demand');

test('a `sep=;` directive is the separator, not the header', function () {
  const csv = 'sep=;\nname;lat;lon\nCasa 1;51.5000;-0.1200\nCasa 2;51.5100;-0.1300\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.meta.delimiter, ';', 'the directive names the separator the header is written in');
  assert.deepStrictEqual(parsed.meta.header, ['name', 'lat', 'lon'], 'the header is the line below it');
  assert.strictEqual(parsed.points.length, 2, 'both houses are placed: ' + JSON.stringify(parsed.rejected));
  // `row` is the 1-based line of the file (docs/API.md), and the directive is line 1: the header is
  // line 2 and the first house line 3, so dropping the directive must not renumber the rows.
  assert.strictEqual(parsed.points[0].row, 3, 'a row is the file line it sits on, directive included');
});

test('a directive whose separator the header would have sniffed anyway changes nothing', function () {
  const csv = 'sep=,\nname,lat,lon\nCasa 1,51.5,-0.12\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.meta.delimiter, ',');
  assert.deepStrictEqual(parsed.meta.header, ['name', 'lat', 'lon']);
  assert.strictEqual(parsed.points.length, 1);
});

test('the caller\'s explicit delimiter wins and the directive line is still metadata', function () {
  const csv = 'sep=;\nname,lat,lon\nCasa 1,51.5,-0.12\n';
  const parsed = demand.parseCsv(csv, { delimiter: ',' });
  assert.strictEqual(parsed.meta.delimiter, ',', 'an explicit option is the caller instructing the parser');
  assert.strictEqual(parsed.points.length, 1,
    'the directive line was dropped, not read as a one-column header: ' + JSON.stringify(parsed.rejected));
});

test('a tab directive survives the trim that strips its separator as whitespace', function () {
  // A tab is whitespace, so a line trimmed before the directive is read becomes `sep=` and no
  // tab-delimited export could declare itself. The directive is read from the untrimmed record.
  const tab = String.fromCharCode(9);
  const csv = 'sep=' + tab + '\n' + ['name', 'lat', 'lon'].join(tab) + '\n' +
    ['Casa 1', '51.5', '-0.12'].join(tab) + '\n';
  const parsed = demand.parseCsv(csv);
  assert.strictEqual(parsed.meta.delimiter, 'tab', 'the directive names a tab, and the answer says so');
  assert.deepStrictEqual(parsed.meta.header, ['name', 'lat', 'lon']);
  assert.strictEqual(parsed.points.length, 1);
});

test('a directive with nothing under it is refused by the directive it carries', function () {
  let message = '';
  try { demand.parseCsv('sep=;\n'); } catch (err) { message = err.message; }
  assert.ok(/sep=;/.test(message), 'names the line that is there: ' + JSON.stringify(message));
  assert.ok(/header or rows/.test(message), 'says what the file lacks: ' + JSON.stringify(message));
});

test('a line that only starts like a directive is still a header, refused by what it says', function () {
  let message = '';
  try { demand.parseCsv('sep=;extra\n1;51.5;-0.12\n'); } catch (err) { message = err.message; }
  assert.ok(/found: sep= \| extra/.test(message), 'the line is read as the row it is: ' + JSON.stringify(message));
});

done();
