'use strict';
// A span with lengthM: 0 is "no measured length" to every reader but the project budget (gh#980).
//
// network.measuredLengthProblem treats absent, null and **zero** alike: a span that covers no
// ground cannot be priced. validate, derived.errors and GET /bom all quote that sentence - and
// POST /budget answered a row with a verdict instead, because designForOnt builds a design from
// the traced path and budget.computeOdn accepts lengthM >= 0. Measured on main before this file,
// one OLT -> ONT over a single lengthM: 0 span: ODN 0.6 dB, verdict "fail" - two connectors and
// zero metres of cable, priced as if it were a route somebody had measured.
//
// The asymmetry is the project reader's fault, not computeOdn's: /api/design/budget receives a
// design figure, and a 0 m design span may be a measured zero. The last case pins that boundary so
// a later change to computeOdn has to disagree with a test, not with a comment.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** One OLT -> ONT over one span; the length is whatever the caller passes (or omits). */
function plantWithSpan(span) {
  return {
    id: 'p1',
    name: 'one span',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'CPE 1' }
    ],
    spans: [Object.assign({ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12' }, span)]
  };
}

const NO_LENGTH = 'span "s1" has no measured length - measure the route in metres';

// ------------------------------------------------------------------ the budget row refuses the zero

test('a 0 m span is refused by the project budget, in the validator sentence', function () {
  const plant = plantWithSpan({ lengthM: 0 });
  const row = engine.network.budgetRow(plant, 'n2', registry, {});
  assert.strictEqual(row.ont, 'n2');
  assert.strictEqual(row.error, NO_LENGTH);
  // No result, so no verdict and no ODN figure: the optimistic answer is not beside the error for
  // a caller that reads whichever key it finds first.
  assert.strictEqual(row.result, undefined);
});

test('the row error is the same string validate and the BOM give for the same span', function () {
  const plant = plantWithSpan({ lengthM: 0 });
  const check = engine.network.validate(plant, registry);
  assert.strictEqual(check.ok, false);
  assert.deepStrictEqual(check.errors, [NO_LENGTH]);
  const row = engine.network.budgetRow(plant, 'n2', registry, {});
  assert.strictEqual(row.error, check.errors[0]);
  let bomError = null;
  try { engine.length.billOfMaterials(plant, registry, {}); } catch (err) { bomError = err.message; }
  assert.strictEqual(bomError, check.errors[0]);
});

test('designForOnt refuses the 0 m span before it builds a design', function () {
  throws(function () { engine.network.designForOnt(plantWithSpan({ lengthM: 0 }), 'n2', registry, {}); },
    NO_LENGTH, 'designForOnt');
});

test('an absent length and a zero take the same sentence', function () {
  // The absent case already reached NO_LENGTH through opticalBudget -> spanFaultNamed; this pins
  // that the zero is not a second wording for the same fault.
  const absent = engine.network.budgetRow(plantWithSpan({}), 'n2', registry, {});
  const zero = engine.network.budgetRow(plantWithSpan({ lengthM: 0 }), 'n2', registry, {});
  assert.strictEqual(absent.error, NO_LENGTH);
  assert.strictEqual(zero.error, absent.error);
});

test('an id-less span keeps the file index the BOM uses', function () {
  // The #<n> fallback is the name billOfMaterials gives a span with no id; one reading of the plant
  // must not call the same span "?".
  const plant = plantWithSpan({ lengthM: 0 });
  delete plant.spans[0].id;
  const row = engine.network.budgetRow(plant, 'n2', registry, {});
  // measuredLengthProblem quotes the fallback inside the span name, so the BOM's own sentence for
  // this span is `span "#0"` - the test asserts that exact string, not a hand-written variant.
  assert.strictEqual(row.error, 'span "#0" has no measured length - measure the route in metres');
});

// ------------------------------------------------------------------ the guard is not a blanket refusal

test('a measured span still budgets, with its verdict', function () {
  // 50 km of G.652.D at 1490 nm: 50 x 0.22 = 11.00 dB fibre, 2 x 0.30 = 0.60 dB connectors, no
  // splices, no splitters -> ODN 11.60 dB. Inside the C+ 32 dB class budget, and the received power
  // (-8.60 dBm) is below the ONT's -8 dBm overload point, so the row is a real `ok`, not `fail`.
  const row = engine.network.budgetRow(plantWithSpan({ lengthM: 50000 }), 'n2', registry, {});
  assert.strictEqual(row.error, undefined);
  close(row.result.odnLossDb, 11.6, 0.001, 'ODN loss (11.00 + 0.60)');
  assert.strictEqual(row.result.verdict, 'ok');
});

test('the 0 m refusal travels the whole-plant pass too', function () {
  // /budget with no ontId walks every ONT: the row for the one behind the 0 m span is the same
  // error row, not a result beside a plant whose validation already failed.
  const rows = engine.network.allOntBudgets(plantWithSpan({ lengthM: 0 }), registry, {});
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].error, NO_LENGTH);
  assert.strictEqual(rows[0].result, undefined);
});

// ------------------------------------------------------------------ /api/design/budget keeps the 0 m design

test('a 0 m span sent as a design figure is still priced by /api/design/budget', function () {
  // The design endpoint lengthM is a figure the caller measured, not a project route: two
  // connectors at 0.30 each and no fibre is 0.60 dB, and that answer is deliberate (the verdict
  // itself is the optic pair's business - this short run overloads the receiver and fails).
  // Changing it here would turn a design the caller can see into a refusal they cannot.
  const result = engine.budget.opticalBudget({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 0 }],
    connectors: 2
  }, registry);
  close(result.odnLossDb, 0.6, 0.001, 'ODN loss (2 x 0.30 connectors, 0 m of fibre)');
  assert.ok(typeof result.verdict === 'string', 'a verdict is still returned');
});

done();
