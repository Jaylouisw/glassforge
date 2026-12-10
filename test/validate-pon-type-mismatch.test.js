'use strict';
// A PON's type is the root OLT's, and an ONT of another type cannot hear it.
//
// SPEC §1 says the root picks the technology, and the validator has refused a customer end of the
// wrong model *kind* since gh#335 ("a PON plant needs ONT models at the customer end, not
// transceivers"). The kind was the whole of the rule: an ONT model of a different PON - an xgs-pon
// ONT under a gpon OLT - validated clean, saved with a 200 and priced a cable BOM, and only the
// budget refused it, one row per ONT. A gpon OLT launches downstream at 1490 nm into a receiver that
// reads 1577, so the path cannot light; the file was on disk and the purchase order read complete
// before anything said so. Refused at the write gate, by node and model, as an error - the place and
// the reason gh#335's mirror rule already uses - with the budget's own sentence inside it.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** The shortest plant that is otherwise valid: one root, one customer, one measured span. */
function plant(oltModel, ontModel) {
  return {
    name: 'PON type',
    nodes: [
      { id: 'n1', type: 'olt', model: oltModel, lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: ontModel, lat: 51.501, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 }]
  };
}

test('an xgs-pon ONT under a gpon OLT is refused, naming the node, the model and both types', function () {
  const result = engine.network.validate(plant('gpon-c-plus-8', 'xgs-pon-ont-1xge'), registry);
  assert.strictEqual(result.ok, false, 'a gpon OLT cannot serve an xgs-pon ONT');
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  const message = result.errors[0];
  // The node and the model, the shape `validate` uses for every model fault (gh#579).
  assert.ok(message.indexOf('node "n2" has model "xgs-pon-ont-1xge"') !== -1, message);
  // The OLT it is under, so the remedy is obvious without opening the file.
  assert.ok(message.indexOf('gpon-c-plus-8') !== -1, message);
  // The budget's own sentence, verbatim: one fact, two surfaces.
  assert.ok(message.indexOf('the OLT is gpon and the ONT is xgs-pon - they cannot share a PON') !== -1, message);
});

test('the mirror is refused too: a gpon ONT under an xgs-pon OLT', function () {
  const result = engine.network.validate(plant('xgs-pon-n2-16', 'gpon-ont-4ge'), registry);
  assert.strictEqual(result.ok, false, 'an xgs-pon OLT cannot serve a gpon ONT');
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  assert.ok(result.errors[0].indexOf('the OLT is xgs-pon and the ONT is gpon - they cannot share a PON') !== -1,
    result.errors[0]);
});

test('the rule is exact: xg-pon and xgs-pon are different PONs', function () {
  // Not "both are 10G". An xg-pon ONT is a 2.5G/10G part with its own class budget (N1 29 dB) and
  // windows, and the budget already compares the two fields exactly; a rule that pooled the 10G
  // families would budget a plant the budget refuses.
  const result = engine.network.validate(plant('xgs-pon-n2-16', 'xg-pon-ont-1xge'), registry);
  assert.strictEqual(result.ok, false, 'xg-pon is not xgs-pon');
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  assert.ok(result.errors[0].indexOf('the OLT is xgs-pon and the ONT is xg-pon') !== -1, result.errors[0]);
});

test('an ONT of the root OLT\'s own type validates, under either PON', function () {
  const gpon = engine.network.validate(plant('gpon-c-plus-8', 'gpon-ont-4ge'), registry);
  assert.deepStrictEqual(gpon.errors, [], gpon.errors.join(' | '));
  const xgs = engine.network.validate(plant('xgs-pon-n2-16', 'xgs-pon-ont-1xge'), registry);
  assert.deepStrictEqual(xgs.errors, [], xgs.errors.join(' | '));
});

test('a second mismatched ONT is a count on one sentence, not a second entry', function () {
  const p = plant('gpon-c-plus-8', 'xgs-pon-ont-1xge');
  p.nodes.push({ id: 'n3', type: 'ont', model: 'nokia-xs-010s-q', lat: 51.502, lon: -0.1 });
  p.spans.push({ id: 's2', from: 'n1', to: 'n3', cable: 'g652d-loose-12', lengthM: 100 });
  const result = engine.network.validate(p, registry);
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  assert.ok(result.errors[0].indexOf('(and 1 more node)') !== -1, result.errors[0]);
});

test('the write gate refuses it, so the plant is never saved and priced before the budget objects', function () {
  // `project.check` is validate plus the project's own field rules, and both ops and PUT call it.
  // Before this rule the file saved with a 200, `/bom` priced the cable, and only
  // `/api/projects/:id/budget` named the fact - one row per ONT (gh#335's shape).
  const p = plant('gpon-c-plus-8', 'xgs-pon-ont-1xge');
  p.id = 'p1';
  p.history = [];
  const check = engine.project.check(p, registry);
  assert.strictEqual(check.ok, false);
  assert.ok(check.errors.some(function (e) {
    return e.indexOf('the OLT is gpon and the ONT is xgs-pon - they cannot share a PON') !== -1;
  }), check.errors.join(' | '));
  // And the budget says the same thing, so the gate never refuses a plant the budget would accept.
  const budget = engine.network.allOntBudgets({ nodes: p.nodes, spans: p.spans }, registry, {});
  assert.ok(budget[0].error && budget[0].error.indexOf('the OLT is gpon and the ONT is xgs-pon') !== -1,
    budget[0].error);
});

done();
