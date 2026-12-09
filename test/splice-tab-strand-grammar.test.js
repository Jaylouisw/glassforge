'use strict';
// A strand figure is read through the engine's one decimal grammar, in the browser readers too.
//
// `web/splice.js` converted a numeric string with `Number()` while its comment claimed it agreed with
// `network.strandIndexOf`. It did not: `Number('0x10')` is 16, and `strandIndexOf` reads
// `decimal.decimalLiteral` (gh#759 demand CSV, gh#840 splitter ratio, gh#848 KML), so the ledger and
// `validate` called a stored `strands: ["0x10"]` "not a strand number" while the Splice tab drew
// strand 16 - one plant scheduling two fibres, on paper and on screen (gh#926).
//
// `engine/fiber.ts` had the same reader: `addressFor('0x10')` was strand 16 and `colorFor('0b1010')`
// was violet, while `parseAddress('0x10')` in the same module answered null. Both browser readers are
// now held to `decimal.decimalLiteral` spelling by spelling, so a change to either grammar fails here
// instead of drifting - the arrangement `test/ui-head-end-coordinate.test.js` uses for `web/app.js`.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');
const decimal = require('../engine/decimal');
const fiber = require('../engine/fiber');
const splice = require('../web/splice');

const registry = engine.createRegistry();

// Spellings a planner writes, spellings a spreadsheet writes, and the three radix spellings a
// `Number()` reader invents an integer for.
const SPELLINGS = ['1', '7', ' 7 ', '+7', '07', '7.', '8.0', '1e1', '1E1', '0x10', '0X10',
  '0b1010', '0o10', '1e400', '', '   ', '1,5', 'abc', '+', '-3', '0'];

/** The figure the engine grammar reads, or null - and whether it names a strand at all. */
function engineReads(text) {
  const n = decimal.decimalLiteral(text);
  if (n === null || !Number.isInteger(n) || n < 1) return null;
  return n;
}

test('the tab reads a strand spelling exactly as engine/decimal.ts does', function () {
  for (const text of SPELLINGS) {
    const expected = engineReads(text);
    assert.strictEqual(splice.strandIndex(text), expected,
      JSON.stringify(text) + ' should read as ' + expected + ', the engine grammar answer');
  }
});

test('the colour table reads a strand position the same way, and refuses the rest', function () {
  for (const text of SPELLINGS) {
    const expected = engineReads(text);
    if (expected === null) {
      throws(function () { fiber.colorFor(text); }, 'positive integer', JSON.stringify(text));
      throws(function () { fiber.addressFor(text); }, 'positive integer', JSON.stringify(text));
      throws(function () { fiber.bundleAddressFor(text, 24, 1); }, 'positive integer', JSON.stringify(text));
      continue;
    }
    // The same address the decimal figure names - not merely some address.
    assert.deepStrictEqual(fiber.colorFor(text), fiber.colorFor(expected), JSON.stringify(text));
    assert.strictEqual(fiber.addressFor(text).index, expected, JSON.stringify(text));
    assert.strictEqual(fiber.bundleAddressFor(text, 24, 1).index, expected, JSON.stringify(text));
  }
});

test('a radix spelling addresses no tube and plans no cable', function () {
  throws(function () { fiber.tubeCount('0x0c'); }, 'fiberCount', 'a hex fibre count');
  throws(function () { fiber.plan('0x0c'); }, 'fiberCount', 'a hex fibre count');
  throws(function () { fiber.addressFor(1, { fibersPerTube: '0x0c' }); }, 'fibersPerTube', 'a hex tube size');
  // A decimal literal is still a figure: an exponent reads, and 1e1 is ten strands.
  assert.strictEqual(fiber.tubeCount('1e1'), 1);
  assert.strictEqual(fiber.plan('1e1').length, 10);
});

test('the tab and the ledger agree about a radix entry - the defect gh#926 was filed for', function () {
  const cable = registry.get('cable', 'g652d-loose-24');
  const spans = [{ id: 'sp', cable: 'g652d-loose-24', strands: ['0x10'] }];
  const plant = {
    nodes: [
      { id: 'o', type: 'olt', model: 'calix-e9-2-gp1611-bplus-32' },
      { id: 'h', type: 'ont', model: 'calix-803g' }
    ],
    spans: [{
      id: 'sp', from: 'o', to: 'h', cable: 'g652d-loose-24', lengthM: 100, purpose: 'drop',
      strands: ['0x10']
    }]
  };
  // The ledger's answer, which the tab now shares: not a strand number, nothing in use.
  const ledger = engine.network.strandLedger(plant, registry);
  assert.strictEqual(ledger.rows[0].used, 0, 'the ledger uses no strand');
  assert.deepStrictEqual(ledger.rows[0].invalid, ['0x10'], 'the ledger names the entry invalid');
  const validation = engine.network.validate(plant, registry);
  assert.ok(validation.errors.some(function (e) { return e.indexOf('not a strand number') !== -1; }),
    validation.errors.join('; '));
  // And the tab: before gh#926 this was one row reading strand 16, T02-F04.
  const tab = splice.thread(spans, [cable]);
  assert.deepStrictEqual(tab.rows, [], 'the tab draws no row for an entry the ledger refuses');
  assert.strictEqual(tab.skipped, 1, 'the tab skips it, as it skips any non-strand');
});

test('a decimal literal entry is still drawn, at the index the ledger counts', function () {
  const cable = registry.get('cable', 'g652d-loose-24');
  const tab = splice.thread([{ id: 'sp', cable: 'g652d-loose-24', strands: ['1e1'] }], [cable]);
  assert.strictEqual(tab.rows.length, 1);
  assert.strictEqual(tab.rows[0].index, 10, '1e1 is the decimal ten, not an invented strand');
  assert.strictEqual(tab.rows[0].label, 'T01-F10');
  const plant = {
    nodes: [
      { id: 'o', type: 'olt', model: 'calix-e9-2-gp1611-bplus-32' },
      { id: 'h', type: 'ont', model: 'calix-803g' }
    ],
    spans: [{
      id: 'sp', from: 'o', to: 'h', cable: 'g652d-loose-24', lengthM: 100, purpose: 'drop',
      strands: ['1e1']
    }]
  };
  assert.strictEqual(engine.network.strandLedger(plant, registry).rows[0].used, 1,
    'the ledger counts the same one strand');
});

done();
