'use strict';
// The splitter node's echoed `ratio` is a field of the node model. `network.validate` reads it and
// compares it with the part (SPEC section 1: a splitter node's `ratio` is the part's figure, or the
// plant is refused), and `PUT /api/projects/:id` stores it whole. The `/ops` writer built `add-node`
// out of `network.NODE_FIELDS`, and that list did not carry `ratio`, so the one writer that *creates*
// a node refused a field the other one stores:
//
//   POST /ops {"op":"add-node","node":{"type":"splitter","model":"plc-1x8-sca","ratio":8}}
//     400 add-node stores the fields of a node and nothing else, and "ratio" is not one of them ...
//         the fields it stores are id, type, model, name, lat, lon.
//
// while the same node sent to `PUT` answered 200, the next `GET` returned the ratio, and
// `capacity().splitterPorts[0].ratio` printed it. Two writers describing one node two ways is exactly
// what the shared `NODE_STORES` list exists to prevent (see the comment above it in
// `engine/project.js`), so the list is what this suite holds to account. `update-node` completes the
// same fact: a field the writer can store but never correct is still half a writer - and `remove-node`
// is not a workaround, because it deletes every span attached to the node.
//
// The guard itself stays narrow: a key that is not a node field (`bundles`) is still refused, so the
// fix is not "accept anything on a node".
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function emptyProject() {
  const project = engine.project.createProject('Splitter ratio ops', { id: 'p-ratio-ops' });
  const olt = engine.project.apply(project, {
    op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' }
  });
  assert.ok(!olt.error, olt.error);
  return olt.project;
}

function withSplitter(node) {
  return engine.project.apply(emptyProject(), { op: 'add-node', node: node });
}

test('add-node stores the ratio the part publishes, and the plant validates clean', function () {
  const applied = withSplitter({ id: 'n2', type: 'splitter', model: 'plc-1x8-sca', name: 'S1', ratio: 8 });
  assert.ok(!applied.error, 'the field the model carries was refused by the creating writer: ' + applied.error);
  const node = applied.project.nodes.filter(function (n) { return n.id === 'n2'; })[0];
  assert.strictEqual(node.ratio, 8, 'the figure the caller sent is not on the stored node');
  // The catalogue says 1:8 (parts/splitter/plc-1x8-sca.json), so the echo agrees and the plant is as
  // clean as the same file sent through PUT.
  const checked = engine.network.validate(applied.project, registry);
  assert.deepStrictEqual(checked.errors, [], JSON.stringify(checked.errors));
  assert.strictEqual(engine.network.capacity(applied.project, registry).splitterPorts[0].ratio, 8);
});

test('a ratio the part does not publish is stored and then refused by the validator, by name', function () {
  // The write gate, not the field guard: `/ops` does not validate a plant (`add-node` stores an
  // unknown model the same way), so the refusal has to be the one `validate` and `PUT` give.
  const applied = withSplitter({ id: 'n2', type: 'splitter', model: 'plc-1x8-sca', name: 'S1', ratio: 16 });
  assert.ok(!applied.error, 'a figure the validator is there to refuse was refused as a stray key: ' + applied.error);
  const checked = engine.network.validate(applied.project, registry);
  assert.strictEqual(checked.errors.length, 1, JSON.stringify(checked.errors));
  assert.ok(checked.errors[0].indexOf('"n2"') !== -1, checked.errors[0]);
  assert.ok(checked.errors[0].indexOf('16') !== -1 && checked.errors[0].indexOf('1:8') !== -1,
    'the refusal quotes both figures: ' + checked.errors[0]);
});

test('update-node sets and clears the ratio, and a disagreeing patch is refused by the validator', function () {
  const added = withSplitter({ id: 'n2', type: 'splitter', model: 'plc-1x8-sca', name: 'S1' });
  assert.ok(!added.error, added.error);
  const set = engine.project.apply(added.project, { op: 'update-node', id: 'n2', patch: { ratio: 8 } });
  assert.ok(!set.error, 'a stored node field could not be patched: ' + set.error);
  const node = set.project.nodes.filter(function (n) { return n.id === 'n2'; })[0];
  assert.strictEqual(node.ratio, 8);
  assert.deepStrictEqual(engine.network.validate(set.project, registry).errors, []);
  // `null` is this model's spelling of "not set" (SPEC section 1), and it is how a stale echo is
  // cleared in place - `remove-node` would take every span attached to the splitter with it.
  const cleared = engine.project.apply(set.project, { op: 'update-node', id: 'n2', patch: { ratio: null } });
  assert.ok(!cleared.error, cleared.error);
  assert.strictEqual(cleared.project.nodes.filter(function (n) { return n.id === 'n2'; })[0].ratio, null);
  assert.deepStrictEqual(engine.network.validate(cleared.project, registry).errors, []);
  const wrong = engine.project.apply(added.project, { op: 'update-node', id: 'n2', patch: { ratio: 16 } });
  assert.ok(!wrong.error, wrong.error);
  assert.strictEqual(engine.network.validate(wrong.project, registry).errors.length, 1);
});

test('a key that is not a node field is still refused, so the guard was not widened to anything', function () {
  const applied = withSplitter({ id: 'n2', type: 'splitter', model: 'plc-1x8-sca', bundles: 2 });
  assert.ok(applied.error, 'a key the node model does not carry was stored');
  assert.ok(applied.error.indexOf('"bundles"') !== -1, applied.error);
  assert.ok(applied.error.indexOf('ratio') !== -1, 'the list of fields a node stores names ratio: ' + applied.error);
});

done();
