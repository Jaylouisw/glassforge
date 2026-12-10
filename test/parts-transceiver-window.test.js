'use strict';
// A transceiver publishes its window in one of two shapes, never both (gh#1006).
//
//   duplex        wavelengthNm                          one window, launched and heard both ways
//   single-fibre  txWavelengthNm + rxWavelengthNm      1310 up / 1490 down on one strand
//
// The validator and `budget.pointToPoint` read the same definition (`engine/optic-window.ts`), so a
// row the catalogue accepts cannot be priced at a window it never published - and a row it refuses
// is refused before a budget is asked for.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');
const opticWindow = require('../engine/optic-window');

const parts = engine.parts;

/** The shipped 10G-LR row is the fixture: every other field on a valid optic is already in it. */
const lr = parts.loadSpecs().specs.filter(function (s) {
  return s.kind === 'transceiver' && s.model === 'sfp-plus-10g-lr-10km';
})[0];

function variant(changes) {
  const copy = Object.assign({}, lr, { model: 'test-window-row', label: 'test window row' }, changes || {});
  delete copy._search;
  // Every variant starts from the duplex shape, so a caller that wants the pair has to delete it -
  // exactly the shape a catalogue row has to choose between.
  if (changes && changes.wavelengthNm === undefined) delete copy.wavelengthNm;
  return copy;
}

function errorsOf(spec) {
  return parts.validateSpec(spec).issues.filter(function (i) { return i.level === 'error'; });
}

test('the shipped duplex row validates, and reads the same window both ways', function () {
  const check = parts.validateSpec(lr);
  assert.ok(check.ok, check.errors.join('; '));
  const windows = opticWindow.of(lr);
  assert.strictEqual(windows.tx, 1310);
  assert.strictEqual(windows.rx, 1310);
});

test('a single-fibre row validates on the pair and reads them cross-handed', function () {
  const row = variant({ txWavelengthNm: 1310, rxWavelengthNm: 1490 });
  const check = parts.validateSpec(row);
  assert.ok(check.ok, check.errors.join('; '));
  assert.strictEqual(opticWindow.of(row).tx, 1310);
  assert.strictEqual(opticWindow.of(row).rx, 1490);
});

test('both shapes at once is refused: one fact, one field', function () {
  const row = variant({ wavelengthNm: 1310, txWavelengthNm: 1310, rxWavelengthNm: 1490 });
  const errors = errorsOf(row);
  assert.ok(errors.length > 0, 'a row carrying both shapes must not validate');
  assert.ok(errors.some(function (e) { return e.message.indexOf('two shapes for one fact') !== -1; }),
    errors.map(function (e) { return e.message; }).join(' | '));
  // The budget refuses the same row with the same words rather than picking one shape silently.
  throws(function () { opticWindow.of(row); }, 'two shapes for one fact');
});

test('half a pair is refused on the field that is missing', function () {
  const onlyTx = errorsOf(variant({ txWavelengthNm: 1310 }));
  assert.ok(onlyTx.some(function (e) { return e.field === 'rxWavelengthNm'; }),
    onlyTx.map(function (e) { return e.field + ': ' + e.message; }).join(' | '));
  const onlyRx = errorsOf(variant({ rxWavelengthNm: 1490 }));
  assert.ok(onlyRx.some(function (e) { return e.field === 'txWavelengthNm'; }),
    onlyRx.map(function (e) { return e.field + ': ' + e.message; }).join(' | '));
});

test('no window at all is refused, not defaulted', function () {
  const none = errorsOf(variant({}));
  assert.ok(none.some(function (e) { return e.field === 'wavelengthNm' && e.message.indexOf('is required') !== -1; }),
    none.map(function (e) { return e.message; }).join(' | '));
  // And a hand-built Registry - which skips loadSpecs - still cannot price it: `String(undefined)`
  // used to reach the cable-attenuation lookup as a window.
  const registry = new engine.parts.Registry(parts.loadSpecs().specs.concat([variant({})]));
  throws(function () {
    engine.budget.pointToPoint({
      headEnd: { model: 'test-window-row' },
      cpe: { model: 'test-window-row' },
      spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }],
      connectors: 2
    }, registry);
  }, 'cannot form a link');
});

test('one window in both directions is a duplex optic written the long way', function () {
  const errors = errorsOf(variant({ txWavelengthNm: 1310, rxWavelengthNm: 1310 }));
  assert.ok(errors.some(function (e) { return e.message.indexOf('publish wavelengthNm instead') !== -1; }),
    errors.map(function (e) { return e.message; }).join(' | '));
});

test('a window outside single-mode fibre is refused by name', function () {
  [850, 1625 + 100].forEach(function (nm) {
    const errors = errorsOf(variant({ txWavelengthNm: nm, rxWavelengthNm: 1490 }));
    assert.ok(errors.some(function (e) { return e.message.indexOf('usable window of single-mode fibre') !== -1; }),
      'nm ' + nm + ': ' + errors.map(function (e) { return e.message; }).join(' | '));
  });
});

done();
