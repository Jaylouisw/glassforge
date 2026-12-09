'use strict';
// A project sub-resource is checked as a *path* before it is checked as a *file*.
//
// `/api/projects/:id/<action>` is five endpoints - `ops`, `undo`, `budget`, `bom`, `strands` - and
// nothing else. docs/API.md says a path that is not an endpoint is `404 no such endpoint`, and names
// `/api/projects/:id/nope` as one of those. Measured on the real server before this suite:
//
//   GET  /api/projects/<real>/nope     404 { "error": "no such endpoint: /api/projects/<real>/nope" }
//   GET  /api/projects/absent/nope     404 { "error": "no project with id \"absent\"" }
//
// One URL, two answers, and which one you got depended on whether an unrelated file existed. The
// second answer hid the action: a caller who had mistyped both the id and the action was sent to fix
// the id, asked again, and only then learned the path was wrong too - and a caller who mistyped only
// the action but asked about a project someone had deleted was told the endpoint does not exist. The
// file is read *after* the action is known to be one of the five, so the store's sentence
// (`no project with id`) keeps its own case and nothing else changes.
//
// Ordering that stays as it was: method before path (a known action asked with the wrong method is a
// 405 carrying `Allow`, whether or not the file exists - the method gate runs first), and a real
// action on a missing file is the store's 404, because the path *is* an endpoint and the file is the
// fault.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-action-path-'));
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
        resolve({ status: res.statusCode, headers: res.headers, raw: Buffer.concat(chunks) });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function bodyOf(res) {
  return JSON.parse(res.raw.toString('utf8'));
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const created = await request('POST', '/api/projects', { name: 'action path probe', olt: 'gpon-c-plus-8' });
  assert.strictEqual(created.status, 201);
  const realId = bodyOf(created).id;
  const absentId = 'absent-project-for-this-suite';

  const realNope = await request('GET', '/api/projects/' + realId + '/nope');
  const absentNope = await request('GET', '/api/projects/' + absentId + '/nope');
  const absentNopePost = await request('POST', '/api/projects/' + absentId + '/nope');

  // The action is the fault, so it is what the answer names - not the file, which the caller cannot
  // know is missing until the path is right. Same sentence as the existing-project case above.
  test('an action that is not one of the five is `no such endpoint`, whether the file exists or not', function () {
    assert.strictEqual(realNope.status, 404);
    assert.strictEqual(bodyOf(realNope).error, 'no such endpoint: /api/projects/' + realId + '/nope');
    assert.strictEqual(absentNope.status, 404);
    assert.strictEqual(bodyOf(absentNope).error, 'no such endpoint: /api/projects/' + absentId + '/nope');
    assert.strictEqual(absentNopePost.status, 404);
    assert.strictEqual(bodyOf(absentNopePost).error, 'no such endpoint: /api/projects/' + absentId + '/nope');
  });

  const absentBom = await request('GET', '/api/projects/' + absentId + '/bom');
  const absentOps = await request('POST', '/api/projects/' + absentId + '/ops', { op: 'rename', name: 'x' });
  const absentStrands = await request('GET', '/api/projects/' + absentId + '/strands');

  // The path is an endpoint and the file is the fault: the store's own sentence, unchanged. This is
  // what the fix must not swallow - a real action on a missing project still says which project.
  test('a real action on a project that is not there still names the missing project', function () {
    for (const res of [absentBom, absentOps, absentStrands]) {
      assert.strictEqual(res.status, 404);
      assert.strictEqual(bodyOf(res).error, 'no project with id "' + absentId + '"');
    }
  });

  const absentOpsGet = await request('GET', '/api/projects/' + absentId + '/ops');

  // The method gate runs before any of this: a known action asked with the wrong method is a 405
  // carrying `Allow: POST`, and it does not become a 404 because the file is missing too.
  test('a known action with the wrong method is still a 405 carrying Allow', function () {
    assert.strictEqual(absentOpsGet.status, 405);
    assert.strictEqual(absentOpsGet.headers.allow, 'POST');
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
  done();
}

main().catch(function (err) {
  console.error("FAIL suite crashed: " + (err && err.stack ? err.stack : err));
  require("./harness").state.failed++;
  try { server.close(); } catch (e) { /* already closed */ }
  done();
  process.exitCode = 1;
});
