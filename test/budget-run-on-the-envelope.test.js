'use strict';
// gh#714. A cable and its length are a **span**'s fields. Sent on the design's envelope, both were
// silently ignored: `/api/design/budget` read `{"olt":..,"ont":..,"lengthM":12000}`, found no spans,
// budgeted ODN 0 dB and answered `200` with "1.5 dBm at the ONT is above its overload point - fit a
// 13 dB inline pad" - a remedy for a receiver with nothing in front of it, offered to a caller whose
// 12 km of fibre had just been dropped. The near-miss guard cannot see this: `lengthM` is not a
// one-letter edit of `spans`, and the key is spelled correctly - it is in the wrong place.
//
// The active budget is worse than misleading: the same 12 km run on the envelope answered
// `ok: true, verdict: marginal` (headroom 4.1 dB), while the run as a span answered headroom -0.1 dB,
// `fail`. One number, two verdicts, and the envelope one signs the link off.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// 15.0 km g652d-loose-12 @ 1490 nm is 15.0 x 0.22 = 3.30 dB of fibre.
function pon(overrides) {
  return Object.assign({
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 15000 }]
  }, overrides || {});
}

const RUN_FIELDS = ['lengthM', 'length', 'routeM', 'cable'];

test('the span form still budgets the run', function () {
  const r = budget.opticalBudget(pon(), registry);
  close(r.fibreLengthM, 15000, 0.001, 'the span is the run');
  close(r.odnLossDb, 3.3, 0.001, '15.0 km x 0.22 dB/km');
});

for (const field of RUN_FIELDS) {
  test('a top-level `' + field + '` is refused by name, not dropped', function () {
    const design = pon();
    delete design.spans;
    design[field] = field === 'cable' ? 'g652d-loose-12' : 15000;
    throws(function () { budget.opticalBudget(design, registry); }, '"' + field + '"', 'the field the caller wrote');
  });
}

test('the refusal names the span form and what a span-less design carries', function () {
  const design = pon();
  delete design.spans;
  design.lengthM = 15000;
  let message = '';
  try { budget.opticalBudget(design, registry); } catch (err) { message = err.message; }
  assert.ok(message.indexOf('spans') !== -1, 'points at spans: ' + message);
  assert.ok(message.indexOf('no fibre') !== -1, 'says a span-less design carries no fibre: ' + message);
  assert.ok(message.indexOf('lengthM') !== -1, 'names the key to move: ' + message);
  assert.ok(message.indexOf('"spans": [{"cable"') !== -1, 'shows the shape to send: ' + message);
});

test('the active budget refuses the same envelope field', function () {
  const design = {
    headEnd: { model: 'sfp-plus-10g-lr-10km' },
    cpe: { model: 'sfp-plus-10g-lr-10km' },
    lengthM: 12000
  };
  let message = '';
  try { budget.pointToPoint(design, registry); } catch (err) { message = err.message; }
  assert.ok(message.indexOf('the active budget') !== -1, message);
  assert.ok(message.indexOf('"lengthM"') !== -1, message);
});

test('the guard is narrow: an unrelated key still passes', function () {
  // `notes` is the caller's bookkeeping, not a loss; the near-miss rule and this one both leave it be.
  const r = budget.opticalBudget(pon({ notes: 'Hillside estate' }), registry);
  close(r.odnLossDb, 3.3, 0.001, 'the run is still the span');
});

done();
