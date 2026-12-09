'use strict';
// A demand row's keys are read through a fixed list, and a key off that list was ignored without a
// word: `{ lable: 'H1', lat, lon }` answered `200`, `demand.rejected: []` and a plant whose ONTs were
// named "point 1", "point 2" - the caller's label on no node, in no plan and on no splice sheet, while
// every other envelope in the engine (`add-node { lable }`, a budget span, a link option) refuses the
// same slip by name. gh#967. The axes were already named (`latitude`/`longitude`/`lng`), so the label
// and the address were the two fields the near-miss rule never reached.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');
const registry = engine.createRegistry();
const demand = engine.demand;

const HEAD_END = { lat: 51.499, lon: -0.1006 };

test('a misspelt label is rejected by key and suggestion, not dropped', function () {
  const parsed = demand.parseArray([{ lable: 'H1', lat: 51.5, lon: -0.1 }]);
  assert.strictEqual(parsed.points.length, 0, 'the row is not a usable point');
  assert.strictEqual(parsed.rejected.length, 1);
  const reason = parsed.rejected[0].reason;
  // The row, the key as the caller wrote it, and the field it was meant to be.
  assert.strictEqual(parsed.rejected[0].row, 1);
  assert.ok(reason.indexOf('"lable"') !== -1, 'the refusal names the key: ' + reason);
  assert.ok(reason.indexOf('"label"') !== -1, 'the refusal names the field: ' + reason);
});

test('a misspelt address is rejected the same way, and the row still carries the text sent', function () {
  const parsed = demand.parseArray([{ addresss: '12 High St', lat: 51.5, lon: -0.1 }]);
  assert.strictEqual(parsed.points.length, 0);
  assert.ok(/\"addresss\"/.test(parsed.rejected[0].reason), parsed.rejected[0].reason);
  assert.ok(/\"address\"/.test(parsed.rejected[0].reason), parsed.rejected[0].reason);
  // The rejected row quotes what arrived (the label/address refusal beside it already does):
  assert.ok(parsed.rejected[0].text.indexOf('addresss') !== -1, parsed.rejected[0].text);
});

test('the design refuses a demand list whose every row was a misspelt key, by name', function () {
  // The server maps `synthesise`'s "no usable demand points" to a 400, so this is the sentence a
  // caller behind the API reads instead of a 200 with unnamed houses.
  throws(function () {
    engine.design.synthesise([{ lable: 'H1', lat: 51.5, lon: -0.1 }], { headEnd: HEAD_END }, registry);
  }, '"lable"');
});

test('a near miss beside the field it names is the caller\'s own column and still passes', function () {
  // `address2` is one edit from `address`; a row that already carries `address` is not missing it, and
  // every address export that splits the street number off has one of these.
  const parsed = demand.parseArray([{ label: 'H1', address: '12 High St', address2: 'Flat 2', lat: 51.5, lon: -0.1 }]);
  assert.strictEqual(parsed.rejected.length, 0, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points.length, 1);
  assert.strictEqual(parsed.points[0].label, 'H1');
  assert.strictEqual(parsed.points[0].address, '12 High St');
});

test('a key that is no near miss of anything the row reads is still ignored', function () {
  const parsed = demand.parseArray([{ label: 'H1', postcode: 'N1 9GU', lat: 51.5, lon: -0.1 }]);
  assert.strictEqual(parsed.rejected.length, 0, JSON.stringify(parsed.rejected));
  assert.strictEqual(parsed.points[0].label, 'H1');
});

test('the documented spellings still read: label, name, address, lat, lon', function () {
  const named = demand.parseArray([{ name: 'H2', lat: 51.5, lon: -0.1 }]);
  assert.strictEqual(named.points[0].label, 'H2');
  const addressed = demand.parseArray([{ address: '12 High St', lat: 51.5, lon: -0.1 }]);
  assert.strictEqual(addressed.points[0].address, '12 High St');
  const labelled = demand.parseArray([{ label: 'H3', lat: 51.5, lon: -0.1 }]);
  assert.strictEqual(labelled.points[0].label, 'H3');
});

test('a misspelt axis keeps the alias sentence it already had', function () {
  // `latitude`/`lng` are named by the alias guard, whose sentence is about the axis the row carries -
  // not by the row-key rule, which would answer the same body with a different cause.
  const parsed = demand.parseArray([{ label: 'H1', latitude: 51.5, longitude: -0.1 }]);
  assert.strictEqual(parsed.points.length, 0);
  assert.ok(parsed.rejected[0].reason.indexOf('latitude') !== -1, parsed.rejected[0].reason);
  assert.ok(parsed.rejected[0].reason.indexOf('is not a field this model reads') !== -1, parsed.rejected[0].reason);
});

done();
