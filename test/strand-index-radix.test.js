'use strict';
// A strand index is a decimal figure, not whatever `Number()` makes of the text.
//
// `spans[].strands` is the strand indices a span carries, and a hand-edited project writes them as
// often as a builder does. The ledger reads text that is a whole number as the strand it spells
// (`'7'`), and it converted that text with `Number()` - the conversion that reads three syntaxes a
// planner never writes: `Number('0x7')` is 7, `Number('0o7')` is 7 and `Number('0b11')` is 3. So a
// strand list of `["0x7"]` was counted as one strand in use, addressed by the splice sheet as
// `T01-F07`, and answered `validate` clean: a fibre nobody wrote on a real tray.
//
// The decimal grammar already exists once, in `engine/decimal.ts` (`decimalLiteral`), because three
// other readers had this same leniency - a CSV cell (gh#759), a KML tuple (gh#848) and a split
// ratio (gh#840). This is the fourth reader, held to the same grammar rather than given a copy.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** OLT - closure - ONT, where the feeder span carries `strands`. */
function plant(strands) {
  return {
    id: 'p1',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'closure', model: 'mufa-inline-24', lat: 51.5005, lon: -0.1 },
      { id: 'n3', type: 'ont', model: 'gpon-ont-4ge', lat: 51.501, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 300, strands: strands },
      { id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 40, strands: [1] }
    ]
  };
}

test('a radix spelling is not a strand number', function () {
  // 0x7 / 0o7 / 0b11 are 7, 7 and 3 to `Number()`, and none of them is a figure a planner writes.
  [['0x7', '7'], ['0o7', '7'], ['0b11', '3']].forEach(function (pair) {
    const raw = pair[0];
    const row = engine.network.strandLedger(plant([raw]), registry).rows[0];
    assert.strictEqual(row.used, 0, raw + ' is not strand ' + pair[1]);
    assert.strictEqual(row.spare, 12, 'all twelve strands of the 12-fibre cable are spare');
    assert.deepStrictEqual(row.invalid, [raw], 'the entry is reported as itself');
    assert.strictEqual(row.error, 'span "s1" lists "' + raw + '", which is not a strand number');
    assert.strictEqual(row.overbooked, false, 'a value that is not a strand is not one strand of the cable');
  });
});

test('the splice sheet does not address a strand the file cannot spell', function () {
  // The sheet used to print T01-F07 for "0x7" - a tray the plan never assigned. It skips the entry
  // instead, exactly as it skips 'x', 0 and 1.5.
  const table = engine.network.spliceTable(plant(['0x7']), registry);
  const feeder = (table.points[0] || { rows: [] }).rows.filter(function (r) { return r.span === 's1'; });
  assert.deepStrictEqual(feeder, [], 'no row for a strand the file did not name in decimal');
});

test('the save gate quotes the ledger, as it does for every other bad entry', function () {
  const p = plant(['0x7']);
  const result = engine.network.validate(p, registry);
  assert.strictEqual(result.ok, false, 'a project with a phantom strand is not valid');
  assert.deepStrictEqual(result.errors,
    ['span "s1" lists "0x7", which is not a strand number'], 'one sentence, the ledger\'s own');
});

test('a real strand beside the radix spelling still counts, once', function () {
  // ["0x7", 7] used to read as one strand (Number('0x7') === 7, deduped) and no error at all.
  const row = engine.network.strandLedger(plant(['0x7', 7]), registry).rows[0];
  assert.strictEqual(row.used, 1, 'strand 7 is the one strand it names');
  assert.deepStrictEqual(row.invalid, ['0x7'], 'the spelling that is not a figure is named');
  assert.strictEqual(row.overbooked, false);
});

test('the decimal spellings still read as the strand they spell', function () {
  // Text that is a whole number is the index it spells - the promise the ledger has always made.
  // The grammar is `decimalLiteral`'s: sign, digits, an optional fraction, an optional exponent.
  const cases = [['7', 7, 'T01-F07'], [' 7 ', 7, 'T01-F07'], ['7.0', 7, 'T01-F07'],
    ['+7', 7, 'T01-F07'], ['1e1', 10, 'T01-F10']];
  cases.forEach(function (c) {
    const p = plant([c[0]]);
    const row = engine.network.strandLedger(p, registry).rows[0];
    assert.strictEqual(row.used, 1, JSON.stringify(c[0]) + ' is strand ' + c[1]);
    assert.deepStrictEqual(row.invalid, [], JSON.stringify(c[0]));
    const feeder = engine.network.spliceTable(p, registry).points[0].rows
      .filter(function (r) { return r.span === 's1'; });
    assert.strictEqual(feeder.length, 1, 'one row for one strand');
    assert.strictEqual(feeder[0].address, c[2], 'the sheet addresses the strand it spells');
  });
});

done();
