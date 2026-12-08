'use strict';
// A top-level field the project carries - a caller's own bookkeeping, or the `derived` cache a GET
// adds and a PUT round trip writes back - must survive an edit that does not own it.
//
// `PUT /api/projects/<id>` merges the body into the saved project key by key, so any field the body
// carries is *written*; the three other writers (`apply`, `replacePlant`, `undo`) rebuilt the project
// from a fixed key list, so the next edit erased it and answered 200 with nothing said. Measured over
// the real server on `0d19bdb`: `PUT {"notes":"North estate, phase 2"}` -> 200, `GET` -> notes
// present, `POST /ops {"op":"rename"}` -> 200 and `GET` -> notes gone. `engine/project.js` already
// refuses exactly this shape one layer down: `add-span` keeps `feedsOnts`/`feedsSplitters` because
// "`PUT` stores a span body whole, so dropping them here would make the two writers describe one
// plant two ways" (gh#795).
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** One healthy PON with a caller's own top-level fields on it, the shape a PUT leaves behind. */
function tagged() {
  const p = engine.project.createProject('Tagged estate', { id: 'pt', now: '2026-01-01T00:00:00.000Z' });
  p.nodes = [{ id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 }];
  p.notes = 'North estate, phase 2';
  p.owner = 'ops-team';
  return p;
}

test('an op edit keeps the project fields it does not own', function () {
  const before = tagged();
  const result = engine.project.apply(before, { op: 'add-node', node: { type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 } });
  assert.ok(!result.error, result.error);
  // The op landed...
  assert.strictEqual(result.project.nodes.length, 2, 'the node was added');
  assert.strictEqual(result.project.history.length, 1, 'the edit is one history step');
  // ...and the caller's fields are still on the project, and on the project handed in.
  assert.strictEqual(result.project.notes, 'North estate, phase 2', 'notes survived the edit');
  assert.strictEqual(result.project.owner, 'ops-team', 'owner survived the edit');
  assert.strictEqual(before.notes, 'North estate, phase 2', 'the input project is untouched');
});

test('apply does not write the derived cache back to the project', function () {
  const p = tagged();
  // A GET attaches `derived`; a PUT round trip writes it back into the file. The writers must not
  // carry that cache forward - every GET recomputes it, and a stale one on disk is a plant described
  // two ways.
  p.derived = { stats: { routeM: 0 }, capacity: { technology: 'pon' }, errors: [], warnings: [] };
  const result = engine.project.apply(p, { op: 'rename', name: 'beta' });
  assert.ok(!result.error, result.error);
  assert.strictEqual(result.project.name, 'beta', 'the rename landed');
  assert.strictEqual(result.project.derived, undefined, 'the derived cache is not written back');
  assert.strictEqual(result.project.notes, 'North estate, phase 2', 'the rest of the row is kept');
});

test('replacePlant keeps the project fields it does not own', function () {
  const p = tagged();
  const plant = {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 60, strands: [1] }]
  };
  const result = engine.project.replacePlant(p, plant, { now: '2026-01-02T00:00:00.000Z' });
  assert.ok(!result.error, result.error);
  assert.strictEqual(result.project.nodes.length, 2, 'the plant was swapped in');
  assert.strictEqual(result.project.notes, 'North estate, phase 2', 'notes survived the apply');
  assert.strictEqual(result.project.owner, 'ops-team', 'owner survived the apply');
});

test('undo keeps the project fields it does not own and still restores the plant', function () {
  let p = tagged();
  p = engine.project.apply(p, { op: 'add-node', node: { type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 } }).project;
  const undone = engine.project.undo(p);
  assert.strictEqual(undone.project.nodes.length, 1, 'the added node was taken back');
  assert.strictEqual(undone.project.notes, 'North estate, phase 2', 'notes survived the undo');
  assert.strictEqual(undone.project.owner, 'ops-team', 'owner survived the undo');
});

test('a project with no extra fields gains no new keys', function () {
  const p = engine.project.createProject('Plain', { id: 'pp', now: '2026-01-01T00:00:00.000Z' });
  const result = engine.project.apply(p, { op: 'add-node', node: { type: 'olt', model: 'gpon-c-plus-8' } });
  assert.ok(!result.error, result.error);
  // The model's own row, in the order `createProject` writes it, and nothing invented beside it.
  assert.deepStrictEqual(Object.keys(result.project),
    ['id', 'name', 'createdAt', 'updatedAt', 'nodes', 'spans', 'history', 'version']);
});

done();
