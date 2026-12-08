'use strict';
// `unknown node "n9"` is the sentence five operations and `network.validate` give an id that names
// nothing. It was built by string concatenation, so three shapes of one mistake all arrived the same
// way - and two of them did not say what arrived at all:
//
//   { from: { id: 'n1' } }   -> unknown node "[object Object]"   (a node object, not its id)
//   { from: [] }             -> unknown node ""                  (cannot be told from id: "")
//   { from: 5 }              -> unknown node "5"                 (cannot be told from id: "5")
//
// The rest of the engine renders a value as the JSON that arrived (`showValue`) so the caller sees
// the shape they sent - a span's length (gh#517), a count (#575), a model (#579), a node type
// (#584). A node id is the same kind of value, and this is the same rule at its last five readers.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// A two-node, one-span plant: real targets for the ops that act on an id.
function plant() {
  const project = engine.project.createProject('Node id values', { id: 'p-node-id-values' });
  const root = engine.project.apply(project, { op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' } });
  assert.ok(!root.error, root.error);
  const box = engine.project.apply(root.project, { op: 'add-node', node: { id: 'n2', type: 'closure', model: 'mufa-inline-24' } });
  assert.ok(!box.error, box.error);
  const span = engine.project.apply(box.project, { op: 'add-span', span: { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 } });
  assert.ok(!span.error, span.error);
  return span.project;
}

const ID_OPS = [
  { op: 'update-node', patch: { name: 'Renamed' } },
  { op: 'move-node', lat: 51.5, lon: -0.1 },
  { op: 'remove-node' }
];

test('an id that is not a string is quoted as the JSON that arrived, not as [object Object]', function () {
  const cases = [
    { id: { id: 'n1' }, shown: '{"id":"n1"}' },
    { id: [{ id: 'n1' }], shown: '[{"id":"n1"}]' },
    { id: 5, shown: '5' }
  ];
  for (const spec of ID_OPS) {
    for (const c of cases) {
      const operation = Object.assign({}, spec, { id: c.id });
      const applied = engine.project.apply(plant(), operation, {});
      assert.ok(applied.error, spec.op + ' accepted id ' + JSON.stringify(c.id));
      assert.ok(applied.error.indexOf('unknown node ' + c.shown) !== -1,
        spec.op + ' with id ' + JSON.stringify(c.id) + ': ' + applied.error);
      // The shape that hides the cause. No other refusal in the repo shows a caller this.
      assert.strictEqual(applied.error.indexOf('[object Object]'), -1, applied.error);
    }
  }
});

test('add-span names the value it could not find for each end, and tells object from text', function () {
  const cases = [
    { field: 'from', value: { id: 'n1' }, shown: '{"id":"n1"}' },
    { field: 'to', value: { at: 'n2' }, shown: '{"at":"n2"}' },
    { field: 'from', value: [], shown: '[]' },
    { field: 'from', value: 5, shown: '5' }
  ];
  for (const c of cases) {
    const span = { id: 's9', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 };
    span[c.field] = c.value;
    const applied = engine.project.apply(plant(), { op: 'add-span', span: span }, {});
    assert.ok(applied.error, 'add-span accepted ' + c.field + ' ' + JSON.stringify(c.value));
    assert.ok(applied.error.indexOf('unknown node ' + c.shown) !== -1,
      c.field + ' ' + JSON.stringify(c.value) + ': ' + applied.error);
    assert.strictEqual(applied.error.indexOf('[object Object]'), -1, applied.error);
  }
});

test('validate quotes the value a saved span names, so a PUT and an op describe one fault one way', function () {
  const p = plant();
  // A file edited by hand (or a PUT body) can hold a node object where an id belongs. The op path
  // now shows it; the write gate is the other reader of the same sentence.
  p.spans[0].from = { at: 'n2' };
  const check = engine.network.validate(p, registry);
  const sentence = check.errors.filter(function (e) { return e.indexOf('starts at unknown node') !== -1; })[0];
  assert.ok(sentence, check.errors.join(' | '));
  assert.ok(sentence.indexOf('unknown node {"at":"n2"}') !== -1, sentence);
  assert.strictEqual(sentence.indexOf('[object Object]'), -1, sentence);
});

test('a real id that names nothing still quotes the id, with the word that names a node', function () {
  const applied = engine.project.apply(plant(), { op: 'remove-node', id: 'n9' }, {});
  // The sentence the API test greps for keeps its prefix (`unknown node "n9"`), because a caller who
  // typed the wrong id has to see the id they typed.
  assert.ok(applied.error.indexOf('unknown node "n9"') === 0, applied.error);
  // And it says how a node is named, which is the remedy the { id: 'n1' } caller needed.
  assert.ok(applied.error.indexOf('a node is named by its id') !== -1, applied.error);
});

done();
