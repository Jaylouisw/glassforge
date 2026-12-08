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
//
// The measurement above also shows a second defect the same run made visible, fixed later (gh#573):
// `POST /api/projects {olt}` built its root with `apply`, so the created project carried one history
// entry whose state was the **empty** document the request started from - `nodes: []`, a plant the
// project never was and every write gate refuses. One Undo on a fresh project emptied it; the banner
// then reported the user had undone "add-node n1". A create is not an edit (`docs/API.md`: undo takes
// back "the last edit", and `createProject` writes `history: []`), so the create now starts with an
// empty history and Undo answers `undone: null` - the "Nothing to undo" branch `web/app.js` already
// has - until the first real edit.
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
  assert.strictEqual(created.body.history.length, 0,
    'the OLT a create plants is the project it makes, not an edit to one: a history entry here ' +
    'records the empty document the request started from, which the project never was');

  // The refusal side of the same rule: a PUT that never landed must not leave a step behind, or the
  // Undo button would "take back" a write the caller was told had been refused.
  const refused = await request('PUT', '/api/projects/' + id, { name: ['x'] });
  const afterRefusal = await request('GET', '/api/projects/' + id);
  test('a refused PUT adds no undo step', function () {
    assert.strictEqual(refused.status, 400, refused.text);
    assert.strictEqual(afterRefusal.body.name, 'alpha');
    assert.strictEqual(afterRefusal.body.history.length, 0,
      'a 400 recorded a step: the next undo would take back a write that was refused');
  });

  const renamed = await request('PUT', '/api/projects/' + id, { name: 'beta' });
  test('a PUT is one undo step, so the history grows by the edit it wrote', function () {
    assert.strictEqual(renamed.status, 200, renamed.text);
    assert.strictEqual(renamed.body.name, 'beta');
    assert.strictEqual(renamed.body.nodes.length, 1, 'the PUT kept the plant it did not name');
    assert.strictEqual(renamed.body.history.length, 1,
      'a PUT that wrote the project added no undo step: ' + JSON.stringify(renamed.body.history.map(function (h) { return h.op; })));
    assert.strictEqual(renamed.body.history[0].op, 'replace-project');
    assert.strictEqual(renamed.body.history[0].state.name, 'alpha', 'the entry is the state the PUT replaced');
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

  // This used to assert `nodes.length === 0` and `undone === 'add-node n1'` - "the second undo takes
  // back the create, the way the stack says it should". It does not: the create is the project, and
  // its root is not an edit to it (gh#573). With nothing left in the history the endpoint says so
  // (`undone: null`, the branch `web/app.js` banners "Nothing to undo" from) and leaves the OLT
  // exactly where the 201 put it - on the old code this click was the one that emptied the plant.
  const twice = await request('POST', '/api/projects/' + id + '/undo', {});
  test('an undo with nothing left to take back leaves the plant alone', function () {
    assert.strictEqual(twice.status, 200, twice.text);
    assert.strictEqual(twice.body.nodes.length, 1,
      'an exhausted history undone the OLT: the project cannot be budgeted, designed or printed without its root');
    assert.strictEqual(twice.body.nodes[0].type, 'olt');
    assert.strictEqual(twice.body.undone, null, 'nothing was undone, so the banner must not name an op');
  });

  // An undo with nothing left to take back is not an edit. `updatedAt` is what the project picker
  // sorts on (server/store.js), so stamping it here moves a project the caller did not change to the
  // top of the list - and the file is rewritten for a request that only read one. The stamp is set
  // to a value no clock will produce, so the assertion is about the write, not about two Dates that
  // happen to differ.
  const file = path.join(dataRoot, 'projects', id + '.json');
  const stale = JSON.parse(fs.readFileSync(file, 'utf8'));
  stale.updatedAt = '2000-01-01T00:00:00.000Z';
  fs.writeFileSync(file, JSON.stringify(stale, null, 2) + String.fromCharCode(10));
  const noop = await request('POST', '/api/projects/' + id + '/undo', {});
  test('an undo with nothing to take back does not stamp updatedAt or rewrite the file', function () {
    assert.strictEqual(noop.status, 200, noop.text);
    assert.strictEqual(noop.body.undone, null, 'nothing was undone');
    assert.strictEqual(noop.body.updatedAt, '2000-01-01T00:00:00.000Z',
      'a request that changed nothing stamped updatedAt, and the picker sorts on it');
    assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).updatedAt, '2000-01-01T00:00:00.000Z',
      'the file was rewritten by an undo that took nothing back');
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
