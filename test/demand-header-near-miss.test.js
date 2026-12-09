'use strict';
// A CSV header is read through the same alias lists as a demand row's keys, and a column off that
// list was ignored without a sentence: `lable,lat,lon` answered `points: [{ label: null }]`,
// `rejected: []`, and a design whose ONTs were named "point 1", "point 2" - the file's label on no
// node, in no plan and on no splice sheet. gh#967 refused the misspelt key of an *array* row by name
// ("a misspelt label leaves every house named \"point 1\""); the CSV header is the same slip one door
// over, and the same harm, so it gets the same rule. A column that is no near miss of anything the
// importer reads (`note`, `postcode`) is still the caller's own and still passes.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');
const demand = engine.demand;
const registry = engine.createRegistry();

const HEAD_END = { lat: 51.499, lon: -0.1006 };

test('a header spelling "lable" is refused by the column and the word it meant', function () {
  // The point would parse: `lat`/`lon` are named, so nothing else in the file is at fault.
  throws(function () { demand.parseCsv('lable,lat,lon\nH1,51.5,-0.1\n'); }, '"lable"');
  throws(function () { demand.parseCsv('lable,lat,lon\nH1,51.5,-0.1\n'); }, '"label"');
});

test('a header spelling "addres" is refused the same way', function () {
  throws(function () { demand.parseCsv('label,lat,lon,addres\nH1,51.5,-0.1,12 High St\n'); }, '"addres"');
  throws(function () { demand.parseCsv('label,lat,lon,addres\nH1,51.5,-0.1,12 High St\n'); }, '"address"');
});

test('the refusal says what the silence costs, so the column is renameable', function () {
  let message = null;
  try { demand.parseCsv('lable,lat,lon\nH1,51.5,-0.1\n'); } catch (err) { message = err.message; }
  assert.ok(message, 'the header is refused');
  assert.ok(message.indexOf('point 1') !== -1, 'names the ONT the plan would draw: ' + message);
});

test('the documented spellings still read the label and the address', function () {
  for (const header of ['label', 'name', 'id', 'ref', 'house', 'premise']) {
    const parsed = demand.parseCsv(header + ',lat,lon\nH1,51.5,-0.1\n');
    assert.strictEqual(parsed.points.length, 1, header);
    assert.strictEqual(parsed.points[0].label, 'H1', header);
  }
  const addressed = demand.parseCsv('label,address,lat,lon\nH1,12 High St,51.5,-0.1\n');
  assert.strictEqual(addressed.points[0].address, '12 High St');
});

test('a column that is no near miss of anything the importer reads is still ignored', function () {
  const parsed = demand.parseCsv('label,lat,lon,note,postcode\nH1,51.5,-0.1,phase 1,N1 9GU\n');
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].label, 'H1');
});

test('a near miss beside the field it names is the caller\'s own column and still passes', function () {
  // `address2` is one edit from `address`; a file that already names `address` is not missing it,
  // and every export that splits the flat off has one of these.
  const parsed = demand.parseCsv('label,address,address2,lat,lon\nH1,12 High St,Flat 2,51.5,-0.1\n');
  assert.strictEqual(parsed.points.length, 1, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points[0].address, '12 High St');
});

test('the design refuses a CSV with the misspelt header, so the report never names "point 1"', function () {
  // The server maps a throw from the importer to a 400, so this is what a caller behind the API
  // reads instead of a design of unnamed houses.
  throws(function () {
    engine.design.synthesise('lable,lat,lon\nH1,51.5,-0.1\nH2,51.5005,-0.0998\n', { headEnd: HEAD_END }, registry);
  }, '"lable"');
});

done();
