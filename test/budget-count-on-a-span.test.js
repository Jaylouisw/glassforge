'use strict';
// A design's counts are charged once for the whole path; a span reads a cable and its length only.
//
// A *plant* span carries splices and closures per run (SPEC section 5), so a caller who lifts a span
// off a saved plant into the design's spans list writes a shape that parses, budgets and reads
// complete - with the loss those counts name missing from the verdict. The design object already
// refuses a near miss of a field the budget reads (budget-part-block-near-miss.test.js), and
// assertRunIsOnASpan refuses a span field one level *up* (budget-run-on-the-envelope.test.js); this
// suite is the third corner: a correctly spelled design field one level *down*, on a span entry.
//
// Every number is derived in the comment above it, so a change has to disagree with arithmetic.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

/** GPON B+: 20 km of G.652.D at 1490 nm, 10 splices, 4 connectors. */
function pon(spans, extra) {
  return Object.assign({
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    wavelength: '1490',
    spans: spans
  }, extra || {});
}

/** Two 10G-LR optics at 1310 nm, 9 km of G.652.D. */
function active(spans, extra) {
  return Object.assign({
    headEnd: { model: 'sfp-plus-10g-lr-10km' },
    cpe: { model: 'sfp-plus-10g-lr-10km' },
    spans: spans
  }, extra || {});
}

test('a splice count on a span is refused, and the design-level figures it would have dropped', function () {
  // At the design level: fibre 20 x 0.22 = 4.40; splices 10 x 0.10 = 1.00; connectors 4 x 0.30 = 1.20
  // -> ODN 6.60 dB. On the span the two counts are not read, so the same request would answer 4.40 dB
  // - 2.20 dB of loss gone without a number leaving the plan.
  const kept = budget.opticalBudget(pon([{ cable: 'g652d-loose-24', lengthM: 20000 }],
    { splices: 10, connectors: 4 }), registry);
  close(kept.odnLossDb, 6.60, 0.001, 'ODN with both counts at the design level (4.40 + 1.00 + 1.20)');
  close(budget.opticalBudget(pon([{ cable: 'g652d-loose-24', lengthM: 20000 }]), registry).odnLossDb,
    4.40, 0.001, 'the fibre alone, which is what a span-level copy would have been priced at');

  const err = throws(function () {
    budget.opticalBudget(pon([{ cable: 'g652d-loose-24', lengthM: 20000, splices: 10, connectors: 4 }]),
      registry);
  }, 'reads "splices" at the design level', 'the PON budget with the counts on its span');
  assert.ok(err instanceof TypeError, 'a caller-caused refusal is a TypeError, got ' + err.name);
  assert.ok(String(err.message).indexOf('design.spans[0]') !== -1,
    'the refusal names the span: ' + err.message);
  assert.ok(String(err.message).indexOf('"splices": ...') !== -1,
    'the refusal shows where the count belongs: ' + err.message);
});

test('the active budget refuses it too, because the span-level copy flips a verdict', function () {
  // 1310 nm is the worse glass: 9 km x 0.35 = 3.15 dB of fibre.
  // At the design level: splices 8 x 0.10 = 0.80, connectors 2 x 0.30 = 0.60 -> ODN 4.55 dB.
  // The pair affords launch(min) - sensitivity = -8.2 - (-14.4) = 6.2 dB, so rxPower is -8.2 - 4.55 =
  // -12.75 dBm and headroom is -12.75 - (-14.4) = 1.65 dB - under the 3 dB margin, a failure.
  // With the counts on the span the same link reads ODN 3.15 dB, rxPower -11.35 dBm, headroom
  // 3.05 dB - inside the margin and inside the 2 dB band over it, so marginal, and the link is
  // signed off 1.40 dB short of what it costs.
  const kept = budget.pointToPoint(active([{ cable: 'g652d-loose-12', lengthM: 9000 }],
    { splices: 8, connectors: 2 }), registry);
  close(kept.odnLossDb, 4.55, 0.001, 'ODN with both counts at the design level (3.15 + 0.80 + 0.60)');
  close(kept.headroomDb, 1.65, 0.001, 'headroom 1.65 dB is the verdict the counts buy');
  assert.strictEqual(kept.verdict, 'fail', 'under the 3 dB margin');

  const dropped = budget.pointToPoint(active([{ cable: 'g652d-loose-12', lengthM: 9000 }]), registry);
  close(dropped.odnLossDb, 3.15, 0.001, 'the fibre alone: 9 x 0.35');
  close(dropped.headroomDb, 3.05, 0.001, 'the headroom a dropped count would have reported');
  assert.strictEqual(dropped.verdict, 'marginal', 'and the verdict it would have reported');

  const err = throws(function () {
    budget.pointToPoint(active([{ cable: 'g652d-loose-12', lengthM: 9000, splices: 8, connectors: 2 }]),
      registry);
  }, 'reads "splices" at the design level', 'the active budget with the counts on its span');
  assert.ok(String(err.message).indexOf('the active budget') === 0,
    'the subject is the entry point that was called: ' + err.message);
  assert.ok(String(err.message).indexOf('3.15 dB') !== -1 && String(err.message).indexOf('4.55 dB') !== -1,
    'the refusal carries the two verdicts it is closing: ' + err.message);
});

test('a near miss of a count on a span names the design field, not a missing number', function () {
  // A singular splice on a span was ignored, and the count vanished from the ODN. The cause is the
  // key, so the refusal says so and names splices.
  const err = throws(function () {
    budget.opticalBudget(pon([{ cable: 'g652d-loose-24', lengthM: 20000, splice: 4 }]), registry);
  }, 'did you mean "splices"', 'a singular splice on a span');
  assert.ok(String(err.message).indexOf('design.spans[0]') !== -1,
    'and the span it sits on: ' + err.message);
});

test('a misspelt length on a span is named as a typo of lengthM', function () {
  const err = throws(function () {
    budget.opticalBudget(pon([{ cable: 'g652d-loose-24', lengthM: 20000, lenghtM: 5 }]), registry);
  }, 'did you mean "lengthM"', 'a swapped pair in a span length');
  assert.ok(String(err.message).indexOf('span field') !== -1,
    'the refusal says which list the key was read against: ' + err.message);
});

test('the position of the offending span is named, not only the first one', function () {
  const err = throws(function () {
    budget.opticalBudget(pon([
      { cable: 'g652d-loose-24', lengthM: 1000 },
      { cable: 'g652d-loose-24', lengthM: 1000, allowanceDb: 3 }
    ]), registry);
  }, 'design.spans[1]', 'a design setting on the second span');
  assert.ok(String(err.message).indexOf('allowanceDb') !== -1, 'and the key: ' + err.message);
});

test('the bookkeeping a copied plant span carries is still ignored', function () {
  // id, from, to, purpose, strands, bundles and closures are real fields of a *plant* span and no
  // field of the budget at either level, so they price nothing and refuse nothing: the span budgets
  // exactly as the bare one does. closures is in the list because a closure reserve is metres, and
  // metres do not enter an ODN.
  const bare = budget.opticalBudget(pon([{ cable: 'g652d-loose-24', lengthM: 2000 }]), registry);
  const copied = budget.opticalBudget(pon([{
    id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-24', lengthM: 2000, purpose: 'drop',
    strands: [1, 2], bundles: 1, closures: 2
  }]), registry);
  close(copied.odnLossDb, bare.odnLossDb, 0.0001, 'a copied plant span prices the same glass');
  assert.strictEqual(copied.verdict, bare.verdict, 'and answers the same verdict');
});

done();
