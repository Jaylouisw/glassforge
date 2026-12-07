'use strict';
// A node type the engine does not read is refused once, in `validate`, and the sentence is what the
// plant's own `errors`, the `PUT` refusal and the printed plan all show. It used to name no remedy
// and no vocabulary (#584):
//
//   node "x" has unknown type "transceiver"
//
// `transceiver` is not a made-up word - `GLOSSARY.md` calls an active network's customer end that, and
// says the node type is `ont` in both. `spliter` is one keystroke from a type the engine reads, and
// `{}` was rendered by string concatenation as `[object Object]`, a shape no other refusal in this
// repo will show a caller. The rule the fix follows is the one gh#568/#575/#579 followed: name the
// value, name the remedy, and never invent a remedy for a word that is only wrong.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function plantWith(type) {
  return {
    name: 'p',
    nodes: [
      { id: 'o', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'x', type: type, model: 'gpon-ont-1ge', lat: 51.5, lon: -0.1 }
    ],
    spans: []
  };
}

function typeRefusal(type) {
  const errors = engine.network.validate(plantWith(type), registry).errors;
  const hit = errors.filter(function (e) { return e.indexOf('node "x" has unknown type') === 0; });
  assert.strictEqual(hit.length, 1, 'one refusal for the type, got: ' + JSON.stringify(errors));
  return hit[0];
}

test('a near-miss type names the type that was meant', function () {
  const message = typeRefusal('spliter');
  assert.ok(message.indexOf('"spliter"') !== -1, 'the value as sent: ' + message);
  assert.ok(message.indexOf('did you mean "splitter"?') !== -1, message);
});

test('`transceiver` is a model on an ont node, and the refusal says so', function () {
  const message = typeRefusal('transceiver');
  assert.ok(message.indexOf('model') !== -1, 'names the remedy: ' + message);
  assert.ok(message.indexOf('"ont"') !== -1, 'names the node type it belongs on: ' + message);
  // It is not a typo of any type, so it must not claim to be one.
  assert.ok(message.indexOf('did you mean') === -1, message);
});

test('the refusal names every type a node may have', function () {
  // `ONU` is the word a PON engineer reaches for, and it is three letters, below the floor where
  // `suggestField` will call anything a near miss - so the vocabulary is the only remedy this one
  // gets, and it has to be complete or a caller is sent looking in the docs.
  const message = typeRefusal('ONU');
  assert.ok(message.indexOf('did you mean') === -1, 'three letters is not a near miss: ' + message);
  for (const type of engine.network.NODE_TYPES) {
    assert.ok(message.indexOf(type) !== -1, 'the types it reads include ' + type + ': ' + message);
  }
});

test('a type that is not a string is quoted as JSON, never "[object Object]"', function () {
  const message = typeRefusal({});
  assert.ok(message.indexOf('{}') !== -1, message);
  assert.ok(message.indexOf('[object Object]') === -1, message);
  // A number is a JSON value too, and it used to read as the text "5" in quotes, as if it were a type.
  assert.ok(typeRefusal(5).indexOf(' has unknown type 5 ') !== -1, typeRefusal(5));
});

test('a type the engine reads is not refused at all', function () {
  // The guard is a refusal, not a warning: the five legal types stay silent, or the remedy sentence
  // would appear on every saved plant.
  for (const type of ['olt', 'headend', 'closure', 'splitter', 'ont']) {
    const errors = engine.network.validate(plantWith(type), registry).errors;
    assert.strictEqual(errors.filter(function (e) { return e.indexOf('unknown type') !== -1; }).length, 0,
      type + ' is a type the engine reads: ' + JSON.stringify(errors));
  }
});

done();
