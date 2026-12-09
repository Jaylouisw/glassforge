'use strict';
// A node saved with no `type` used to be answered by the type *lookup*, not by the key that is
// missing:
//
//   node "n2" has unknown type undefined - a node type is one of olt, headend, closure, splitter, ont.
//
// `undefined` is not a value the caller sent - `showValue(undefined)` is the four letters - and the
// sentence says the type is *unknown* when the truth is that it is *absent*. Every other structural
// field on the same gate already says which it is (`span "s1" has no cable model`, `node #1 has no
// id`), and gh#895/#951 settled the same question one reader over: a value the caller sent is
// quoted as the JSON that carried it, and a field that is not there is named as missing.
//
// The rule the fix follows is gh#517's (`measuredLengthProblem`): `undefined` and `null` are the two
// spellings this model has for "not set". Everything else - `""`, `0`, `false`, `5`, `{}`, `"spliter"`
// - arrived as a value and keeps `unknownTypeProblem`'s sentence, quote and remedy unchanged.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** A plant whose second node is built from `entry`, on top of one node the engine reads. */
function plantWith(entry) {
  return {
    name: 'p',
    nodes: [
      { id: 'o', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 },
      Object.assign({ id: 'n2', lat: 51.5, lon: -0.1 }, entry)
    ],
    spans: []
  };
}

function errorsFor(entry) {
  return engine.network.validate(plantWith(entry), registry).errors;
}

function onlyTypeError(entry) {
  const errors = errorsFor(entry);
  const hits = errors.filter(function (e) { return e.indexOf('node "n2" has ') === 0; });
  assert.strictEqual(hits.length, 1, 'one sentence about the node type, got: ' + JSON.stringify(errors));
  return hits[0];
}

test('a node with the `type` key absent is refused by the key it lacks', function () {
  const message = onlyTypeError({ model: 'gpon-ont-1ge' });
  assert.ok(message.indexOf('node "n2" has no type') === 0, 'names the field, not a value: ' + message);
  assert.ok(message.indexOf('undefined') === -1, 'never a value nobody sent: ' + message);
  assert.ok(message.indexOf('unknown type') === -1, 'absent is not unknown: ' + message);
  // The vocabulary is the remedy: the caller has to add one of these to the key.
  for (const type of engine.network.NODE_TYPES) {
    assert.ok(message.indexOf(type) !== -1, 'the remedy lists ' + type + ': ' + message);
  }
});

test('`null` is this model\'s other spelling of not set, so it is the same refusal', function () {
  const message = onlyTypeError({ type: null, model: 'gpon-ont-1ge' });
  assert.ok(message.indexOf('node "n2" has no type') === 0, message);
  assert.ok(message.indexOf('unknown type') === -1, message);
});

test('a plant saved without a type answers exactly one error, not a cascade', function () {
  const errors = errorsFor({ model: 'gpon-ont-1ge' });
  assert.strictEqual(errors.length, 1, 'one fault, one sentence: ' + JSON.stringify(errors));
  assert.strictEqual(engine.network.validate(plantWith({ model: 'gpon-ont-1ge' }), registry).ok, false);
});

test('an empty string was sent, so it is still quoted as an unknown type', function () {
  // A form that posts an untouched select sends `""`; that is a value, and gh#951 settled that a
  // value the caller sent is quoted rather than reported missing.
  const message = onlyTypeError({ type: '', model: 'gpon-ont-1ge' });
  assert.ok(message.indexOf('has unknown type ""') !== -1, message);
});

test('a near-miss type still gets its suggestion and its value quoted', function () {
  const message = onlyTypeError({ type: 'spliter', model: 'gpon-ont-1ge' });
  assert.ok(message.indexOf('has unknown type "spliter"') !== -1, message);
  assert.ok(message.indexOf('did you mean "splitter"?') !== -1, message);
});

test('a type the engine reads is still silent', function () {
  for (const type of engine.network.NODE_TYPES) {
    const entry = { type: type, model: type === 'olt' ? 'gpon-b-plus-8' : 'gpon-ont-1ge' };
    if (type === 'headend') entry.model = 'gpon-b-plus-8';
    const errors = errorsFor(entry);
    assert.strictEqual(errors.filter(function (e) { return e.indexOf('node "n2" has ') === 0; }).length, 0,
      type + ' is a type the engine reads: ' + JSON.stringify(errors));
  }
});

done();
