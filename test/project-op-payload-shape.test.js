'use strict';
// An `add-*` op takes its entry in an object: `node` for add-node, `span` for add-span. A caller
// who sends neither - or sends a string, a list, a number - was answered by a field *inside* the
// object they never sent:
//
//   { op: 'add-node' }                400 "node.type must be one of olt, headend, closure, splitter, ont"
//   { op: 'add-node', node: 'n1' }    400 "node.type must be one of ..."
//   { op: 'add-span' }                400 "span.from and span.to are required"
//   { op: 'add-span', span: 5 }       400 "span.from and span.to are required"
//
// The node/span is the cause and the field sentence is the symptom: "node.type" sends the caller to
// add a type to an object that is not there, and "span.from and span.to are required" reads as two
// missing fields rather than a missing span. The model already names the payload for its sibling op
// (patchProblem: "update-node needs a patch of the fields it changes, e.g. ..."), and the server's
// own doors check a field's shape before its contents for the same reason (ontId, applyToProject,
// a create's olt). These assertions hold the two add-* ops to that rule.
//
// A present empty object is a different mistake and keeps its sentence: {} is a node whose type was
// left out, so "node.type must be one of ..." is the fix, and the guard must not swallow it.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

function emptyPlant() {
  return engine.project.createProject('Payload shape', { id: 'p-payload' });
}

function refusal(operation) {
  const applied = engine.project.apply(emptyPlant(), operation);
  assert.ok(applied.error, JSON.stringify(operation) + ' was accepted');
  assert.strictEqual(applied.project, undefined, 'a refused op returns no project');
  return applied.error;
}

test('add-node with no node object names the node, not its type field', function () {
  const said = refusal({ op: 'add-node' });
  assert.ok(said.indexOf('node.type must be one of') === -1,
    'the refusal still names a field of an object the caller never sent: ' + said);
  assert.ok(/add-node/.test(said), 'the refusal names the op: ' + said);
  assert.ok(/node object/.test(said), 'the refusal names the node object: ' + said);
  assert.ok(said.indexOf('"type"') !== -1 || said.indexOf('{ type,') !== -1,
    'the refusal shows the node shape: ' + said);
});

test('add-node with a node that is not an object quotes the value it got', function () {
  ['n1', 5, [], true].forEach(function (value) {
    const said = refusal({ op: 'add-node', node: value });
    assert.ok(said.indexOf('node.type must be one of') === -1,
      JSON.stringify(value) + ' was answered by a field inside it: ' + said);
    assert.ok(/must be a node object/.test(said), JSON.stringify(value) + ': ' + said);
    const shown = Array.isArray(value) ? 'a list' : JSON.stringify(value);
    assert.ok(said.indexOf(String(shown)) !== -1,
      JSON.stringify(value) + ' is not quoted in the refusal: ' + said);
  });
});

test('add-node with null says the node must be an object', function () {
  const said = refusal({ op: 'add-node', node: null });
  assert.ok(/must be a node object/.test(said), said);
  assert.ok(said.indexOf('null') !== -1, 'the refusal names null: ' + said);
});

test('add-span with no span object names the span, not its from/to fields', function () {
  const said = refusal({ op: 'add-span' });
  assert.ok(said.indexOf('span.from and span.to are required') === -1,
    'the refusal still names two fields of a span the caller never sent: ' + said);
  assert.ok(/add-span/.test(said), 'the refusal names the op: ' + said);
  assert.ok(/span object/.test(said), 'the refusal names the span object: ' + said);
  assert.ok(said.indexOf('"from"') !== -1 || said.indexOf('{ from,') !== -1,
    'the refusal shows the span shape: ' + said);
});

test('add-span with a span that is not an object quotes the value it got', function () {
  ['s1', 240, [], false].forEach(function (value) {
    const said = refusal({ op: 'add-span', span: value });
    assert.ok(said.indexOf('span.from and span.to are required') === -1,
      JSON.stringify(value) + ' was answered by fields inside it: ' + said);
    assert.ok(/must be a span object/.test(said), JSON.stringify(value) + ': ' + said);
    const shown = Array.isArray(value) ? 'a list' : JSON.stringify(value);
    assert.ok(said.indexOf(String(shown)) !== -1,
      JSON.stringify(value) + ' is not quoted in the refusal: ' + said);
  });
});

test('a present empty object keeps the field sentence: { type } is the fix', function () {
  assert.ok(engine.project.apply(emptyPlant(), { op: 'add-node', node: {} }).error
    .indexOf('node.type must be one of') !== -1);
  assert.ok(engine.project.apply(emptyPlant(), { op: 'add-span', span: {} }).error
    .indexOf('span.from and span.to are required') !== -1);
});

test('a node and a span that are objects still add', function () {
  const root = engine.project.apply(emptyPlant(), {
    op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-b-plus-8' }
  });
  assert.ok(!root.error, root.error);
  const ont = engine.project.apply(root.project, {
    op: 'add-node', node: { id: 'n2', type: 'ont', model: 'gpon-ont-1ge' }
  });
  assert.ok(!ont.error, ont.error);
  const span = engine.project.apply(ont.project, {
    op: 'add-span', span: { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 240 }
  });
  assert.ok(!span.error, span.error);
  assert.strictEqual(span.project.spans.length, 1);
});

done();
