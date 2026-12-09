'use strict';
// A span with no measured length is refused as a field that is missing, not as one that arrived (gh#981).
//
// `budget.computeOdn` priced an absent `lengthM` through its value check, so the sentence read
// `design.spans[0].lengthM must be a non-negative number of metres and got undefined - a length sent
// as text is not a route nobody measured`. The caller never sent a length: `undefined` is the key
// being absent, and "sent as text" is a guess at a cause that cannot apply. The neighbouring
// required field already says so plainly (`design.spans[0].cable is required`), and the two plant
// writers name an absent length the same way (`project.apply`'s add-span: `span.lengthM is required
// - the measured route in metres, which the bill of materials prices`). One field, one reading.
//
// Measured on main at b5849c8, `POST /api/design/budget`:
//
//   {"olt":{"model":"gpon-b-plus-8"},"ont":{"model":"gpon-ont-1ge"},
//    "spans":[{"cable":"g652d-loose-12"}]}
//   → 400 design.spans[0].lengthM must be a non-negative number of metres and got undefined - a
//         length sent as text is not a route nobody measured, and a negative length is not a short one
//
// `null` is the same absence - it is how an unset field travels - and it read `got null` with the
// same "sent as text" clause. A value that really arrived keeps the sentence it had: `"100"` is
// quoted, and `-5` is a number the caller can act on.
//
// The project reader rewrites a span-indexed refusal into the sentence the file's other readers use
// (`span "s1" has no measured length - measure the route in metres`). That rewrite matches the
// refusal's prefix, so it has to keep matching after the wording changes - a project budget that
// started answering `design.spans[0]` would send the caller to a field of no file they have.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// 1.00 km of g652d-loose-12 @ 1490 nm is 0.22 dB; the plant is not the subject here.
function design(span) {
  return { olt: { model: 'gpon-b-plus-8' }, ont: { model: 'gpon-ont-1ge' }, spans: [span] };
}

function messageOf(fn) {
  try { fn(); } catch (err) { return err instanceof TypeError ? err.message : 'not a TypeError: ' + err.message; }
  return '';
}

test('a span with no lengthM is refused as required, not as "got undefined"', function () {
  const message = messageOf(function () {
    budget.opticalBudget(design({ cable: 'g652d-loose-12' }), registry);
  });
  assert.ok(message.indexOf('design.spans[0].lengthM is required') !== -1,
    'it names the field as required: ' + message);
  assert.strictEqual(message.indexOf('undefined'), -1,
    'the caller sent no value, so the refusal does not quote one: ' + message);
  assert.strictEqual(message.indexOf('sent as text'), -1,
    'nothing was sent as text: ' + message);
});

test('a span with lengthM: null is the same absence', function () {
  const message = messageOf(function () {
    budget.opticalBudget(design({ cable: 'g652d-loose-12', lengthM: null }), registry);
  });
  assert.ok(message.indexOf('design.spans[0].lengthM is required') !== -1, message);
  assert.strictEqual(message.indexOf('null'), -1, message);
});

test('a length that arrived as text keeps the sentence that quotes it', function () {
  const message = messageOf(function () {
    budget.opticalBudget(design({ cable: 'g652d-loose-12', lengthM: '100' }), registry);
  });
  // The quotes are the fault, not a missing route: the value is shown as it arrived.
  assert.ok(message.indexOf('got "100"') !== -1, message);
  assert.ok(message.indexOf('a length sent as text') !== -1, message);
  assert.strictEqual(message.indexOf('is required'), -1, message);
});

test('a negative length keeps the sentence that names the sign', function () {
  const message = messageOf(function () {
    budget.opticalBudget(design({ cable: 'g652d-loose-12', lengthM: -5 }), registry);
  });
  assert.ok(message.indexOf('got -5') !== -1, message);
  assert.ok(message.indexOf('a negative length is not a short one') !== -1, message);
  assert.strictEqual(message.indexOf('is required'), -1, message);
});

test('a project budget still names the span, not the design it built from it', function () {
  // The project reader turns `design.spans[0]...` into the file's own sentence, and that rewrite is
  // keyed on the refusal's prefix. A changed wording must not leak the design wrapper onto the row.
  const plant = {
    id: 'p', name: 'No length',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-1ge', lat: 51.5005, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12' }]
  };
  const rows = engine.network.allOntBudgets(plant, registry, {});
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].error, 'span "s1" has no measured length - measure the route in metres');
});

done();
