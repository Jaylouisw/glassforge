'use strict';
// `unknown op "..."` is what `/ops` answers an op it does not read, and it was built by string
// concatenation with no remedy:
//
//   { op: {} }        -> unknown op "[object Object]"   (no shape, no list of ops)
//   { op: 5 }         -> unknown op "5"                 (quoted, so a number reads like a word)
//   { op: 'add-spann' } -> unknown op "add-spann"       (the near miss names nothing it was near)
//
// The rest of the engine renders the value as the JSON that arrived (`showValue`) and names the
// vocabulary a value belongs to - a node type (#584), a model (#579), a field (`suggestField`).
// An op is the same kind of value: it is a word from a fixed list, so the refusal says the list and,
// for a near miss, the word that was meant.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

function project() {
  const created = engine.project.createProject('Unknown op', { id: 'p-unknown-op' });
  const root = engine.project.apply(created, { op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' } });
  assert.ok(!root.error, root.error);
  return root.project;
}

test('an op that is an object is quoted as the JSON that arrived, not as [object Object]', function () {
  const applied = engine.project.apply(project(), { op: {} }, {});
  assert.ok(applied.error, 'an object op was applied');
  // 8.0: the value is rendered by `showValue`, so a JSON body reads as the body.
  assert.ok(applied.error.indexOf('unknown op {}') === 0, applied.error);
  assert.strictEqual(applied.error.indexOf('[object Object]'), -1, applied.error);
});

test('the refusal names the ops the engine reads', function () {
  const applied = engine.project.apply(project(), { op: 'add-spann' }, {});
  assert.ok(applied.error, 'a made-up op was applied');
  for (const op of ['add-node', 'add-span', 'update-node', 'move-node', 'remove-node', 'remove-span', 'rename']) {
    assert.ok(applied.error.indexOf(op) !== -1, 'the sentence does not name ' + op + ': ' + applied.error);
  }
});

test('a near miss is answered with the word that was meant', function () {
  // One key off the list `apply` reads - the same near miss `suggestField` answers for a field.
  const typo = engine.project.apply(project(), { op: 'add-spann' }, {});
  assert.ok(typo.error.indexOf('did you mean "add-span"?') !== -1, typo.error);
  // The op is a word, not the URL's case: `ADD-NODE` is the same op a page may print in capitals.
  const shouted = engine.project.apply(project(), { op: 'ADD-NODE' }, {});
  assert.ok(shouted.error.indexOf('did you mean "add-node"?') !== -1, shouted.error);
});

test('an op with no word at all still names the missing field, and a real op still applies', function () {
  const missing = engine.project.apply(project(), {}, {});
  assert.strictEqual(missing.error, 'operation.op is required');
  const renamed = engine.project.apply(project(), { op: 'rename', name: 'Estate B' }, {});
  assert.ok(!renamed.error, renamed.error);
  assert.strictEqual(renamed.project.name, 'Estate B');
});

test('a numeric op is quoted as the number that arrived, not as a word', function () {
  // A number can only be a typo for a word, so there is no near miss to offer - the list is the
  // remedy, and the value keeps the shape that says it arrived as a number.
  const applied = engine.project.apply(project(), { op: 5 }, {});
  assert.ok(applied.error.indexOf('unknown op 5 ') === 0, applied.error);
  assert.strictEqual(applied.error.indexOf('unknown op "5"'), -1, applied.error);
});

done();
