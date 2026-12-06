'use strict';
// A refused demand row quotes the row as text - on both input paths.
//
// The payload is `{ row, reason, text }` (`docs/API.md`), and `text` is the row as the planner reads
// it so the refusal can be traced back to the line that is wrong. The CSV path always wrote the raw
// line (folded to one line, sliced to 120 chars). The JSON path wrote whatever cell it happened to
// reach: a row carrying `{ label: 5 }` and no coordinate was refused with `"text": 5`, and one
// addressed by an object wrote the object itself into a field a client prints - the payload said
// text and the answer carried `[object Object]`. Measured on `main` at b77f289:
//
//   prepare([{ lat: '', lon: -0.1, label: 5, address: { line1: '12 High St' } }, <one good row>])
//     .rejected[0]  ->  { row: 1, reason: 'latitude or longitude is empty', text: 5 }
//
// The typing of the module (engine/demand.ts) refused `text: row.address || row.label || ''` for the
// same reason: a refusal's `text` is text. A string is itself; anything else is the JSON the refusal
// can quote, which is the reading `textField` already gives `label` and `address` one branch below.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const GOOD = { lat: 51.5, lon: -0.1, label: 'ok' };

test('a numeric label on a refused row is its decimal text, not a number', function () {
  const parsed = engine.demand.prepare([
    { lat: '', lon: -0.1, label: 5 },
    GOOD
  ]);
  assert.strictEqual(parsed.rejected.length, 1);
  // `5` is the cell a spreadsheet would have written, and it is what `textField` names a row by.
  assert.strictEqual(parsed.rejected[0].text, '5');
  assert.strictEqual(typeof parsed.rejected[0].text, 'string');
});

test('an object address on a refused row is quoted as JSON, never the object itself', function () {
  const parsed = engine.demand.prepare([
    { lat: '', lon: -0.1, address: { line1: '12 High St' } },
    GOOD
  ]);
  assert.strictEqual(parsed.rejected.length, 1);
  assert.strictEqual(typeof parsed.rejected[0].text, 'string');
  // The value survives in the quote, so a planner can still find the row.
  assert.ok(parsed.rejected[0].text.indexOf('12 High St') !== -1, parsed.rejected[0].text);
  assert.strictEqual(parsed.rejected[0].text, '{"line1":"12 High St"}');
});

test('every rejected row on either path carries a string text', function () {
  // One row per refusal the JSON path can give, plus the CSV path's own shape.
  const rows = [
    { lat: '', lon: -0.1, label: 5 },
    { lat: 'x', lon: -0.1, label: 5 },
    { lat: 91, lon: -0.1, label: 5 },
    { lat: '', lon: -0.1, address: { a: 1 } },
    GOOD
  ];
  engine.demand.prepare(rows).rejected.forEach(function (row, i) {
    assert.strictEqual(typeof row.text, 'string', 'JSON row ' + (i + 1) + ': ' + JSON.stringify(row.text));
  });
  const csv = engine.demand.prepare('label,lat,lon\n5,,\nok,51.5,-0.1\n');
  assert.strictEqual(csv.rejected.length, 1);
  assert.strictEqual(typeof csv.rejected[0].text, 'string');
});

test('a CSV refusal still quotes the raw line, unsliced while it is short', function () {
  // The CSV path is the one that was already right: the fix must not reformat it. `#12 Calle 3` is the
  // label column, written the way a street writes an address (the `#` filter that used to eat it is
  // `demand-hash-label`).
  const csv = engine.demand.prepare('# note\nlabel,lat,lon\n#12 Calle 3,,\nok,51.5,-0.1\n');
  assert.strictEqual(csv.rejected.length, 1);
  assert.strictEqual(csv.rejected[0].text, '#12 Calle 3,,');
  // The row number is its line in the file, header and comment included (demand-row-lines).
  assert.strictEqual(csv.rejected[0].row, 3);
});

done();
