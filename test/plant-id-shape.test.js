'use strict';
// An id is how every later edit and every derived surface addresses an entry: `/ops` looks it up with
// `===`, the splice sheet and the strand ledger file their rows under it, and each sentence that
// names an entry prints it. A JSON object or array arriving as an id is none of those things - it
// prints as `[object Object]` (a list as nothing at all), no `/ops` call can address it, and the
// `Set` the validator dedupes with compares references, so two spans carrying two empty objects were
// not a duplicate pair and `validate` answered `ok`.
//
// Driven through the real server before the fix, on `main` at fbf2ace: `PUT /api/projects/:id` with a
// span whose `id` was `{}` answered 200, `/bom` and `/strands` answered `"span": {}` for the line,
// and `remove-span` answered `unknown span "[object Object]"` - the node half of that sentence was
// fixed in gh#592, the span half was still concatenated. This suite pins both halves: the gate that
// refuses the id, the writer that names the field, and the sentence for an id nobody can find.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** A two-node, one-span plant whose ids are strings, as `nextId` writes them. */
function plant(idOverride) {
  const project = engine.project.createProject('Id shapes', { id: 'p-id-shapes' });
  const root = engine.project.apply(project, { op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' } });
  assert.ok(!root.error, root.error);
  const box = engine.project.apply(root.project, { op: 'add-node', node: { id: 'n2', type: 'closure', model: 'mufa-inline-24' } });
  assert.ok(!box.error, box.error);
  const span = engine.project.apply(box.project, {
    op: 'add-span',
    span: { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 }
  });
  assert.ok(!span.error, span.error);
  if (idOverride) idOverride(span.project);
  return span.project;
}

test('string ids still validate clean, so the rule refuses only what cannot name an entry', function () {
  const checked = engine.network.validate(plant(), registry);
  assert.deepStrictEqual(checked.errors, [], checked.errors.join('; '));
});

test('a node id that is an object or a list is refused by the value that arrived', function () {
  for (const id of [{}, [], { id: 'n1' }]) {
    const project = plant(function (p) { p.nodes[0].id = id; });
    const checked = engine.network.validate(project, registry);
    assert.ok(checked.errors.length > 0, 'validate accepted node id ' + JSON.stringify(id));
    const sentence = checked.errors[0];
    assert.ok(/^node #0 id is (an object|a list)/.test(sentence), sentence);
    // The value, not the stringification of it: `{}` reads as `{}`, and a list reads as a list. The
    // sentence names the failure mode in prose, so the check is the quoted id it must never carry.
    assert.strictEqual(sentence.indexOf('"[object Object]"'), -1, sentence);
  }
});

test('a node id nothing points at is still refused - the case that used to save clean', function () {
  // The span check used to catch an object node id by accident (`ends at unknown node "n2"`), which
  // named a node that was there. A plant with one root and no spans met no such check: its id was
  // stored, drawn and never addressable, and every sentence about it read `[object Object]`.
  const only = engine.project.createProject('Root only', { id: 'p-root-only' });
  const added = engine.project.apply(only, { op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' } });
  assert.ok(!added.error, added.error);
  const project = added.project;
  project.nodes[0].id = {};
  const checked = engine.network.validate(project, registry);
  assert.ok(checked.errors.length > 0, 'a lone root whose id is an object validated clean');
  assert.ok(checked.errors[0].indexOf('node #0 id is an object ({})') === 0, checked.errors[0]);
});

test('two spans whose ids are two empty objects are a duplicate pair, not two ids', function () {
  const project = plant(function (p) {
    p.spans.push(Object.assign({}, p.spans[0], { id: {}, from: 'n2', to: 'n1' }));
    p.spans[0].id = {};
  });
  const checked = engine.network.validate(project, registry);
  assert.ok(checked.errors.length > 0, 'a Set of two equal objects reads as two ids, so this validated clean');
  const sentences = checked.errors.join('; ');
  assert.ok(sentences.indexOf('span #0 id is an object') !== -1, sentences);
  assert.ok(sentences.indexOf('span #1 id is an object') !== -1, sentences);
});

test('add-node and add-span refuse a supplied id that is not a primitive, naming the field', function () {
  const before = plant();
  const node = engine.project.apply(before, { op: 'add-node', node: { id: {}, type: 'closure', model: 'nap-8' } });
  assert.ok(node.error, 'add-node stored a node whose id is an object');
  assert.ok(node.error.indexOf('node.id is an object ({})') === 0, node.error);
  assert.strictEqual(node.project, undefined, 'a refused edit must not hand back a project');

  const span = engine.project.apply(before, {
    op: 'add-span',
    span: { id: [], from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 }
  });
  assert.ok(span.error, 'add-span stored a span whose id is a list');
  assert.ok(span.error.indexOf('span.id is a list') === 0, span.error);
});

test('an id the caller left out is still generated, and a supplied string id is used verbatim', function () {
  const empty = engine.project.createProject('Generated', { id: 'p-generated' });
  const added = engine.project.apply(empty, { op: 'add-node', node: { type: 'olt', model: 'gpon-c-plus-8' } });
  assert.ok(!added.error, added.error);
  assert.strictEqual(added.project.nodes[0].id, 'n1', 'the first generated node is n1');

  const named = engine.project.apply(empty, { op: 'add-node', node: { id: 'site-a', type: 'olt', model: 'gpon-c-plus-8' } });
  assert.ok(!named.error, named.error);
  assert.strictEqual(named.project.nodes[0].id, 'site-a', 'a supplied id is the id, not a suggestion');
});

test('remove-span names the span that arrived, the way remove-node names a node', function () {
  const project = plant();
  for (const id of [{}, [], 5]) {
    const applied = engine.project.apply(project, { op: 'remove-span', id: id }, {});
    assert.ok(applied.error, 'remove-span accepted id ' + JSON.stringify(id));
    assert.strictEqual(applied.error.indexOf('unknown span '), 0, applied.error);
    // The value as JSON, and the remedy - never the JS stringification of an object.
    assert.strictEqual(applied.error.indexOf('[object Object]'), -1, applied.error);
    assert.ok(/a span is named by its id, a string such as "s1"/.test(applied.error), applied.error);
  }
  // The ordinary case reads exactly as it did before: a string id is quoted.
  const string = engine.project.apply(project, { op: 'remove-span', id: 's9' }, {});
  assert.ok(string.error.indexOf('unknown span "s9"') === 0, string.error);
});

// Over HTTP: the gate is the one the server writes through, so an object id is a 400 there too.

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-id-'));
const server = require('../server/index').createServer({ dataRoot: dataRoot });
let base = null;

function request(method, pathname, body) {
  return new Promise(function (resolve, reject) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(base + pathname, {
      method: method,
      headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (err) { /* not JSON */ }
        resolve({ status: res.statusCode, body: json });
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

  const created = await request('POST', '/api/projects', { name: 'Object ids', olt: 'gpon-c-plus-8' });
  assert.strictEqual(created.status, 201, JSON.stringify(created.body));
  const id = created.body.id;
  const rootId = created.body.nodes[0].id;
  const healthy = {
    name: 'Object ids',
    nodes: [
      { id: rootId, type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'closure', model: 'nap-8', name: 'NAP', lat: 51.5005, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: rootId, to: 'n2', cable: 'g652d-loose-12', lengthM: 100 }]
  };

  const putBad = await request('PUT', '/api/projects/' + id, Object.assign({}, healthy, {
    spans: [{ id: {}, from: rootId, to: 'n2', cable: 'g652d-loose-12', lengthM: 100 }]
  }));
  const putGood = await request('PUT', '/api/projects/' + id, healthy);
  const opsBad = await request('POST', '/api/projects/' + id + '/ops', {
    op: 'add-node', node: { id: {}, type: 'closure', model: 'nap-8' }
  });

  test('PUT refuses a span whose id is an object, and accepts the same span with a string id', function () {
    assert.strictEqual(putBad.status, 400, JSON.stringify(putBad.body));
    const sentence = (putBad.body.errors || []).join('; ');
    assert.ok(/span #0 id is an object/.test(sentence), sentence);
    assert.strictEqual(sentence.indexOf('"[object Object]"'), -1, sentence);
    // The refusal is about the id, not the plant: the same body with "s1" saves.
    assert.strictEqual(putGood.status, 200, JSON.stringify(putGood.body));
  });

  test('an ops add-node with an object id is a 400 naming the field, not a stored node', function () {
    assert.strictEqual(opsBad.status, 400, JSON.stringify(opsBad.body));
    assert.ok(String(opsBad.body.error).indexOf('node.id is an object') === 0, opsBad.body.error);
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
