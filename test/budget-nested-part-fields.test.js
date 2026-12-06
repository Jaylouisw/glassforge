'use strict';
// The two nested part blocks a budget reads - `connectors` and each `splices[]` entry - name a part
// through a key, and a near miss of that key used to be skipped: the default part was charged, and
// the breakdown, the verdict and the purchase order were for a part the caller did not name.
//
// Measured on this engine, GPON C+, 63.182 km of G.652.D 12F, 2 fusion splices, 1:8 splitter,
// marginDb 3:
//
//   { count: 2, model: 'sc-apc-lowloss' }   ODN 24.90  headroom 5.10  ok        2 x sc-apc-lowloss = 0.3
//   { count: 2, modle: 'sc-apc-lowloss' }   ODN 25.20  headroom 4.80  marginal  2 x sc-apc = 0.6
//
// The verdict moved from `ok` to `marginal` on a typo, and the order buys the 0.30 dB connector.
// And in the splice list, `modle: 'mechanical'` is 0.4 dB optimistic - two mechanical splices
// silently become fusion splices - so the budget describes a plant that is not the one being built.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// 63.182 km g652d-loose-12 at 1490 nm: 63.182 x 0.22 = 13.90004;
// 2 fusion splices x 0.10 = 0.20; 2 connectors x 0.15 = 0.30; plc-1x8-sca 10.50  ->  ODN 24.90 dB.
// Headroom = 30.0 dB launch - 24.90 = 5.10; marginDb 3: `ok` needs margin + 2 = 5.0 of headroom.
function pon(overrides) {
  return Object.assign({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 63182 }],
    splices: [{ model: 'fusion' }, { model: 'fusion' }],
    connectors: { count: 2, model: 'sc-apc-lowloss' },
    splitters: [{ model: 'plc-1x8-sca' }],
    marginDb: 3
  }, overrides || {});
}

test('the connector and splice the design names are the ones charged', function () {
  const r = budget.opticalBudget(pon(), registry);
  close(r.odnLossDb, 24.9, 0.001, 'ODN loss (13.90004 + 0.20 + 0.30 + 10.50)');
  close(r.headroomDb, 5.1, 0.001, 'headroom (30.0 - 24.90)');
  assert.strictEqual(r.verdict, 'ok');
  const connector = r.breakdown.filter(function (b) { return b.kind === 'connector'; })[0];
  close(connector.db, 0.3, 0.001, '2 x 0.15 dB low-loss connector');
  assert.ok(connector.label.indexOf('sc-apc-lowloss') !== -1, connector.label);
});

test('a misspelt connector model is refused, not replaced by the default', function () {
  // Before this guard: `modle` was skipped, `sc-apc` (0.30 dB) charged, ODN 25.20, verdict marginal.
  const typo = pon({ connectors: { count: 2, modle: 'sc-apc-lowloss' } });
  throws(function () { budget.opticalBudget(typo, registry); }, 'model', 'the field that was meant');
});

test('the connector refusal names the block, the typo and the field', function () {
  const typo = pon({ connectors: { count: 2, modle: 'sc-apc-lowloss' } });
  let message = '';
  try { budget.opticalBudget(typo, registry); } catch (err) { message = err.message; }
  assert.ok(message.indexOf('design.connectors') !== -1, message);
  assert.ok(message.indexOf('"modle"') !== -1, message);
  assert.ok(message.indexOf('did you mean "model"') !== -1, message);
  assert.ok(message.indexOf('default') !== -1, 'the reason the default would be charged: ' + message);
});

test('a plural `models` on the connector block is refused too', function () {
  // Before this guard: `models` was skipped exactly like `modle`, and the default connector charged.
  const typo = pon({ connectors: { count: 2, models: 'sc-apc-lowloss' } });
  throws(function () { budget.opticalBudget(typo, registry); }, 'model', 'the singular');
});

test('a misspelt splice model is refused, not become a fusion splice', function () {
  // Before this guard: `modle: mechanical` was skipped and `fusion` (0.10 dB) charged for each
  // entry. Two mechanical splices are 0.60 dB, fusion 0.20 - so the ODN read 24.90 (`ok`) where
  // the plant the caller named is 25.30 (`marginal`): 0.4 dB of optimism with no warning.
  const typo = pon({ splices: [{ modle: 'mechanical' }, { modle: 'mechanical' }] });
  let message = '';
  try { budget.opticalBudget(typo, registry); } catch (err) { message = err.message; }
  assert.ok(message.indexOf('design.splices[0]') !== -1, message);
  assert.ok(message.indexOf('did you mean "model"') !== -1, message);
});

test('a misspelt `lossDb` on a splice entry is refused, not read as the model default', function () {
  // Before this guard: `lossd: 0.05` was skipped, `mechanical` charged its rated 0.30 dB, and the
  // loss the caller stated was nowhere in the ODN or the breakdown.
  const typo = pon({ splices: [{ model: 'mechanical', lossd: 0.05 }, { model: 'mechanical' }] });
  throws(function () { budget.opticalBudget(typo, registry); }, 'lossDb', 'the field that was meant');
});

test("a caller's own metadata key in either block still queues the same budget", function () {
  // Only a near miss of a field the block is read through is refused; `vendor` and `note` are the
  // caller's bookkeeping, and refusing them would refuse a caller who is not wrong.
  const withMeta = pon({
    connectors: { count: 2, model: 'sc-apc-lowloss', vendor: 'supplier A' },
    splices: [{ model: 'fusion', note: 'joint at gate' }, { model: 'fusion' }]
  });
  const plain = budget.opticalBudget(pon(), registry);
  const meta = budget.opticalBudget(withMeta, registry);
  close(meta.odnLossDb, plain.odnLossDb, 0.001, 'same ODN with and without metadata');
  assert.strictEqual(meta.verdict, plain.verdict);
});

test('the active path refuses the same nested typo', function () {
  // `computeOdn` is shared, so a site-to-site link gets the same guard for the same reason: the
  // connector in the order is the one the design named.
  const link = {
    headEnd: { model: 'sfp-plus-10g-lr-10km' },
    cpe: { model: 'sfp-plus-10g-lr-10km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }],
    connectors: { count: 2, modle: 'sc-apc-lowloss' }
  };
  throws(function () { budget.pointToPoint(link, registry); }, 'model', 'the field that was meant');
});

done();
