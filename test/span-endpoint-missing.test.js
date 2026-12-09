'use strict';
// A span with no `from` or no `to` is refused by the field it lacks - not as a node id that arrived as
// the word "undefined", and not as a self-loop.
//
// `validate` read `span.from` straight into the id lookup, so a saved span with the key absent was
// answered `span "s1" starts at unknown node undefined - a node is named by its id, a string such as
// "n1"`: a sentence about a value no caller sent. `showValue(undefined)` is the text `undefined`, and
// the write gate is the only place a hand-edited file or a `PUT` body reaches, so the caller was told
// to check an id that is not in their file instead of the key they forgot.
//
// Worse, the self-loop check compared the two ends before asking whether either was a node:
// `undefined === undefined` is true, so the same span was ALSO refused with `span "s1" connects a node
// to itself` - a statement about the plant's topology that the plant does not make.
//
// `add-span` has refused the absent pair since the op was written (`span.from and span.to are
// required`), and a span that really joins one node to itself is still refused - that check moves
// behind the id lookup, where "the same node" means a node the plant has.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** A two-node plant; `spans` is whatever the case under test writes. */
function plant(spans) {
  return {
    name: 'Endpoints',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge' }
    ],
    spans: spans
  };
}

function errorsFor(span) {
  const checked = engine.network.validate(plant([span]), registry);
  assert.strictEqual(checked.ok, false, 'the plant is refused, not saved');
  return checked.errors;
}

function has(errors, needle) {
  return errors.filter(function (e) { return e.indexOf(needle) !== -1; });
}

test('a span with no "from" is refused by the field it lacks', function () {
  const errors = errorsFor({ id: 's1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 });
  assert.strictEqual(errors.length, 1, 'one fault, one sentence: ' + JSON.stringify(errors));
  assert.strictEqual(has(errors, 'span "s1" has no from').length, 1, errors[0]);
  // The two shapes that made this hard to read: a value that never arrived, and a topology that is fine.
  assert.strictEqual(errors[0].indexOf('undefined'), -1, 'never "unknown node undefined": ' + errors[0]);
  assert.strictEqual(has(errors, 'connects a node to itself').length, 0,
    'a span with no endpoints does not join a node to itself: ' + errors[0]);
});

test('a span with no "to" is refused by the field it lacks', function () {
  const errors = errorsFor({ id: 's1', from: 'n1', cable: 'g652d-loose-12', lengthM: 100 });
  assert.strictEqual(errors.length, 1, JSON.stringify(errors));
  assert.strictEqual(has(errors, 'span "s1" has no to').length, 1, errors[0]);
  assert.strictEqual(errors[0].indexOf('undefined'), -1, errors[0]);
  assert.strictEqual(has(errors, 'connects a node to itself').length, 0, errors[0]);
});

test('a span with neither end names both once, and is still not a self-loop', function () {
  const errors = errorsFor({ id: 's1', cable: 'g652d-loose-12', lengthM: 100 });
  assert.strictEqual(errors.length, 1, 'the pair is one fault, not three: ' + JSON.stringify(errors));
  assert.strictEqual(has(errors, 'span "s1" has no from or to').length, 1, errors[0]);
  assert.strictEqual(has(errors, 'connects a node to itself').length, 0, errors[0]);
});

test('a span that really joins one node to itself is still refused, once', function () {
  // The rule the fix must not lose: both ends name a node the plant has, and it is the same one.
  const errors = errorsFor({ id: 's1', from: 'n2', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 });
  assert.strictEqual(errors.length, 1, JSON.stringify(errors));
  assert.strictEqual(has(errors, 'connects a node to itself').length, 1, errors[0]);
});

test('an end that names a node the plant lacks still quotes the id that was sent', function () {
  // Nothing about a present-but-wrong id moves: the caller typed "n9" and has to see "n9".
  const errors = errorsFor({ id: 's1', from: 'n9', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 });
  assert.strictEqual(errors.length, 1, JSON.stringify(errors));
  assert.strictEqual(has(errors, 'starts at unknown node "n9"').length, 1, errors[0]);
});

test('null and the empty string are told apart: null is not set, an empty id is a value', function () {
  // `add-span` treats null as the untouched form (`!input.from`), and the model stores "not set" as
  // null everywhere else, so null is a missing end. An empty string is a value the caller sent, and
  // the sentence for it quotes the id - the same distinction `measuredLengthProblem` draws.
  const nullEnd = errorsFor({ id: 's1', from: null, to: 'n2', cable: 'g652d-loose-12', lengthM: 100 });
  assert.strictEqual(nullEnd.length, 1, JSON.stringify(nullEnd));
  assert.strictEqual(has(nullEnd, 'span "s1" has no from').length, 1, nullEnd[0]);
  const emptyEnd = errorsFor({ id: 's1', from: '', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 });
  assert.strictEqual(emptyEnd.length, 1, JSON.stringify(emptyEnd));
  assert.strictEqual(has(emptyEnd, 'starts at unknown node ""').length, 1, emptyEnd[0]);
});

done();
