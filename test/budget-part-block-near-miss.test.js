'use strict';
// A part is named in a nested block, and the budget reads that block through exactly two keys:
// `connectors` through { count, model }, and each `splices[]` entry through { model, lossDb }.
//
// A misspelt key there used to be neither refused nor read: the DEFAULT part was charged, and the
// breakdown, the verdict and the purchase order described a plant the caller did not name - the one
// failure mode design-fields.ts exists for, one object below the guard that stops it at the top
// level. These cases pin the numbers the typos produced before the block guard existed.
//
// GPON C+, 76 km of G.652.D 12F at 1:8 (plc-1x8-sca), 2 x 0.10 dB fusion splices, 1490 nm:
//   fibre 76 x 0.22 = 16.72; splices 2 x 0.10 = 0.20; splitter 10.50
//   2 x sc-apc-lowloss (0.15) = 0.30  ->  ODN 27.72, headroom 5.28, class headroom 4.28, verdict ok
//   the default sc-apc (0.30) instead ->  ODN 28.02, headroom 4.98, class headroom 3.98, marginal
// so a typo on `model` moved the verdict, and no sentence said so.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

function design(overrides) {
  return Object.assign({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 76000 }],
    splitters: [{ model: 'plc-1x8-sca' }],
    splices: 2,
    marginDb: 3
  }, overrides || {});
}

function run(overrides) {
  return budget.opticalBudget(design(overrides), registry);
}

test('the design these blocks are read on is `ok`, so the typo is what moves it', function () {
  const r = run({ connectors: { count: 2, model: 'sc-apc-lowloss' } });
  close(r.odnLossDb, 27.72, 0.001, 'ODN 16.72 + 0.20 + 0.30 + 10.50');
  close(r.headroomDb, 5.28, 0.001, 'headroom 5.28 dB');
  assert.strictEqual(r.verdict, 'ok');
});

test('a misspelt connector model is refused, not replaced by the default part', function () {
  // `modle` (one swap) and `models` (one letter) both cost 2 x 0.30 instead of 2 x 0.15 and answered
  // `marginal` where the caller's part answers `ok`.
  const swapped = throws(function () {
    run({ connectors: { count: 2, modle: 'sc-apc-lowloss' } });
  }, 'did you mean "model"', 'transposed connector model');
  assert.ok(swapped.message.indexOf('design.connectors') !== -1, 'the refusal names the block');
  assert.ok(swapped.message.indexOf('sc-apc') !== -1, 'the refusal says which part would have been charged');
  throws(function () {
    run({ connectors: { count: 2, models: 'sc-apc-lowloss' } });
  }, 'did you mean "model"', 'plural connector model');
});

test('the connector block still budgets on the two keys it reads, metadata and all', function () {
  // 16.72 + 0.20 + 0.30 + 10.50 = 27.72, and the breakdown names the low-loss part, not sc-apc.
  const r = run({ connectors: { count: 2, model: 'sc-apc-lowloss', vendor: 'Nokia' } });
  close(r.odnLossDb, 27.72, 0.001, 'ODN with the caller\'s connector');
  const row = r.breakdown.filter(function (b) { return b.kind === 'connector'; })[0];
  assert.ok(row, 'the breakdown carries a connector row');
  assert.ok(row.label.indexOf('sc-apc-lowloss') !== -1, 'the row names the part the caller chose: ' + row.label);
  close(row.db, 0.3, 0.001, '2 x 0.15 dB');
});

test('a misspelt splice model is refused, and the refusal is the 0.4 dB it used to lose', function () {
  // Two mechanical splices (0.30) read as fusion (0.10) is 0.40 dB optimistic: ODN 27.82 became
  // 27.42 and the splice sheet said `fusion` at both joints.
  const r = run({ splices: [{ model: 'mechanical' }, { model: 'mechanical' }] });
  close(r.odnLossDb, 27.82, 0.001, 'ODN 16.72 + 0.60 + 0.00 + 10.50');
  const swapped = throws(function () {
    run({ splices: [{ modle: 'mechanical' }, { modle: 'mechanical' }] });
  }, 'did you mean "model"', 'transposed splice model');
  assert.ok(swapped.message.indexOf('design.splices[0]') !== -1, 'the refusal names the entry');
  assert.ok(swapped.message.indexOf('fusion') !== -1, 'the refusal says which splice would have been charged');
});

test('a misspelt splice lossDb is refused, not read as the model default', function () {
  // The entry's own loss wins over the model's when it is stated; `lossd` is not it, so the stated
  // 0.05 dB vanished and the part's 0.30 dB was charged instead.
  throws(function () {
    run({ splices: [{ model: 'mechanical', lossd: 0.05 }, { model: 'mechanical' }] });
  }, 'did you mean "lossDb"', 'transposed splice loss');
});

test('the splice list still budgets on its two keys, metadata and all', function () {
  const r = run({ splices: [{ model: 'mechanical', lossDb: 0.05, vendor: '3M' }, { model: 'mechanical' }] });
  close(r.odnLossDb, 27.57, 0.001, 'ODN 16.72 + 0.05 + 0.30 + 10.50: the stated loss, once');
});

test('the active budget reads the same two blocks and refuses the same typos', function () {
  // computeOdn is shared, so this is the same guard reached from pointToPoint rather than a second
  // implementation - the rule holds on both technologies or neither.
  const active = function (overrides) {
    return Object.assign({
      headEnd: { model: 'sfp-plus-10g-lr-10km' },
      cpe: { model: 'sfp-plus-10g-lr-10km' },
      spans: [{ cable: 'g652d-loose-12', lengthM: 2000 }]
    }, overrides || {});
  };
  const ok = budget.pointToPoint(active({ connectors: { count: 2, model: 'lc-upc-lowloss' } }), registry);
  // 10G-LR transmits at 1310 nm, where G.652.D is 0.35 dB/km: 2 km x 0.35 = 0.70; 2 x 0.15 = 0.30.
  close(ok.odnLossDb, 1.0, 0.001, 'ODN 0.70 + 0.30');
  throws(function () {
    budget.pointToPoint(active({ connectors: { count: 2, modle: 'lc-upc-lowloss' } }), registry);
  }, 'did you mean "model"', 
 'transposed connector model on a link');
});

done();
