'use strict';
// A splitter entry names a part, and only a part: the split loss and the split ratio the budget
// charges are the model's own datasheet figures (`splitLossDb`/`excessLossDb`/`ratio`). `splices[]`
// entries accept `lossDb` because a joint has no datasheet loss, so a caller reasonably writes the
// same key one object over - and it used to be dropped in silence.
//
// Measured on this engine, GPON C+ over 1 km of G.652.D 12F at 1490 nm (fibre 0.22 dB, plc-1x8-sca
// 10.50 dB -> ODN 10.72 dB):
//
//   splitters: [{ model: 'plc-1x8-sca', lossDb: 1 }]  answered ODN 10.72, the part's 10.50 dB,
//                                                      with no warning: the caller's 1 dB was gone
//   splitters: [{ model: 'plc-1x8-sca', ratio: 64 }]  answered cascade 8 and the 1:8 part's loss -
//                                                      a caller who meant a 1:64 chip bought a 1:8
//   splitters: [{ modle: 'plc-1x8-sca' }]             answered `model is required`, where the same
//                                                      typo inside a `splices[]` entry is refused
//                                                      with `did you mean "model"?`
//
// The rule is the re-sent-answer rule `engine/length.js` keeps: a figure echoed on the entry is
// accepted where it agrees with the part (a splitter lifted out of a report carries its ratio), and
// refused by both figures where it disagrees, because the budget would otherwise price the model and
// say nothing. A near miss of `model` is refused with the suggestion, like a splice entry.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// GPON C+, 1 km of G.652.D 12F at 1490 nm, one 1:8 splitter:
//   fibre 1.0 x 0.22 = 0.22; plc-1x8-sca = 10.50  ->  ODN 10.72 dB
function design(overrides) {
  return Object.assign({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }],
    splitters: [{ model: 'plc-1x8-sca' }]
  }, overrides || {});
}

function run(overrides) {
  return budget.opticalBudget(design(overrides), registry);
}

test('the baseline design is the one these entries are read on', function () {
  const r = run();
  close(r.odnLossDb, 10.72, 0.001, 'ODN 0.22 fiber + 10.50 splitter');
  close(r.cascadeRatio, 8, 0.0001, 'the part ratio');
  const row = r.breakdown.filter(function (b) { return b.kind === 'splitter'; })[0];
  close(row.db, 10.5, 0.001, 'plc-1x8-sca split loss');
});

test('a stated splitter lossDb is refused, not silently replaced by the part', function () {
  const err = throws(function () {
    run({ splitters: [{ model: 'plc-1x8-sca', lossDb: 1 }] });
  }, 'lossDb', 'a splitter entry that states a loss');
  assert.ok(err.message.indexOf('design.splitters[0]') !== -1, 'the refusal names the entry');
  assert.ok(err.message.indexOf('10.5') !== -1, 'the refusal names the loss the part publishes');
  assert.ok(err.message.indexOf('different model') !== -1,
    'the refusal says a different loss is a different part, not a dropped key');
});

test('a stated splitter ratio is refused too - the ratio is the model\'s', function () {
  const err = throws(function () {
    run({ splitters: [{ model: 'plc-1x8-sca', ratio: 64 }] });
  }, 'ratio', 'a splitter entry that states a ratio');
  assert.ok(err.message.indexOf('design.splitters[0]') !== -1, 'the refusal names the entry');
  assert.ok(err.message.indexOf('1:8') !== -1, 'the refusal names the ratio the part is');
});

test('a figure that agrees with the part is an echo, and is accepted', function () {
  // A splitter lifted out of a report carries its ratio and loss; both agree with plc-1x8-sca, so
  // the entry prices the same 10.72 dB ODN as the bare `{ model }` form.
  const r = run({ splitters: [{ model: 'plc-1x8-sca', ratio: 8, lossDb: 10.5 }] });
  close(r.odnLossDb, 10.72, 0.001, 'ODN with an agreeing echo on the entry');
  close(r.cascadeRatio, 8, 0.0001, 'the cascade still reads the part');
});

test('`loss` is named, the spelling a splice entry does not use either', function () {
  throws(function () {
    run({ splitters: [{ model: 'plc-1x8-sca', loss: 1 }] });
  }, 'loss', 'a splitter entry that states `loss`');
});

test('a misspelt splitter model is refused with the suggestion, like a splice entry', function () {
  throws(function () {
    run({ splitters: [{ modle: 'plc-1x8-sca' }] });
  }, 'did you mean "model"', 'transposed splitter model key');
  throws(function () {
    run({ splitters: [{ models: 'plc-1x8-sca' }] });
  }, 'did you mean "model"', 'plural splitter model key');
});

test('a caller\'s own bookkeeping key still passes, and the part is priced', function () {
  // 0.22 + 10.50 = 10.72 dB, exactly the baseline: `note` is not a setting.
  const r = run({ splitters: [{ model: 'plc-1x8-sca', note: 'SPL 1 at the green box' }] });
  close(r.odnLossDb, 10.72, 0.001, 'ODN with a bookkeeping key on the entry');
});

test('a splitter entry that is not an object is named by its index', function () {
  const err = throws(function () {
    run({ splitters: [null] });
  }, 'design.splitters[0]', 'a null splitter entry');
  assert.ok(err.message.indexOf('must be an object') !== -1, 'the refusal says what the entry has to be');
});

done();
