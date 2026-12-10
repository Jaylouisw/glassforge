'use strict';
// A refusal that names a model must quote it, never pose it after a fixed article.
//
// `validate`'s mirror rule and the budget's own sentence both read `... is a <model>`: a model slug
// spliced where a noun belongs. `engine/network.js` calls that splice out beside `trace` - "Quote the
// types rather than splicing one into a fixed article" - and gh#568/gh#569 fixed it for `update-node`,
// but these two sentences kept it. On the catalogue it reads badly on several ONT rows, because a
// model slug is not English and some begin with a vowel:
//
//   node "n5" is a adtran-sdx-630        (parts/ont/adtran-sdx-630.json)
//   ont  "n5" is a e2000-apc, ...        (the same shape, on a connector model)
//
// The two sentences now say `has model "<slug>"`, the shape `trace` answers a type with, so no model
// in the catalogue can produce `a adtran`, and the slug is quoted as a name rather than asserted as a
// kind of node (gh#579). This suite drives validate and the budget with *every* ONT model the
// catalogue holds, not one hand-picked row: a future part whose slug starts with any letter is the
// case that would regress.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// The shortest plant that is otherwise valid, so the one error or one budget row read here is the
// model-kind rule and not a neighbour.
function active(customerModel) {
  return {
    name: 'Model article',
    nodes: [
      { id: 'n1', type: 'headend', model: 'sfp-plus-10g-lr-10km', lat: 51.5, lon: -0.1 },
      { id: 'n5', type: 'ont', model: customerModel, lat: 51.5005, lon: -0.0998 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n5', cable: 'g657a2-drop-2', lengthM: 80 }
    ]
  };
}

const ontModels = registry.all('ont')
  .map(function (part) { return part.model; })
  .filter(function (model) { return !registry.has('transceiver', model); })
  .sort();

test('the catalogue holds vowel-leading ONT rows, the case this sentence is measured on', function () {
  // Read from the catalogue, never hand-written: if adtran-sdx-630 were removed the sweep below still
  // runs over whatever ONTs exist, and this line says the article case is still real.
  assert.ok(ontModels.length >= 5, 'the ONT catalogue is thinner than this suite assumes: ' + ontModels.join(', '));
  assert.ok(ontModels.some(function (m) { return /^[aeiou]/i.test(m); }),
    'no ONT model starts with a vowel, so this suite no longer measures the article: ' + ontModels.join(', '));
});

test('validate quotes the model for every ONT in the catalogue, never writing "is a <model>"', function () {
  for (const model of ontModels) {
    const result = engine.network.validate(active(model), registry);
    assert.strictEqual(result.ok, false, model + ' under a head-end root cannot terminate an optic pair');
    assert.strictEqual(result.errors.length, 1, model + ': ' + result.errors.join(' | '));
    const message = result.errors[0];
    assert.ok(message.indexOf('node "n5" has model "' + model + '"') !== -1, message);
    assert.ok(message.indexOf('is a ' + model) === -1, 'a model posed after a fixed article, again: ' + message);
    assert.ok(message.indexOf('needs a transceiver at the customer end, not an ONT') !== -1, message);
  }
});

test('the budget row quotes the model for every ONT in the catalogue the same way', function () {
  for (const model of ontModels) {
    const plant = active(model);
    const rows = engine.network.allOntBudgets({ nodes: plant.nodes, spans: plant.spans }, registry, {});
    assert.strictEqual(rows.length, 1, model + ' should budget to one row');
    assert.ok(rows[0].error, model + ' is not a transceiver, so the row is an error');
    assert.ok(rows[0].error.indexOf('ont "n5" has model "' + model + '"') !== -1, rows[0].error);
    assert.ok(rows[0].error.indexOf('is a ' + model) === -1, 'a model posed after a fixed article, again: ' + rows[0].error);
    assert.ok(rows[0].error.indexOf('which is not a transceiver') !== -1, rows[0].error);
  }
});

test('the count beside a quoted model counts customers, not models', function () {
  // Three ONT rows under one head-end root answer one sentence: the first node, quoted, then the count
  // of the others - `(and 2 more nodes)`. With the model in quotes, a bare `and 2 more` sat beside it
  // and read as two more models.
  const plant = active('adtran-sdx-630');
  plant.nodes.push({ id: 'n6', type: 'ont', model: 'gpon-ont-1ge', lat: 51.501, lon: -0.1 });
  plant.nodes.push({ id: 'n7', type: 'ont', model: 'uf-instant', lat: 51.502, lon: -0.1 });
  plant.spans.push({ id: 's2', from: 'n1', to: 'n6', cable: 'g657a2-drop-2', lengthM: 80 });
  plant.spans.push({ id: 's3', from: 'n1', to: 'n7', cable: 'g657a2-drop-2', lengthM: 80 });
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.errors.length, 1, result.errors.join(' | '));
  assert.ok(result.errors[0].indexOf('node "n5" has model "adtran-sdx-630" (and 2 more nodes)') !== -1,
    result.errors[0]);
});

test('the mirror direction is untouched: an ONT model under an OLT still validates', function () {
  // The wording change must not turn the mirror rule into a second rule: the model refused under a
  // head-end root is the customer end an OLT needs.
  //
  // This fixture used to be `adtran-sdx-630`, and the assertion ran over *any* ONT model - which was
  // the letter of the rule and not its intent: adtran-sdx-630 is an xgs-pon ONT, so this test used
  // to pin that an ONT of another PON validates clean under a gpon OLT. It does not (the budget
  // refused exactly that pair, one row per ONT, and the plant saved anyway). The ONT here is now one
  // of the root OLT's own PON; `test/validate-pon-type-mismatch.test.js` is where the type is the
  // subject, by node and by model.
  const plant = active('gpon-ont-4ge');
  plant.nodes[0] = { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 };
  const result = engine.network.validate(plant, registry);
  assert.deepStrictEqual(result.errors, [], result.errors.join(' | '));
});

done();
