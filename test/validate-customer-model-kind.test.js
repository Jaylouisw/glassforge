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
  // This assertion used to read `node "n2" is a gpon-ont-4ge`. That sentence posed a model slug after a
  // fixed `a`, which read `is a adtran-sdx-630` for the catalogue's vowel-leading ONT models (gh#579);
  // it now says `has model` and quotes the slug, the shape `trace` and `update-node` already use. The
  // fact asserted is unchanged: the offending node and the model it carries are both named.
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
  //
  // The fixture used to be `sfp-plus-10g-lr-10km` (1310 nm) against `sfp-plus-10g-er-40km`
  // (1550 nm), and it read `errors: []` only because the optic-pair rule did not exist yet: those two
  // optics cannot hear each other, and `/budget` refused the plant while this test called it valid
  // (gh#1014). Both ends are now 1550 nm optics of different reaches, so this test still asserts the
  // *kind* rule and nothing about the pair.
  const active = engine.network.validate(plant('headend', 'sfp-plus-10g-er-40km', 'sfp-plus-10g-zr-80km'), registry);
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
  // `(and 1 more)` became `(and 1 more node)`: with the model quoted, a bare `and 1 more` sat beside the
  // model and read as one more model rather than one more customer (gh#579).
  assert.ok(result.errors[0].indexOf('node "n2" has model "gpon-ont-4ge" (and 1 more node)') !== -1, result.errors[0]);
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
  assert.ok(budget[0].error && budget[0].error.indexOf('is not a transceiver') !== -1, budget[0].error);
});

done();
