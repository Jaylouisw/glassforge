'use strict';
// A `PUT /api/projects/:id` is an edit, and `POST /undo` promises to take back the last edit.
//
// The two disagreed. `PUT` merges the body over the saved project and validates it, but it wrote the
// file without appending a history entry, so the Undo button skipped the rename the user had just
// made and took back an older edit instead. Measured on main at 69f6719 over a real socket: create
// `{name:"alpha", olt}` -> history `["add-node n1"]`; `PUT {name:"beta"}` -> name beta and history
// still `["add-node n1"]`; `POST /undo` -> name alpha and **no nodes**, the OLT undone by a click the
// user made to take back a rename. The banner then reported an op they had not just made, because
// `undone` was the old `add-node`.
//
// `engine/project.js` already treats a whole-plant write as one step (`replacePlant` appends
// `replace-plant`), so the rule was written down; `PUT` was the edit path that missed it.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-put-undo-'));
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
        try { json = JSON.parse(text); } catch (err) { /* not JSON */ }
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

  const created = await request('POST', '/api/projects', { name: 'alpha', olt: 'gpon-b-plus-8' });
  assert.strictEqual(created.status, 201, created.text);
  const id = created.body.id;
  assert.strictEqual(created.body.history.length, 1, 'the OLT the create plants is one undo step');

  // The refusal side of the same rule: a PUT that never landed must not leave a step behind, or the
  // Undo button would "take back" a write the caller was told had been refused.
  const refused = await request('PUT', '/api/projects/' + id, { name: ['x'] });
  const afterRefusal = await request('GET', '/api/projects/' + id);
  test('a refused PUT adds no undo step', function () {
    assert.strictEqual(refused.status, 400, refused.text);
    assert.strictEqual(afterRefusal.body.name, 'alpha');
    assert.strictEqual(afterRefusal.body.history.length, 1,
      'a 400 recorded a step: the next undo would take back a write that was refused');
  });

  const renamed = await request('PUT', '/api/projects/' + id, { name: 'beta' });
  test('a PUT is one undo step, so the history grows by the edit it wrote', function () {
    assert.strictEqual(renamed.status, 200, renamed.text);
    assert.strictEqual(renamed.body.name, 'beta');
    assert.strictEqual(renamed.body.nodes.length, 1, 'the PUT kept the plant it did not name');
    assert.strictEqual(renamed.body.history.length, 2,
      'a PUT that wrote the project added no undo step: ' + JSON.stringify(renamed.body.history.map(function (h) { return h.op; })));
    assert.strictEqual(renamed.body.history[1].op, 'replace-project');
    assert.strictEqual(renamed.body.history[1].state.name, 'alpha', 'the entry is the state the PUT replaced');
  });

  const undone = await request('POST', '/api/projects/' + id + '/undo', {});
  test('undo after a rename takes back the rename and leaves the plant alone', function () {
    assert.strictEqual(undone.status, 200, undone.text);
    assert.strictEqual(undone.body.name, 'alpha', 'the name the PUT replaced is restored');
    assert.strictEqual(undone.body.nodes.length, 1,
      'undo removed the OLT: it undid the create, not the rename the caller just made');
    assert.strictEqual(undone.body.nodes[0].type, 'olt');
    assert.strictEqual(undone.body.undone, 'replace-project');
  });

  const twice = await request('POST', '/api/projects/' + id + '/undo', {});
  test('the second undo takes back the create, the way the stack says it should', function () {
    assert.strictEqual(twice.status, 200, twice.text);
    assert.strictEqual(twice.body.nodes.length, 0);
    assert.strictEqual(twice.body.undone, 'add-node n1');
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
