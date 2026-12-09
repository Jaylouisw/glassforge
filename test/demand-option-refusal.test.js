'use strict';
// The demand importer's own knobs - `delimiter` and `precision` - are refused by name (gh#827).
//
// Both reached an API that could not use them. `dedupe(points, -1)` threw
// `RangeError: toFixed() digits argument must be between 0 and 100`: a sentence naming a language
// function the caller never wrote, where every other option surface in this engine (`routeM`,
// `drumM`, `marginDb`, `kmeansIterations`) names the field, its range and the consequence. And a
// multi-character `delimiter` can never match - `splitRow` compares one character - so the file was
// read as one column and the caller was told their header named no latitude column, by a sentence
// that printed the row which named both.
const { test, assert, throws, done } = require('./harness');
const demand = require('../engine/demand');

const POINTS = [
  { label: 'a', lat: 51.5, lon: -0.1 },
  // 1e-7 deg of latitude is 1.1 cm: one key at the 6-place default, so it folds.
  { label: 'b', lat: 51.5000001, lon: -0.1 }
];

test('a precision toFixed cannot write is refused by name, never as a RangeError', function () {
  // toFixed writes a whole number of decimal places from 0 to 100; -1, 101, a fraction and a string
  // are not one, and used to reach it raw (the string and the fraction were coerced).
  [-1, 101, 1.5, '6', true].forEach(function (value) {
    const err = throws(function () { demand.dedupe(POINTS, value); },
      'precision must be a whole number of decimal places between 0 and 100',
      'dedupe(precision ' + JSON.stringify(value) + ')');
    assert.strictEqual(err.name, 'TypeError',
      'a client-caused refusal is a TypeError so the HTTP door answers 400: ' + err.name);
    assert.ok(String(err.message).indexOf('got ' + JSON.stringify(value)) !== -1,
      'the refusal must quote the value it refused: ' + err.message);
  });
});

test('the precision the key is written at is unchanged for every legal value', function () {
  // The guard costs no legal setting. 6 decimal places is ~11 cm, so the 1.1 cm pair folds; 7 is
  // ~1.1 cm and writes the pair to different keys, so it separates - and 100, toFixed's own ceiling,
  // is accepted for the same reason (100 places separates the pair, it is not "the same as 6").
  assert.strictEqual(demand.dedupe(POINTS).duplicates, 1, 'default precision 6');
  assert.strictEqual(demand.dedupe(POINTS, 6).duplicates, 1, 'explicit 6');
  assert.strictEqual(demand.dedupe(POINTS, 100).duplicates, 0, '100 is the ceiling, accepted');
  const whole = [{ lat: 51.5, lon: -0.1 }, { lat: 51.6, lon: -0.1 }];
  assert.strictEqual(demand.dedupe(whole, 0).duplicates, 1, '0 decimal places is a legal key');
  assert.strictEqual(demand.dedupe(POINTS, 8).duplicates, 0, '8 places separates the 1.1 cm pair');
});

test('a multi-character delimiter is refused as the option, not as a header that names no column', function () {
  const csv = 'lat;lon\n51.5;-0.1\n';
  const err = throws(function () { demand.parseCsv(csv, { delimiter: 'xx' }); },
    'delimiter must be a single character', 'parseCsv(delimiter "xx")');
  assert.strictEqual(err.name, 'TypeError', 'delimiter is a client-caused refusal: ' + err.name);
  assert.ok(String(err.message).indexOf('needs a header') === -1,
    'the old sentence blamed the file for the option: ' + err.message);
});

test('`prepare` reads the same two options and refuses them the same way', function () {
  throws(function () { demand.prepare('lat;lon\n51.5;-0.1\n', { delimiter: ';;' }); },
    'delimiter must be a single character', 'prepare(delimiter ";;")');
  throws(function () { demand.prepare([{ lat: 51.5, lon: -0.1 }], { precision: -1 }); },
    'precision must be a whole number of decimal places', 'prepare(precision -1)');
});

test('a single-character delimiter still parses, and an absent one is still sniffed', function () {
  // Any one character is a separator `splitRow` can match - `|`, a tab and `x` all work - so the
  // rule is "one character", not "one of the four the sniffer knows".
  assert.strictEqual(demand.parseCsv('lat;lon\n51.5;-0.1\n', { delimiter: ';' }).points.length, 1);
  assert.strictEqual(demand.parseCsv('lat|lon\n51.5|-0.1\n', { delimiter: '|' }).points.length, 1);
  // An empty or null option is "no option": the header is sniffed exactly as before, and says which
  // separator it chose, so a caller can tell that the option was not taken.
  const sniffed = demand.parseCsv('lat;lon\n51.5;-0.1\n', { delimiter: '' });
  assert.strictEqual(sniffed.points.length, 1);
  assert.strictEqual(sniffed.meta.delimiter, ';');
  assert.strictEqual(demand.parseCsv('lat;lon\n51.5;-0.1\n', { delimiter: null }).points.length, 1);
});

done();
