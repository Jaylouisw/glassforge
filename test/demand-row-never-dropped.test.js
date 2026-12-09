'use strict';
// Every non-blank CSV line is either a point or a rejection - never neither.
//
// `engine/demand.ts` promises it in its header ("coordinates are required and a row without them is
// refused with a message that says what to do about it, rather than being dropped - a design
// silently missing twelve houses is worse than a refusal"), and `parseArray` keeps it for every row
// it cannot read. The CSV path did not: the loop skipped any row whose cells all parsed empty
// (`if (!row.length || row.every(c => c === '')) continue`), and that condition can only fire for a
// line that is *not* blank - blank lines are dropped before the loop - so a stray quote, one
// separator or two quoted empty cells disappeared. Measured on main at 07beddd, with
// `lat,lon\n51.5,-0.1\n"` : `points: 1, rejected: []`. The same malformed-quote family, one
// character longer (`"51.6`), was answered `{ row: 3, reason: 'latitude or longitude is empty' }` -
// two shapes of one mistake, one of them silent (gh#934).
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const demand = engine.demand;

test('a lone quote line is named, not dropped', function () {
  const parsed = demand.prepare('lat,lon\n51.5,-0.1\n"\n');
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.rejected.length, 1, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.rejected[0].row, 3);
  assert.strictEqual(parsed.rejected[0].reason, 'latitude or longitude is empty');
  // The row as the planner reads it, so the refusal points at the line to delete.
  assert.strictEqual(parsed.rejected[0].text, '"');
});

test('a line of one separator is named, not dropped', function () {
  // Two cells, both empty - the shape a spreadsheet writes for a row it only formatted.
  const parsed = demand.prepare('lat,lon\n51.5,-0.1\n,\n');
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.rejected.length, 1, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.rejected[0].row, 3);
  assert.strictEqual(parsed.rejected[0].reason, 'latitude or longitude is empty');
});

test('a line of quoted empty cells is named, not dropped', function () {
  const parsed = demand.prepare('lat,lon\n51.5,-0.1\n"",""\n');
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.rejected.length, 1, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.rejected[0].row, 3);
});

test('the truncated-quote line keeps the sentence it already had', function () {
  // The case the old code did report; the fix must not change which sentence it gets.
  const parsed = demand.prepare('lat,lon\n51.5,-0.1\n"51.6\n');
  assert.strictEqual(parsed.points.length, 1);
  assert.deepStrictEqual(parsed.rejected.map(function (r) { return [r.row, r.reason]; }),
    [[3, 'latitude or longitude is empty']]);
});

test('a genuinely blank line is still blank, and still silent', function () {
  // Blank lines are dropped before the loop by design: they are not rows. Two of them around one
  // good row keep `points: 1, rejected: []`, and the row keeps the line number it sits on.
  const parsed = demand.parseCsv('lat,lon\n\n51.5,-0.1\n\n');
  assert.strictEqual(parsed.points.length, 1);
  assert.deepStrictEqual(parsed.rejected, []);
  assert.strictEqual(parsed.points[0].row, 3);
});

test('a trailing empty cell on a good row is still tolerated', function () {
  // The comma a spreadsheet leaves at the end of a data row carries nothing; it is not a row.
  const parsed = demand.prepare('lat,lon,name\n51.5,-0.1,\n');
  assert.strictEqual(parsed.points.length, 1);
  assert.deepStrictEqual(parsed.rejected, []);
});

done();
