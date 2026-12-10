'use strict';
// A project created with no root is a state the create supports and the whole-project write refuses.
//
// POST /api/projects takes {name} alone ("omit olt, or send null, for a project with no root yet",
// docs/API.md) - and it is the shape the shipped UI sends: web/app.js's New project button posts the
// name from a prompt and nothing else. The project-name field then saves with
// PUT /api/projects/<id> {"name": ...} (web/app.js:929). Measured on main at f5c8ee6 through the real
// server:
//
//   POST /api/projects {"name":"Site A"}            201, nodes []
//   PUT  /api/projects/<id> {"name":"Site B"}       400 the design does not validate
//                                                      ["exactly one olt or headend node is required, found 0"]
//   GET  /api/projects/<id>                         derived.errors: the same sentence
//
// So a project could not be renamed until somebody had drawn a root - the first edit after the
// create, refused by a sentence about a plant the write never touched. The root rule is a
// contradiction rule ("two OLTs is two designs in one file"), and a plant holding no nodes has no
// root to contradict: a project with nothing planted yet is the state the create makes,
// GET /api/projects lists and /ops add-node fills.
//
// The rule stays where it is needed: a plant carrying nodes and no root is still an error, and two
// roots are still an error. /ops is unchanged either way - it validates the plant the edit leaves.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');
const engine = require('../engine');

const registry = engine.createRegistry();

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-empty-rename-'));
const server = createServer({ dataRoot: dataRoot });
let base = null;

function request(method, pathname, body) {
  return new Promise(function (resolve, reject) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(base + pathname, {
      method: method,
      agent: false,
      headers: Object.assign({}, payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {})
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (err) { /* not JSON */ }
        resolve({ status: res.statusCode, body: json, text: text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// The plant shapes, before any door is driven: nothing in the empty one to contradict, and the two
// shapes that must keep their error - so the fix is not "the root rule is off".
const empty = engine.network.validate({ nodes: [], spans: [] }, registry);
const rootless = engine.network.validate({
  nodes: [{ id: 'n1', type: 'ont', model: 'gpon-ont-1ge', lat: 52, lon: 4 }],
  spans: []
}, registry);
const twoRoots = engine.network.validate({
  nodes: [
    { id: 'o1', type: 'olt', model: 'gpon-b-plus-8', lat: 52, lon: 4 },
    { id: 'o2', type: 'olt', model: 'gpon-b-plus-8', lat: 52.1, lon: 4.1 }
  ],
  spans: []
}, registry);

let created = null;
let renamed = null;
let reread = null;
let planted = null;

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  // Every answer is fetched before a case is registered: the harness scores a case when it is
  // registered, so an async body would assert after the summary line had already printed.
  created = await request('POST', '/api/projects', { name: 'Site A' });
  const id = created.body && created.body.id;
  renamed = await request('PUT', '/api/projects/' + encodeURIComponent(id), { name: 'Site B' });
  reread = await request('GET', '/api/projects/' + encodeURIComponent(id));
  planted = await request('POST', '/api/projects/' + encodeURIComponent(id) + '/ops',
    { op: 'add-node', node: { id: 'o1', type: 'olt', model: 'gpon-b-plus-8', lat: 52, lon: 4 } });

  test('the empty plant has no root to contradict', function () {
    assert.deepStrictEqual(empty.errors, [],
      'validate({nodes: [], spans: []}) still refuses a project with no root yet: ' + JSON.stringify(empty.errors));
    assert.strictEqual(empty.ok, true, 'a project with nothing planted yet is not valid');
  });

  test('a plant with nodes and no root is still the contradiction', function () {
    assert.strictEqual(rootless.errors.length, 1, JSON.stringify(rootless.errors));
    assert.ok(rootless.errors[0].indexOf('exactly one olt or headend node is required, found 0') !== -1,
      'one ONT and no OLT must still be refused: ' + rootless.errors[0]);
  });

  test('two roots are still refused', function () {
    assert.ok(twoRoots.errors.length === 1 && twoRoots.errors[0].indexOf('found 2') !== -1,
      'two OLTs must still be one error naming the count: ' + JSON.stringify(twoRoots.errors));
  });

  test('a project created the way the UI creates one can be renamed', function () {
    assert.strictEqual(created.status, 201, 'create answered ' + created.status + ' - ' + created.text);
    assert.deepStrictEqual(created.body.nodes, [], 'the create planted nodes the UI did not send');
    // 201 above is the create; a rename that answers 400 names a plant the write never touched.
    assert.strictEqual(renamed.status, 200,
      'PUT { name } on a project with no root answered ' + renamed.status + ' - ' + renamed.text);
    assert.strictEqual(renamed.body.name, 'Site B', 'the rename did not reach the project');
  });

  test('the renamed project is still empty, and the next edit can plant it', function () {
    assert.deepStrictEqual(reread.body.nodes, [], 'a rename planted nodes');
    assert.deepStrictEqual((reread.body.derived || {}).errors, [],
      'an empty project still reports a plant error: ' + JSON.stringify((reread.body.derived || {}).errors));
    assert.strictEqual(planted.status, 200, 'the OLT could not be planted after the rename: ' + planted.text);
    assert.strictEqual(planted.body.nodes.length, 1, 'the OLT was not stored');
  });

  server.close(function () {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    done();
  });
}

main().catch(function (err) {
  console.error('driving the server failed: ' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
  done();
});
