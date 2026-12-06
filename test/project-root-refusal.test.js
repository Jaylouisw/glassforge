'use strict';
// A plant has exactly one root, and the root's *type* is the technology: `olt` budgets a PON,
// `headend` an active link (GLOSSARY, `engine/budget.js`). So the refusal for a second root has to
// name the root that is already there - the caller who asked for a head-end beside an OLT has no
// head-end node to remove, and a sentence saying one already exists sends them looking for a node
// that is not on the map.
//
// The message used to be chosen from the *incoming* type (`input.type === 'olt' ? 'OLT' : 'head-end'`)
// rather than the existing root, so:
//
//   project has an OLT, add a headend   -> "this project already has a head-end node"   (it has an OLT)
//   project has a headend, add an OLT   -> "this project already has an OLT node"       (it has a head-end)
//
// Both are the same one-root rule, and both named a node the project does not contain. The refusal
// also now says why the two cannot sit together, since "remove the OLT" is only the right instruction
// if the caller knows the root picks the technology.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

function withRoot(type, model) {
  const project = engine.project.createProject('One root', { id: 'p-root' });
  const added = engine.project.apply(project, { op: 'add-node', node: { type: type, model: model } });
  assert.ok(!added.error, added.error);
  return added.project;
}

test('adding a head-end beside an OLT names the OLT that exists', function () {
  const p = withRoot('olt', 'gpon-c-plus-8');
  const result = engine.project.apply(p, { op: 'add-node', node: { type: 'headend', model: 'gpon-c-plus-8' } });
  assert.ok(result.error, 'a second root is refused');
  assert.strictEqual(result.error.indexOf('already has an OLT node') !== -1, true,
    'the sentence names the root that is there, got: ' + result.error);
  assert.strictEqual(result.error.indexOf('already has a head-end node'), -1,
    'the project has no head-end, so the sentence cannot claim one, got: ' + result.error);
  assert.strictEqual(result.error.indexOf('remove the OLT') !== -1, true,
    'the refusal says which node to remove, got: ' + result.error);
  assert.ok(!result.project, 'a refused op returns no project');
});

test('adding an OLT beside a head-end names the head-end that exists', function () {
  const p = withRoot('headend', 'gpon-c-plus-8');
  const result = engine.project.apply(p, { op: 'add-node', node: { type: 'olt', model: 'gpon-c-plus-8' } });
  assert.ok(result.error, 'a second root is refused');
  assert.strictEqual(result.error.indexOf('already has a head-end node') !== -1, true,
    'the sentence names the root that is there, got: ' + result.error);
  assert.strictEqual(result.error.indexOf('already has an OLT node'), -1,
    'the project has no OLT, so the sentence cannot claim one, got: ' + result.error);
  assert.ok(!result.project, 'a refused op returns no project');
});

test('a second root of the same type still names that type', function () {
  for (const [type, model, needle] of [['olt', 'gpon-c-plus-8', 'already has an OLT node'],
    ['headend', 'gpon-c-plus-8', 'already has a head-end node']]) {
    const p = withRoot(type, model);
    const result = engine.project.apply(p, { op: 'add-node', node: { type: type, model: model } });
    assert.ok(result.error && result.error.indexOf(needle) !== -1,
      type + ' + ' + type + ' should say "' + needle + '", got: ' + result.error);
  }
});

done();
