'use strict';
// The two `add-*` ops build their entry from a fixed field list, so a key they do not read is
// dropped without a word - while `update-node` refuses exactly that (`patchProblem` below), and
// test/project-span-fields.test.js states the rule this suite holds them to: "A dropped field is
// worse than a refused one: the caller sees a 200 and the number is quietly short."
//
// Measured through the real server on main at 9389abf:
//
//   add-node { type:'ont', model:'gpon-ont-1ge', lable:'House A' }   200, node name null
//   add-node { types:'ont', model:'gpon-ont-1ge' }                   400 "node.type must be one of
//                                                                    olt, headend, closure,
//                                                                    splitter, ont" - the field is
//                                                                    named as missing, not mis-typed
//   add-span { ..., strnads:[1,2] }                                  200, span strands []
//
// The label is the whole reason the caller sent the node, and the strand list is what the ledger
// and the splice sheet count: both are saved absent and nothing says so. The refusal belongs
// before the field the typo hid: a caller who wrote `lenghtM` has a length, and "span.lengthM is
// required" reads as the field never being sent.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

function projectWithRoot() {
  const project = engine.project.createProject('Stray fields', { id: 'p-stray' });
  const olt = engine.project.apply(project, { op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-b-plus-8' } });
  assert.ok(!olt.error, olt.error);
  const ont = engine.project.apply(olt.project, { op: 'add-node', node: { id: 'n2', type: 'ont', model: 'gpon-ont-1ge' } });
  assert.ok(!ont.error, ont.error);
  return ont.project;
}

test('add-node refuses a field it would drop, and names it', function () {
  const plant = projectWithRoot();
  const applied = engine.project.apply(plant, {
    op: 'add-node', node: { type: 'ont', model: 'gpon-ont-1ge', lable: 'House A' }
  });
  assert.ok(applied.error, 'a label the node model does not hold was accepted and dropped');
  assert.ok(applied.error.indexOf('"lable"') !== -1, 'the refusal names the field: ' + applied.error);
  // The fields the op does store are listed, so the caller can see the name they meant.
  assert.ok(applied.error.indexOf('name') !== -1, 'the refusal lists what it stores: ' + applied.error);
  assert.strictEqual(plant.nodes.length, 2, 'the refused op must not add a node');
  assert.strictEqual(plant.history.length, 2, 'the refused op must not record a history step');
});

test('add-node suggests the field a typo meant', function () {
  const applied = engine.project.apply(projectWithRoot(), {
    op: 'add-node', node: { type: 'ont', model: 'gpon-ont-1ge', nmae: 'House A' }
  });
  assert.ok(applied.error, 'a misspelt name was accepted and dropped');
  assert.ok(applied.error.indexOf('did you mean "name"') !== -1, applied.error);
});

test('add-node names the misspelt type before the type rule it broke', function () {
  // `types` is a typo of the field, not a missing type: the sentence used to be the enum rule,
  // which sends the caller to the list of types when the fault is the key.
  const applied = engine.project.apply(projectWithRoot(), {
    op: 'add-node', node: { types: 'ont', model: 'gpon-ont-1ge' }
  });
  assert.ok(applied.error, 'a node with no readable type was accepted');
  assert.ok(applied.error.indexOf('"types"') !== -1, applied.error);
  assert.ok(applied.error.indexOf('did you mean "type"') !== -1, applied.error);
});

test('add-node still accepts the whole node model', function () {
  const applied = engine.project.apply(projectWithRoot(), {
    op: 'add-node',
    node: { id: 'n3', type: 'ont', model: 'gpon-ont-1ge', name: 'House C', lat: 51.5, lon: -0.1 }
  });
  assert.ok(!applied.error, 'a well-formed node was refused: ' + applied.error);
  const node = applied.project.nodes.find(function (n) { return n.id === 'n3'; });
  assert.strictEqual(node.name, 'House C', 'the name the caller sent is stored');
  assert.strictEqual(node.lat, 51.5, 'the placement the caller sent is stored');
});

test('add-span refuses a field it would drop, with the field it meant', function () {
  const plant = projectWithRoot();
  const applied = engine.project.apply(plant, {
    op: 'add-span',
    span: { from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, strnads: [1, 2] }
  });
  assert.ok(applied.error, 'a strand list under a misspelt key was accepted and dropped');
  assert.ok(applied.error.indexOf('"strnads"') !== -1, 'the refusal names the field: ' + applied.error);
  assert.ok(applied.error.indexOf('did you mean "strands"') !== -1, applied.error);
  assert.strictEqual(plant.spans.length, 0, 'the refused op must not add a span');
});

test('add-span names the misspelt length before demanding the length', function () {
  // The typo is the cause and "span.lengthM is required" the symptom - the same rule
  // `cableToBuy` states for `routeKM`. 100 m is in the body, under a key nothing reads.
  const applied = engine.project.apply(projectWithRoot(), {
    op: 'add-span',
    span: { from: 'n1', to: 'n2', cable: 'g652d-loose-12', lenghtM: 100 }
  });
  assert.ok(applied.error, 'a span with no readable length was accepted');
  assert.ok(applied.error.indexOf('"lenghtM"') !== -1, applied.error);
  assert.ok(applied.error.indexOf('did you mean "lengthM"') !== -1, applied.error);
  assert.ok(applied.error.indexOf('span.lengthM is required') === -1,
    'the sentence blames the missing field the typo caused: ' + applied.error);
});

test('add-span accepts the whole span model, including what a design writes', function () {
  // A designed span carries `feedsOnts`/`feedsSplitters` (docs/AUTO-DESIGN.md), so a caller
  // re-adding one must not be refused for fields the plant genuinely holds.
  const applied = engine.project.apply(projectWithRoot(), {
    op: 'add-span',
    span: {
      id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100,
      strands: [1], splices: 1, closures: 1, bundles: 1, dropReserveM: 10,
      purpose: 'feeder', route: [{ lat: 51.5, lon: -0.1 }, { lat: 51.501, lon: -0.1 }],
      feedsSplitters: 1
    }
  });
  assert.ok(!applied.error, 'a span carried by this model was refused: ' + applied.error);
  const span = applied.project.spans[0];
  assert.strictEqual(span.bundles, 1, 'the bundle count is stored');
  assert.strictEqual(span.dropReserveM, 10, 'the additional reserve is stored');
  assert.strictEqual(span.purpose, 'feeder', 'the purpose is stored');
  assert.strictEqual(span.feedsSplitters, 1, 'the annotation a design writes is stored');
});

test('a span that is not an object is refused by the span, not by two of its fields', function () {
  // This suite used to assert the opposite - that a string span "still gets the field sentence"
  // (`span.from and span.to are required`). That sentence names two fields of a value that cannot
  // hold them: the span is what is missing, so the refusal now says so and quotes the value
  // (`project-op-payload-shape.test.js`). The old claim is recorded here rather than deleted,
  // because the sentence it pinned is what a caller was sent to fix.
  const applied = engine.project.apply(projectWithRoot(), { op: 'add-span', span: 'n1->n2' });
  assert.ok(applied.error, 'a string span was accepted');
  assert.ok(applied.error.indexOf('must be a span object') !== -1, applied.error);
  assert.ok(applied.error.indexOf('span.from and span.to') === -1, applied.error);
});

// ---------------------------------------------------------------- the door the caller uses

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-stray-'));
const server = createServer({ dataRoot: dataRoot });
let base = null;

function request(method, pathname, body) {
  return new Promise(function (resolve, reject) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(base + pathname, {
      method: method,
      headers: Object.assign({}, payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {})
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (err) { /* not json */ }
        resolve({ status: res.statusCode, body: json, text: text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const created = await request('POST', '/api/projects', { name: 'Stray fields', olt: 'gpon-b-plus-8' });
  const id = created.body.id;
  const stray = await request('POST', '/api/projects/' + id + '/ops', {
    op: 'add-node', node: { type: 'ont', model: 'gpon-ont-1ge', lable: 'House A' }
  });
  const after = await request('GET', '/api/projects/' + id);

  test('/ops answers a 400 naming the field it would drop', function () {
    assert.strictEqual(stray.status, 400, 'expected a 400, got ' + stray.status + ': ' + stray.text.slice(0, 200));
    assert.ok(stray.body && stray.body.error.indexOf('"lable"') !== -1, stray.text.slice(0, 300));
  });

  test('the refused op left the saved plant untouched', function () {
    assert.strictEqual(after.status, 200, after.text.slice(0, 200));
    assert.strictEqual(after.body.nodes.length, 1, 'a node was added by a refused op');
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
  done();
}

main().catch(function (err) {
  console.error('FAIL suite crashed: ' + (err && err.stack ? err.stack : err));
  require('./harness').state.failed++;
  try { server.close(); } catch (e) { /* already closed */ }
  done();
  process.exitCode = 1;
});
