'use strict';
// One grammar for a strand figure, in the engine and in the browser.
//
// A project written by hand or by another tool can hold strands: ["0x10"]. engine/network.js reads
// every text figure through engine/decimal.ts, so to the ledger "0x10" is not a strand number at
// all: zero strands used, validate refuses it by name, and the printed schedule draws no row. The
// Splice tab and engine/fiber.js read the same entry with Number() instead - the one three-syntax
// leniency gh#759/#840/#848 removed from every other reader - so the tab drew strand 16, T02-F04
// brown, and fiber.plan("0x10") built a 16-strand plan, on a plant whose paper schedule says the
// strand does not exist.
//
// fibre.ts is a script served verbatim at /fiber.js and web/splice.js is another, so neither can
// import engine/decimal.ts. The grammar therefore appears as text in both - and this suite pins
// each reader to decimal.decimalLiteral spelling by spelling, so a change to the grammar in one
// place that is not made in the others fails here rather than on a splice sheet in a manhole.
const { test, assert, throws, done } = require('./harness');
const decimal = require('../engine/decimal');
const fiber = require('../engine/fiber');
const splice = require('../web/splice');
const engine = require('../engine');

// Every spelling that reaches these readers in practice: a CSV/JSON cell, a hand edit, a URL query.
// A decimal literal reads; a radix spelling does not. "1e1" is ten because it IS a decimal literal,
// not because Number() says so - the distinction is the whole issue.
const SPELLINGS = [
  ['7', 7],
  [' 7 ', 7],
  ['7.0', 7],
  ['+7', 7],
  ['1e1', 10],
  ['0x10', null],
  ['0X10', null],
  ['0b1010', null],
  ['0o17', null],
  ['', null],
  ['  ', null],
  ['x', null],
  ['1e400', null],  // a decimal literal that overflows a double is not a figure
  ['7,0', null],
  ['1.5', 1.5]      // a literal, but not a strand number - each reader refuses it below
];

test('fiber.strandIndex reads exactly the grammar of engine/decimal.ts', function () {
  for (const [text, literal] of SPELLINGS) {
    assert.strictEqual(decimal.decimalLiteral(text), literal,
      'engine/decimal.ts changed its reading of ' + JSON.stringify(text));
    const want = Number.isInteger(literal) && literal >= 1 ? literal : null;
    assert.strictEqual(fiber.strandIndex(text), want,
      'fiber.strandIndex read ' + JSON.stringify(text) + ' as ' + fiber.strandIndex(text) +
      ', the ledger wants ' + want);
  }
});

test('GFSplice.strandIndex agrees with the ledger, spelling by spelling', function () {
  for (const [text, literal] of SPELLINGS) {
    const want = Number.isInteger(literal) && literal >= 1 ? literal : null;
    assert.strictEqual(splice.strandIndex(text), want,
      'the tab read ' + JSON.stringify(text) + ' as ' + splice.strandIndex(text) +
      ', the ledger wants ' + want);
  }
  // The spellings this surface always accepted still read, and a number that is not a strand does
  // not become one.
  assert.strictEqual(splice.strandIndex(7), 7);
  assert.strictEqual(splice.strandIndex(0), null);
  assert.strictEqual(splice.strandIndex(1.5), null);
  assert.strictEqual(splice.strandIndex(null), null);
  assert.strictEqual(splice.strandIndex({}), null);
});

test('the address readers refuse a radix spelling by the value that arrived', function () {
  // Number("0x10") is 16: every one of these used to answer a tray on a strand nobody wrote. The
  // refusal names the text the caller passed, not the integer Number() made of it, so a user can
  // find the cell to fix.
  throws(function () { fiber.colorFor('0x10'); }, '0x10', 'colorFor');
  throws(function () { fiber.addressFor('0x10'); }, '0x10', 'addressFor');
  throws(function () { fiber.bundleAddressFor('0x10', 12, 1); }, '0x10', 'bundleAddressFor');
  throws(function () { fiber.tubeCount('0x10'); }, '0x10', 'tubeCount');
  throws(function () { fiber.plan('0x10'); }, '0x10', 'plan');
  throws(function () { fiber.addressFor('0b1010'); }, '0b1010', 'addressFor');
});

test('fiber still reads the decimal spellings a planner writes', function () {
  // 1e1 is ten: a decimal literal. Position 10 is violet (the tenth TIA-598 colour).
  assert.strictEqual(fiber.colorFor('1e1').name, 'violet');
  assert.strictEqual(fiber.addressFor('1e1').index, 10);
  assert.strictEqual(fiber.addressFor('1e1').label, 'T01-F10');
  assert.strictEqual(fiber.addressFor(' 7 ').index, 7);
  assert.strictEqual(fiber.addressFor('+7').index, 7);
  assert.strictEqual(fiber.addressFor('7.0').index, 7);
  assert.strictEqual(fiber.bundleAddressFor('1e1', 12, 1).label, 'T01-F10');
  assert.strictEqual(fiber.tubeCount('1e1'), 1);        // ceil(10 / 12)
  assert.strictEqual(fiber.plan('1e1').length, 10);
  // parseAddress already refused the radix spelling, and still does: the readers now agree.
  assert.strictEqual(fiber.parseAddress('0x10'), null);
});

test('the tab and the printed ledger skip the same entry from one plant', function () {
  const plant = {
    nodes: [
      { id: 'o', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'c', type: 'closure', model: 'nap-8', lat: 51.5005, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: 'o', to: 'c', cable: 'g652d-loose-12', lengthM: 100, strands: ['0x10', 3] }]
  };
  const registry = engine.createRegistry();
  const ledger = engine.network.strandLedger(plant, registry).rows[0];
  assert.deepStrictEqual(ledger.invalid, ['0x10'], 'the ledger stopped naming the radix entry');
  assert.strictEqual(ledger.used, 1);

  const tab = splice.thread(plant.spans, registry.all('cable'));
  assert.deepStrictEqual(tab.rows.map(function (r) { return r.index; }), [3],
    'the tab drew a strand the ledger says does not exist: ' + JSON.stringify(tab.rows));
  assert.strictEqual(tab.skipped, 1);

  const sheet = engine.network.spliceTable(plant, registry).points[0].rows;
  assert.deepStrictEqual(sheet.map(function (r) { return r.strand; }), [3]);
});

done();
