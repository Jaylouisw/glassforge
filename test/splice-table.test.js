'use strict';
// docs/OPTICAL.md's splice table is the only page a reader consults for a joint's figure, and it has
// grown out from under the catalogue once already: both Fibrlok rows landed in #846 with the table
// still listing the three generic joints, so the one page that explains what a splice costs did not
// name either part a hand-spliced plant can buy. The engine never reads the doc, so the only witness
// was a reader comparing two pages by eye (the same failure test/parts-doc-examples.test.js exists
// for). This suite holds the table to the catalogue in both directions: every `parts/splice/*.json`
// model has a row, and every row carries that part's own `lossDb` and `maxLossDb`.
const fs = require('fs');
const path = require('path');
const { test, assert, done } = require('./harness');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'OPTICAL.md'), 'utf8');

// A three-cell row: | `model` | 0.10 dB | 0.15 dB |  The connector table below it is five cells
// (`| `sc-apc` | SC/APC | grade C | 0.30 dB | 0.50 dB |`), so it cannot match this shape.
function spliceTable() {
  const section = /## Splice and connector loss\r?\n([\s\S]*?)\r?\n## /.exec(doc);
  assert.ok(section, 'docs/OPTICAL.md has a "## Splice and connector loss" section');
  const rows = [];
  const re = /^\|\s*`([a-z0-9-]+)`\s*\|\s*([\d.]+)\s*dB\s*\|\s*([\d.]+)\s*dB\s*\|\s*$/gm;
  let m;
  while ((m = re.exec(section[1])) !== null) {
    rows.push({ model: m[1], lossDb: Number(m[2]), maxLossDb: Number(m[3]) });
  }
  return rows;
}

test('the splice table names every splice model the catalogue holds', function () {
  const named = spliceTable().map(function (r) { return r.model; });
  const held = registry.all('splice').map(function (p) { return p.model; });
  for (const model of held) {
    assert.ok(named.indexOf(model) !== -1,
      'docs/OPTICAL.md lists no splice row for ' + model +
      ' (the catalogue holds ' + held.length + ': ' + held.join(', ') + ')');
  }
  for (const model of named) {
    assert.ok(held.indexOf(model) !== -1,
      'docs/OPTICAL.md names ' + model + ', which is not a part in parts/splice/');
  }
});

test('every splice row carries the figure the engine charges', function () {
  const rows = spliceTable();
  assert.ok(rows.length > 0, 'the table parses into rows');
  for (const row of rows) {
    const part = registry.get('splice', row.model);
    assert.strictEqual(row.lossDb, part.lossDb,
      row.model + ': the table says ' + row.lossDb + ' dB, the part charges ' + part.lossDb);
    assert.strictEqual(row.maxLossDb, part.maxLossDb,
      row.model + ': the table says ' + row.maxLossDb + ' dB, the part holds ' + part.maxLossDb);
  }
});

test('no splice model is listed twice', function () {
  const named = spliceTable().map(function (r) { return r.model; });
  assert.strictEqual(new Set(named).size, named.length, 'the table repeats a model: ' + named.join(', '));
});

done();
