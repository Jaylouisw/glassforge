'use strict';
// The root's technology picks the customer end's model *kind* - and the gate kept only half the rule.
//
// SPEC 1's table says `olt` -> an `ont` model and `headend` -> a `transceiver` model, and the
// validator has always refused a transceiver under an OLT ("a PON plant needs ONT models at the
// customer end, not transceivers"). The mirror was missing: an ONT model under a head-end root
// validated clean, saved with a 200, priced a cable BOM - and then the project budget failed every
// row with `is not a transceiver - an active network needs optics at both ends` (gh#335). The file was
// on disk and the purchase order read complete before anything said the path cannot light, so the
// rule is enforced where its mirror already is: at the write gate, as an error.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// The shortest plant that is otherwise valid: one root, one customer, one measured span. Each test
// changes only the two models, so the one error it reads is the rule being tested and not a neighbour.
function plant(rootType, rootModel, customerModel) {
  return {
    name: 'Model kind',
    nodes: [
      { id: 'n1', type: rootType, model: rootModel, lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: customerModel, lat: 51.501, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 }
    ]
  };
}

test('an active plant refuses an ONT model at the customer end, naming the node and the model', function () {
  const result = engine.network.validate(plant('headend', 'sfp-plus-10g-lr-10km', 'gpon-ont-4ge'), registry);
  assert.strictEqual(result.ok, false, 'an ONT under a head-end root cannot terminate an optic pair');
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  const message = result.errors[0];
  assert.ok(message.indexOf('needs a transceiver at the customer end, not an ONT') !== -1, message);
  // The model is quoted, not spliced after a fixed `a` (gh#579): `is a ` + model reads
  // `is a adtran-sdx-630` on the vowel-initial rows a planner actually meets.
  assert.ok(message.indexOf('node "n2" has model "gpon-ont-4ge"') !== -1, 'the offending node and model are named: ' + message);
  // The reason, not only the verdict: the root type is what picks the budget, so the sentence says so.
  assert.ok(message.indexOf('a head end budgets an optic pair') !== -1, message);
});

test('the PON direction of the same rule still refuses a transceiver at the customer end', function () {
  // The rule's other half, and its first test: validate has refused this since the technology split
  // and no suite asserted the sentence, so a change here could have removed it silently.
  const result = engine.network.validate(plant('olt', 'gpon-b-plus-8', 'sfp-plus-10g-lr-10km'), registry);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  assert.strictEqual(result.errors[0], 'a PON plant needs ONT models at the customer end, not transceivers');
});

test('a customer model that matches its root validates, under either technology', function () {
  // The rule is about the pair, not about either model: a transceiver is the customer end of an active
  // plant and gpon-ont-4ge is the customer end of a PON, so each is refused under the other root and
  // accepted under its own. A check that refused a model outright would fail this test.
  const active = engine.network.validate(plant('headend', 'sfp-plus-10g-lr-10km', 'sfp-plus-10g-er-40km'), registry);
  assert.deepStrictEqual(active.errors, [], active.errors.join(' | '));
  const pon = engine.network.validate(plant('olt', 'gpon-b-plus-8', 'gpon-ont-4ge'), registry);
  assert.deepStrictEqual(pon.errors, [], pon.errors.join(' | '));
});

test('a second offending customer is a count on one sentence, not a second entry', function () {
  // The sibling rules in this file report one sentence per shape (the leaf rule, the strand ledger),
  // because a list that repeats one fault buries the next: an estate wired with ONT models under an
  // active root would otherwise answer thirty times before naming the splitter it also lacks.
  const p = plant('headend', 'sfp-plus-10g-lr-10km', 'gpon-ont-4ge');
  p.nodes.push({ id: 'n3', type: 'ont', model: 'gpon-ont-1ge', lat: 51.502, lon: -0.1 });
  p.spans.push({ id: 's2', from: 'n1', to: 'n3', cable: 'g652d-loose-12', lengthM: 100 });
  const result = engine.network.validate(p, registry);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  assert.ok(result.errors[0].indexOf('node "n2" has model "gpon-ont-4ge" (and 1 more)') !== -1, result.errors[0]);
});

test('a vowel-initial model is quoted, so no surface reads "is a adtran-sdx-630"', function () {
  // (gh#579) The catalogue carries models that start with a vowel - `adtran-sdx-630` is an ONT row
  // whose slug begins with one - and both sentences used to pose the slug after a fixed `a`:
  // `node "n5" is a adtran-sdx-630`. The unquoted model also read as a kind of node rather than the
  // model the node carries, so the fix is the shape `trace` already uses: name the field, quote it.
  const p = plant('headend', 'sfp-plus-10g-lr-10km', 'adtran-sdx-630');
  const result = engine.network.validate(p, registry);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  assert.ok(result.errors[0].indexOf('node "n2" has model "adtran-sdx-630"') !== -1, result.errors[0]);
  assert.ok(result.errors[0].indexOf('is a adtran') === -1, 'the model is spliced after a fixed article: ' + result.errors[0]);

  // The budget's own sentence is the same fact, so the two surfaces cannot drift apart.
  const budget = engine.network.allOntBudgets(p, registry, {});
  assert.ok(budget[0].error, JSON.stringify(budget[0]));
  assert.ok(budget[0].error.indexOf('ont "n2" has model "adtran-sdx-630", which is not a transceiver') !== -1,
    budget[0].error);
  assert.ok(budget[0].error.indexOf('is a adtran') === -1, 'the model is spliced after a fixed article: ' + budget[0].error);
});

test('the write gate refuses it, so the plant is never saved and priced before the budget objects', function () {
  // The ops and PUT endpoints both call project.check, which is validate plus the project's own field
  // rules. The bug was that those answered 200, the BOM priced the plant, and only the budget refused
  // it - one row per customer. The gate has to answer first, and with the same fact.
  const p = plant('headend', 'sfp-plus-10g-lr-10km', 'gpon-ont-4ge');
  p.id = 'p1';
  p.history = [];
  const check = engine.project.check(p, registry);
  assert.strictEqual(check.ok, false);
  assert.ok(check.errors.some(function (e) { return e.indexOf('needs a transceiver at the customer end') !== -1; }),
    check.errors.join(' | '));
  // The budget's own sentence is the same fact, so the two surfaces cannot drift apart: the gate says
  // it before the file is written, and the budget would have said it one row at a time afterwards.
  const budget = engine.network.allOntBudgets({ nodes: p.nodes, spans: p.spans }, registry, {});
  assert.ok(budget[0].error && budget[0].error.indexOf('ont "n2" has model "gpon-ont-4ge", which is not a transceiver') !== -1,
    budget[0].error);
});

done();
