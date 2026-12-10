'use strict';
// Which windows a PON refusal names, when the plant is not GPON.
//
// `PON_WAVELENGTH_BY_DIRECTION` is one map for every PON the engine holds: downstream 1490 nm (1550 for
// an RF overlay), upstream 1310 nm. That is GPON's pair. An XG-PON or XGS-PON plant transmits
// downstream at 1577 nm and upstream at 1270 nm (ITU-T G.987 / G.9807.1 - the figures the XGS-PON rows
// in `parts/olt/` state in their own notes), so a caller who asks for the window their plant really
// uses is refused with a sentence that says their ONT launches at 1310 nm.
//
// Measured on main at 91a7f58, driving `budget.opticalBudget` with adtran-sdx-6320-xgs-n2-16 and
// adtran-sdx-630 over 15 km of g652d-loose-24:
//
//   {}                                   -> budgeted at 1490 nm (the plant transmits 1577)
//   {"direction":"up"}                   -> budgeted at 1310 nm (the plant transmits 1270)
//   {"direction":"up","wavelength":1270} -> 400 "upstream is budgeted at 1310 nm, not 1270 nm - a PON
//                                           transmits ... upstream at 1310 nm, so an ODN measured at
//                                           1270 nm ... describes a link that does not exist"
//
// The last sentence is false twice about that plant: 1270 nm is the window it uses, and the link does
// exist. The pass is refused either way - the engine prices every PON at the GPON pair, a known
// limitation tracked on the tracker rather than a property of the plant - so the fix here is the
// sentence: name the plant's own windows, and say whose limitation is refusing it.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

const XGS_OLT = 'adtran-sdx-6320-xgs-n2-16';
const XGS_ONT = 'adtran-sdx-630';
const XG_OLT = 'xg-pon-n2b-16';
const XG_ONT = 'xg-pon-ont-n2b-1xge';

function xgs(overrides) {
  return Object.assign({
    olt: { model: XGS_OLT },
    ont: { model: XGS_ONT },
    spans: [{ cable: 'g652d-loose-24', lengthM: 15000 }]
  }, overrides || {});
}

test('an XGS-PON refusal names the plant windows, not the GPON pair', function () {
  const err = throws(function () {
    budget.opticalBudget(xgs({ direction: 'up', wavelength: '1270' }), registry);
  }, 'upstream is budgeted at 1310 nm, not 1270 nm', 'an XGS-PON upstream pass at 1270 nm');
  // The plant's real pair, from the standard the catalogue's XGS rows quote.
  assert.ok(err.message.indexOf('transmits downstream at 1577 nm and upstream at 1270 nm') !== -1,
    'names 1577/1270 as the plant windows: ' + err.message);
  assert.ok(err.message.indexOf('XGS-PON plant') !== -1, 'names the technology: ' + err.message);
  assert.ok(err.message.indexOf('ITU-T G.9807.1') !== -1, 'names the standard: ' + err.message);
  // And says which side the limitation is on: the engine's GPON pair, not the caller's request.
  assert.ok(err.message.indexOf('cannot price it yet') !== -1,
    'says the engine cannot price the plant window yet: ' + err.message);
  // The claim that is false for this plant must be gone.
  assert.strictEqual(err.message.indexOf('describes a link that does not exist'), -1,
    'a 1270 nm XGS-PON pass is a link that exists: ' + err.message);
});

test('1577 nm is refused as a value, because no catalogue window holds it', function () {
  const err = throws(function () {
    budget.opticalBudget(xgs({ direction: 'down', wavelength: '1577' }), registry);
  }, 'unknown wavelength "1577"', 'a downstream pass at 1577 nm');
  // 1577 nm is not a catalogue window at all yet, so it is refused as a value before any plant is
  // read. Pinned so the two refusals stay distinct: a value the engine cannot read, and a pair no PON
  // carries.
  assert.ok(err.message.indexOf('expected one of') !== -1, err.message);
});

test('an XG-PON plant is named as one', function () {
  const err = throws(function () {
    budget.opticalBudget({
      olt: { model: XG_OLT },
      ont: { model: XG_ONT },
      spans: [{ cable: 'g652d-loose-24', lengthM: 12000 }],
      direction: 'up',
      wavelength: '1270'
    }, registry);
  }, 'upstream is budgeted at 1310 nm, not 1270 nm', 'an XG-PON upstream pass at 1270 nm');
  assert.ok(err.message.indexOf('XG-PON plant') !== -1, err.message);
  assert.ok(err.message.indexOf('ITU-T G.987') !== -1, err.message);
});

test('a GPON plant keeps the sentence it has always printed', function () {
  // 16 km of g652d-loose-12 through a 1:64: the example `budget-wavelength-direction.test.js` measures.
  const err = throws(function () {
    budget.opticalBudget({
      olt: { model: 'gpon-b-plus-8' },
      ont: { model: 'gpon-ont-1ge' },
      spans: [{ cable: 'g652d-loose-12', lengthM: 16000 }],
      splitters: [{ model: 'plc-1x64-sca' }],
      direction: 'up',
      wavelength: '1550'
    }, registry);
  }, 'upstream is budgeted at 1310 nm, not 1550 nm', 'a GPON upstream pass at 1550 nm');
  assert.ok(err.message.indexOf('a PON transmits downstream at 1490 nm (or 1550 for an RF overlay) ' +
    'and upstream at 1310 nm') !== -1, 'the GPON sentence is unchanged: ' + err.message);
  assert.ok(err.message.indexOf('describes a link that does not exist') !== -1,
    'and it still says why a GPON pair cannot be answered that way: ' + err.message);
  assert.strictEqual(err.message.indexOf('1577'), -1,
    'a GPON refusal says nothing about 1577 nm: ' + err.message);
});

test('a caller with no OLT row in hand still gets the GPON sentence', function () {
  // `assertPonWavelength` is exported and is called with a body alone by a caller that has no
  // registry. With no row, no plant is known, so the answer must not claim one.
  const err = throws(function () {
    budget.assertPonWavelength({ direction: 'up', wavelength: '1270' });
  }, 'upstream is budgeted at 1310 nm, not 1270 nm', 'no OLT row');
  assert.strictEqual(err.message.indexOf('1577'), -1, err.message);
});

test('a legal pair on an XGS-PON plant is still budgeted at the GPON pair', function () {
  // No behaviour change to the arithmetic: this test exists so a later fix of the window map has to
  // disagree with a number, not with history. 15 km x 0.22 = 3.30 dB at 1490 nm.
  const res = budget.opticalBudget(xgs({ direction: 'down', wavelength: '1490' }), registry);
  assert.strictEqual(res.wavelength, '1490');
  assert.strictEqual(res.odnLossDb, 3.3);
});

done();
