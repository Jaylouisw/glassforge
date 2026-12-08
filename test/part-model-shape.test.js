'use strict';
// A part model is a string (`MODEL_RE`), and every reader used to stringify whatever arrived into a
// lookup. `{ model: 'gpon-c-plus-8' }` became `"[object Object]"` - a value nobody typed - and
// `['gpon-c-plus-8']` became `"gpon-c-plus-8"`, a real model reported as one the catalogue does not
// have. The create's `olt` field was fixed for exactly this (see `api-create-olt-shape.test.js`);
// the plant validator and the auto-design `pon` block were not, so `/ops`, `PUT`, the printed plan
// and `POST /api/design/synthesise` all still answered the shape that way.
//
// Measured on main at 24ac16a: `POST /api/design/synthesise` with `pon: { ont: { model: ... } }`
// answered **200** (`ok: false`, every candidate infeasible on a node whose model reads
// "[object Object]"), and the same body with `pon: { olt: [...] }` answered
// `400 unknown olt model "gpon-c-plus-8"` - a model that exists, reported missing.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** OLT -> closure -> ONT; `overrides` replaces the first node or span for one case. */
function plant(overrides) {
  const o = overrides || {};
  return {
    name: 'Shape',
    nodes: [
      Object.assign({ id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 }, o.root || {}),
      Object.assign({ id: 'n2', type: 'closure', model: 'mufa-inline-24', name: 'Box', lat: 51.5005, lon: -0.1 }, o.middle || {}),
      Object.assign({ id: 'n3', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa', lat: 51.501, lon: -0.1 }, o.leaf || {})
    ],
    spans: [
      Object.assign({ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 }, o.span1 || {}),
      Object.assign({ id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 20 }, o.span2 || {})
    ]
  };
}

function designError(pon) {
  return throws(function () {
    engine.design.synthesise(
      [{ label: 'A', lat: 51.5, lon: -0.1 }, { label: 'B', lat: 51.5003, lon: -0.1 }],
      { headEnd: { lat: 51.4995, lon: -0.1 }, technology: 'pon', pon: pon },
      registry);
  }, 'pon.', 'design pon ' + JSON.stringify(pon));
}

test('a node model that arrived as an object is refused by name, not as "[object Object]"', function () {
  const result = engine.network.validate(plant({ root: { model: { model: 'gpon-c-plus-8' } } }), registry);
  assert.strictEqual(result.ok, false);
  const message = result.errors.join('\n');
  assert.strictEqual(message.indexOf('[object Object]'), -1, message);
  assert.ok(message.indexOf('node "n1"') !== -1, 'the refusal names the node: ' + message);
  assert.ok(message.indexOf('gpon-c-plus-8') !== -1, 'the refusal names the model the caller meant: ' + message);
  assert.strictEqual(message.indexOf('unknown olt model'), -1,
    'the model exists; the shape around it is the fault, not the model: ' + message);
});

test('a node model that arrived in a list is not a real model reported missing', function () {
  const result = engine.network.validate(plant({ root: { model: ['gpon-c-plus-8'] } }), registry);
  assert.strictEqual(result.ok, false);
  const message = result.errors.join('\n');
  assert.strictEqual(message.indexOf('unknown olt model'), -1,
    'a list is not a model name, and reading one out of it reports an existing model as unknown: ' + message);
  assert.ok(message.indexOf('node "n1"') !== -1, message);
  assert.ok(message.indexOf('a list') !== -1, 'the refusal names the shape it got: ' + message);
  assert.ok(message.indexOf('"gpon-c-plus-8"') !== -1, 'and the model the list held: ' + message);
});

test('a node model that arrived as a number is refused as a shape', function () {
  const result = engine.network.validate(plant({ root: { model: 8 } }), registry);
  assert.strictEqual(result.ok, false);
  const message = result.errors.join('\n');
  assert.strictEqual(message.indexOf('[object Object]'), -1, message);
  assert.ok(message.indexOf('a number') !== -1, 'the refusal names the shape it got: ' + message);
});

test('a span cable that arrived as an object is refused by name, not as "[object Object]"', function () {
  const result = engine.network.validate(plant({ span1: { cable: { model: 'g652d-loose-12' } } }), registry);
  assert.strictEqual(result.ok, false);
  const message = result.errors.join('\n');
  assert.strictEqual(message.indexOf('[object Object]'), -1, message);
  assert.ok(message.indexOf('span "s1"') !== -1, 'the refusal names the span: ' + message);
  assert.ok(message.indexOf('g652d-loose-12') !== -1, 'the refusal names the cable the caller meant: ' + message);
  assert.strictEqual(message.indexOf('unknown cable model'), -1, message);
});

test('a span cable that arrived in a list is not a real model reported missing', function () {
  const result = engine.network.validate(plant({ span1: { cable: ['g652d-loose-12'] } }), registry);
  assert.strictEqual(result.ok, false);
  const message = result.errors.join('\n');
  assert.strictEqual(message.indexOf('unknown cable model'), -1, message);
  assert.ok(message.indexOf('span "s1"') !== -1, message);
  assert.ok(message.indexOf('"g652d-loose-12"') !== -1, message);
});

test('a valid plant is unchanged - a model is a string, and the strings still validate', function () {
  const result = engine.network.validate(plant(), registry);
  assert.deepStrictEqual(result.errors, []);
  assert.deepStrictEqual(result.warnings, []);
});

test('a registry lookup reads an object or list model back, never "[object Object]"', function () {
  const object = throws(function () { registry.get('cable', { model: 'g652d-loose-12' }); },
    'g652d-loose-12', 'object model lookup');
  assert.strictEqual(object.message.indexOf('[object Object]'), -1, object.message);
  const list = throws(function () { registry.get('olt', ['gpon-c-plus-8']); }, 'gpon-c-plus-8', 'list model lookup');
  assert.strictEqual(list.message.indexOf('unknown olt model "gpon-c-plus-8"'), -1,
    'a real model must not be reported missing because it arrived in a list: ' + list.message);
  // The unknown-string refusal is unchanged: it is the sentence SPEC section 8 documents.
  const text = throws(function () { registry.get('cable', 'nope-9000'); }, 'unknown cable model "nope-9000"', 'string model lookup');
  assert.ok(text.message.indexOf('known models: ') !== -1, text.message);
});

function design(pon) {
  return engine.design.synthesise(
    [{ label: 'A', lat: 51.5, lon: -0.1 }, { label: 'B', lat: 51.5003, lon: -0.1 }],
    { headEnd: { lat: 51.4995, lon: -0.1 }, technology: 'pon', pon: pon },
    registry);
}

function designError(pon) {
  return throws(function () { design(pon); }, 'pon.', 'design pon ' + JSON.stringify(pon));
}

test('an object OLT in the pon block is refused, naming pon.olt and the model', function () {
  const err = designError({ olt: { model: 'gpon-c-plus-8' } });
  assert.ok(err instanceof TypeError, 'caller input is a TypeError (the API answers 400)');
  assert.strictEqual(err.message.indexOf('[object Object]'), -1, err.message);
  assert.ok(err.message.indexOf('pon.olt') !== -1, 'the refusal names the field: ' + err.message);
  assert.ok(err.message.indexOf('gpon-c-plus-8') !== -1, 'and the model the caller meant: ' + err.message);
});

test('a list OLT in the pon block is refused by the design, not as an unknown model', function () {
  const err = designError({ olt: ['gpon-c-plus-8'] });
  assert.ok(err.message.indexOf('pon.olt') !== -1, err.message);
  assert.strictEqual(err.message.indexOf('unknown olt model'), -1, err.message);
  assert.ok(err.message.indexOf('"gpon-c-plus-8"') !== -1, err.message);
});

test('an object ONT in the pon block is refused, not answered 200 with no winner', function () {
  const err = designError({ ont: { model: 'gpon-ont-4ge' } });
  assert.ok(err.message.indexOf('pon.ont') !== -1, err.message);
  assert.strictEqual(err.message.indexOf('[object Object]'), -1, err.message);
});

test('a blank ONT in the pon block is refused, naming the field and the value', function () {
  const err = designError({ ont: '' });
  assert.ok(err.message.indexOf('pon.ont') !== -1, err.message);
  assert.ok(err.message.indexOf('empty string') !== -1, err.message);
});

test('the documented string form still designs a PON', function () {
  const result = design({ olt: 'gpon-c-plus-8', ont: 'gpon-ont-4ge' });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.technology, 'pon');
});

done();
