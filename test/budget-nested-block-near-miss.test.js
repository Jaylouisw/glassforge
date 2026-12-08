'use strict';
// A near miss *inside* a design block is refused by name, not read as a field that went missing.
//
// The budget's top level has refused a near miss by name since gh#137/#192, and the entry lists one
// level down (`splices[]`, `splitters[]`, `thirdParty[]`, `connectors`) after them. The two blocks
// every budget is built from - the ends (`olt`, `ont`, `headEnd`, `cpe`) and the span entries - had
// no guard, so a one-key slip was read as an absence. Measured on this engine on a 15 km GPON B+
// design (g652d-loose-12, 3.30 dB of fibre at 1490 nm):
//
//   { olt: { modle: 'gpon-b-plus-8' } }          `design.olt.model is required` - a model the
//                                               caller wrote, reported as one they did not
//   { spans: [{ cable: 'g652d-loose-12',
//               lengthm: 15000 }] }              `design.spans[0].lengthM must be a non-negative
//                                               number of metres and got undefined - a length sent
//                                               as text is not a route nobody measured` - it names
//                                               the symptom (a missing length) and guesses at the
//                                               cause (text) instead of naming the key
//   { spans: [{ cable: 'g652d-loose-12',
//               lengthM: 1000, lengthm: 15000 }] }  `200`, priced on 1.00 km - the second length
//                                               dropped, and nothing in the answer says which of
//                                               the two the budget read
//
// The last row is the one that matters: an answer computed from a figure the caller did not mean is
// worse than a refusal, because every verdict in it looks complete.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// 15.0 km g652d-loose-12 @ 1490 nm: 15.0 x 0.22 = 3.30 dB.
function longPon(overrides) {
  return Object.assign({
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 15000 }]
  }, overrides || {});
}

function messageOf(fn) {
  try { fn(); } catch (err) { return err instanceof TypeError ? err.message : 'not a TypeError: ' + err.message; }
  return '';
}

test('a span `lengthm` is refused, naming the field that was meant', function () {
  const message = messageOf(function () {
    budget.opticalBudget(longPon({ spans: [{ cable: 'g652d-loose-12', lengthm: 15000 }] }), registry);
  });
  assert.ok(message.indexOf('design.spans[0]') !== -1, 'it names the entry: ' + message);
  assert.ok(message.indexOf('"lengthm"') !== -1, 'it quotes the key the caller sent: ' + message);
  assert.ok(message.indexOf('did you mean "lengthM"') !== -1, 'and the one that was meant: ' + message);
  assert.strictEqual(message.indexOf('got undefined'), -1,
    'the caller did write a length, so the refusal is not about a missing one: ' + message);
});

test('a span `cabel` is refused by the same rule', function () {
  const message = messageOf(function () {
    budget.opticalBudget(longPon({ spans: [{ cabel: 'g652d-loose-12', lengthM: 15000 }] }), registry);
  });
  assert.ok(message.indexOf('"cabel"') !== -1, message);
  assert.ok(message.indexOf('did you mean "cable"') !== -1, message);
});

test('a correctly spelled length beside a misspelt one is refused, not priced from one of them', function () {
  // The silent case: both keys are present, so the engine read `lengthM` and dropped `lengthm` with
  // no word. 1.00 km priced where the caller also wrote 15.00 km is an answer that cannot be trusted
  // in either direction, so it is a refusal.
  const message = messageOf(function () {
    budget.opticalBudget(longPon({
      spans: [{ cable: 'g652d-loose-12', lengthM: 1000, lengthm: 15000 }]
    }), registry);
  });
  assert.ok(message.indexOf('"lengthm"') !== -1, message);
  assert.ok(message.indexOf('did you mean "lengthM"') !== -1, message);
});

test('an `olt` block whose `model` is one swap off is refused by name, not as a missing model', function () {
  const message = messageOf(function () {
    budget.opticalBudget(longPon({ olt: { modle: 'gpon-b-plus-8' } }), registry);
  });
  assert.ok(message.indexOf('design.olt') !== -1, message);
  assert.ok(message.indexOf('"modle"') !== -1, message);
  assert.ok(message.indexOf('did you mean "model"') !== -1, message);
  assert.notStrictEqual(message, 'design.olt.model is required',
    'a typo is not the same fault as an end with no model, so it does not answer that sentence');
});

test('an `ont` block is refused by the same rule', function () {
  const message = messageOf(function () {
    budget.opticalBudget(longPon({ ont: { modle: 'gpon-ont-1ge' } }), registry);
  });
  assert.ok(message.indexOf('"modle"') !== -1, message);
  assert.ok(message.indexOf('did you mean "model"') !== -1, message);
});

test('the active budget refuses a misspelt `headEnd` optic the same way', function () {
  const message = messageOf(function () {
    budget.pointToPoint({
      headEnd: { modle: 'sfp-plus-10g-lr-10km' },
      cpe: { model: 'sfp-plus-10g-lr-10km' },
      spans: []
    }, registry);
  });
  assert.ok(message.indexOf('"modle"') !== -1, message);
  assert.ok(message.indexOf('did you mean "model"') !== -1, message);
});

test('an end with no model at all still answers the sentence the docs quote', function () {
  // The guard is narrow: `olt: {}` really is an end with no model, and that sentence is pinned by
  // `test/budget-end-shape-refusal.test.js` and quoted in docs/API.md.
  const message = messageOf(function () { budget.opticalBudget(longPon({ olt: {} }), registry); });
  assert.strictEqual(message, 'design.olt.model is required');
});

test('a span with an unrelated key still budgets, unchanged', function () {
  // Only a near miss of a field the entry is read through is refused; a caller's own note is not a
  // typo, and refusing it would make the budget unusable for a planner carrying their own metadata.
  const plain = budget.opticalBudget(longPon(), registry);
  const annotated = budget.opticalBudget(longPon({
    spans: [{ cable: 'g652d-loose-12', lengthM: 15000, note: 'drawn on the 2026 survey' }],
    olt: { model: 'gpon-b-plus-8', name: 'Head end A' }
  }), registry);
  close(annotated.odnLossDb, plain.odnLossDb, 0.001, 'same ODN loss with and without the extra keys');
  assert.strictEqual(annotated.verdict, plain.verdict);
});

done();
