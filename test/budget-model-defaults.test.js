'use strict';
// A splice or connector model the caller *names* is the part that goes on the purchase order, so a
// value that is present and unusable must not quietly become `fusion` or `sc-apc`. It used to:
// `design.spliceModel` and `design.connectorModel` were read as
// `model || DEFAULT_*`, and `''`, `0` and `false` are all falsy - so an empty form cell, or a block
// whose `model` arrived empty, budgeted the default part and never said so. The loss is not a
// rounding difference: ten mechanical joints at 0.30 dB are 2.00 dB more ODN loss than the ten fusion
// joints the answer quoted (3.80 vs 5.80 dB on the baseline below), which is the difference between
// `ok` and `fail` on a design near the class budget.
//
// The same rule already applies one endpoint over: `engine/link.js` reads both names through
// `partModelOption` and refuses a present value that is not a model name. This is the budget entry
// point catching up, not a new policy. Absent stays absent - the documented default is the default.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// GPON B+, 10 km of 12 F G.652.D at 1490 nm, 10 splices, 2 connectors.
//   fibre 10 x 0.22 = 2.20; splices 10 x 0.10 (fusion) = 1.00; connectors 2 x 0.30 = 0.60
//   -> ODN 3.80 dB. Mechanical splices at 0.30 dB are 3.00 dB -> ODN 5.80 dB.
function design(overrides) {
  return Object.assign({
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 10000 }],
    splices: 10,
    connectors: 2
  }, overrides || {});
}

function run(overrides) {
  return budget.opticalBudget(design(overrides), registry);
}

test('the baseline prices fusion and sc-apc, which is what makes a silent default a defect', function () {
  const r = run();
  close(r.odnLossDb, 3.8, 0.001, 'ODN loss (2.20 + 1.00 + 0.60)');
  // and the part the caller names is the part in the plan and in the loss.
  const mech = run({ spliceModel: 'mechanical' });
  close(mech.odnLossDb, 5.8, 0.001, 'ODN loss with 10 mechanical joints (2.20 + 3.00 + 0.60)');
  close(mech.odnLossDb - r.odnLossDb, 2.0, 0.001, 'ten joints x (0.30 - 0.10) dB');
});

test('an absent spliceModel still takes the documented fusion default', function () {
  const r = run();
  assert.strictEqual(r.breakdown.filter(function (b) { return b.kind === 'splice'; })[0].label,
    '10 x fusion splice');
});

test('a present-but-empty spliceModel is refused, not read as fusion', function () {
  // An empty form cell used to budget fusion at 3.80 dB and echo a plan that never mentioned the
  // field it could not read. 5.80 dB is the design the caller's ten mechanical joints describe.
  const err = throws(function () { run({ spliceModel: '' }); }, 'design.spliceModel', 'empty string');
  assert.ok(String(err.message).indexOf('""') !== -1, 'the refusal quotes the empty string it was given');
});

test('a spliceModel of the wrong type is refused, not dropped to the default', function () {
  // `0`, `false` and a number are all present values; none of them names a part.
  throws(function () { run({ spliceModel: 0 }); }, 'design.spliceModel', 'zero');
  throws(function () { run({ spliceModel: false }); }, 'design.spliceModel', 'false');
  throws(function () { run({ spliceModel: 7 }); }, 'design.spliceModel', 'a number');
});

test('a splice entry whose model is present and empty is refused by its position', function () {
  // The array form is the same loss read one object down; `s.model || DEFAULT` made it fusion.
  const err = throws(function () { run({ splices: [{ model: 'mechanical' }, { model: '' }] }); },
    'design.splices[1].model', 'empty entry model');
  assert.ok(String(err.message).indexOf('""') !== -1, 'the refusal quotes the empty string');
});

test('a connector block whose model is present and empty is refused, not replaced by sc-apc', function () {
  // 0.60 dB of sc-apc used to be charged on a block that named no part at all, and the breakdown
  // said `2 x sc-apc connector` as if the caller had chosen it.
  const err = throws(function () { run({ connectors: { count: 2, model: '' } }); },
    'design.connectors.model', 'empty block model');
  assert.ok(String(err.message).indexOf('""') !== -1, 'the refusal quotes the empty string');
});

test('a present-and-empty connectorModel is refused when connectors are priced on it', function () {
  throws(function () { run({ connectorModel: '' }); }, 'design.connectorModel', 'empty string');
  throws(function () { run({ connectorModel: 0 }); }, 'design.connectorModel', 'zero');
});

test('an unused model name is not refused: the rule is narrow, like the near-miss guard', function () {
  // No connectors, so no part is priced on `connectorModel`; an empty form cell for a knob the
  // design does not use is not a wrong answer, it is a value with no loss to change.
  const r = run({ connectors: 0, connectorModel: '' });
  close(r.odnLossDb, 3.2, 0.001, 'ODN loss without connectors (2.20 + 1.00)');
});

test('an unknown model is still named by the catalogue, not the default', function () {
  // The pre-existing refusal keeps its wording: a model outside the catalogue names the models that
  // exist, so the caller can pick one.
  throws(function () { run({ spliceModel: 'epoxy' }); }, 'unknown splice model', 'unknown model');
});

done();
