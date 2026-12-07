'use strict';
// The cable calculation's refusal must render the value the caller sent in the shape they sent it.
//
// `engine/network.js` and `engine/project.js` settled this rule for a span: a value is shown as the
// JSON that carried it (`"51.5"` is text, `51.5` is a number), and an absent field is named as
// required rather than rendered `undefined` (`test/span-refusal-shows-value.test.js`). `cableToBuy`
// is the same kind of writer - its answer is a purchase order - and it was the last one printing the
// value with `String()`. Measured on `main` at cdc2138:
//
//   { routeM: 100, overlengthPct: "3" }  -> "overlengthPct must be a non-negative number, got 3"
//   { routeM: 100, splices: "2" }        -> "splices must be a number or an array"
//   { routeM: "300" }                    -> "routeM is required and must be a non-negative number"
//
// The first sentence is about the number 3, which the field accepts; the caller's fault is the
// quotes and the sentence cannot show them. The second names no value at all. The third calls a field
// the caller did send missing. The renderer already exists (`network.showValue`), and `billOfMaterials`
// already uses it for a bundles count, so one span is not described two ways by two readers.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const length = engine.length;
const registry = engine.createRegistry();

test('a percentage sent as text is quoted back as the text it was', function () {
  // "3" is what a form posts; 3 is what a script posts. The number 3 is valid, so a sentence that
  // renders it bare describes a value the endpoint would have accepted.
  const err = throws(function () { length.cableToBuy({ routeM: 100, overlengthPct: '3' }); }, 'overlengthPct');
  assert.ok(err.message.indexOf('got "3"') !== -1, err.message);
});

test('a number is shown as a number, not as a quoted string', function () {
  const err = throws(function () { length.cableToBuy({ routeM: 100, overlengthPct: -10 }); }, 'overlengthPct');
  assert.ok(err.message.indexOf('got -10') !== -1, err.message);
  assert.strictEqual(err.message.indexOf('got "-10"'), -1, 'the number -10 was rendered as text: ' + err.message);
});

test('a drum length sent as text is quoted, not printed as a number', function () {
  const err = throws(function () { length.cableToBuy({ routeM: 100, drumM: '500' }); }, 'drumM');
  assert.ok(err.message.indexOf('got "500"') !== -1, err.message);
});

test('a splice count that is not a number names what arrived', function () {
  // The count is 2 in text; "splices must be a number or an array" leaves the caller to guess which
  // of the two failed and what it received instead.
  const err = throws(function () { length.cableToBuy({ routeM: 100, splices: '2' }); }, 'splices');
  assert.ok(err.message.indexOf('got "2"') !== -1, err.message);
});

test('a splice count that is not a whole number names the figure', function () {
  const err = throws(function () { length.cableToBuy({ routeM: 100, splices: 1.5 }); }, 'splices');
  assert.ok(err.message.indexOf('got 1.5') !== -1, err.message);
});

test('a route sent as text names the text, not a missing field', function () {
  const err = throws(function () { length.cableToBuy({ routeM: '300' }); }, 'routeM');
  assert.ok(err.message.indexOf('got "300"') !== -1, err.message);
  assert.strictEqual(err.message.indexOf('required'), -1, 'the field was sent; it is the shape that is wrong: ' + err.message);
});

test('a route that is absent is named as required, not rendered undefined', function () {
  const err = throws(function () { length.cableToBuy({}); }, 'routeM is required');
  assert.strictEqual(err.message.indexOf('undefined'), -1, err.message);
});

test('the bill of materials puts the span in front of the rendered value', function () {
  // A saved span with a text splice count is a hand-edited file (the write gate refuses it), and the
  // BOM's reader prefixes the span - the sentence has to keep doing both.
  const err = throws(function () {
    length.billOfMaterials({
      spans: [{ id: 's1', from: 'a', to: 'b', cable: 'g652d-loose-12', lengthM: 240, splices: '2' }]
    }, registry, {});
  }, 's1');
  assert.ok(err.message.indexOf('got "2"') !== -1, err.message);
});

done();
