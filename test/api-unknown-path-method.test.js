'use strict';
// docs/API.md: "an unknown path is still the `404` above, whatever method it is asked with."
//
// It was not: the method gate outside `/api` ran before the path was resolved, so `POST /api`
// answered `405 … it answers GET, HEAD` while `GET /api` answered `404 not found`, and `POST
// /nope.txt` promised a file that is not on disk. A 405 asserts the resource exists and lists the
// methods it answers; a path that does not exist answers none, so the existence question has to be
// settled first. A path that does exist keeps its 405 (a write to `/` or the printed plan), and a
// traversal keeps the `400 bad path` the GET door gives it rather than falling into `not found`.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-unknown-path-'));
const server = createServer({ dataRoot: dataRoot });
let base = null;

function request(method, pathname) {
  return new Promise(function (resolve, reject) {
    const req = http.request(base + pathname, { method: method }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (err) { /* html */ }
        resolve({ status: res.statusCode, headers: res.headers, body: json, text: text });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  // The path that showed the contradiction: one URL, two answers about whether it exists.
  const apiGet = await request('GET', '/api');
  const apiPost = await request('POST', '/api');
  test('a path that is not an endpoint is 404 however it is asked', function () {
    assert.strictEqual(apiGet.status, 404); // GET already said "not found"
    assert.strictEqual(apiPost.status, 404, 'POST /api answered ' + apiPost.status);
    assert.strictEqual(apiPost.headers.allow, undefined, 'a 404 carries no Allow');
    assert.ok(String(apiPost.body && apiPost.body.error).indexOf('not found') !== -1,
      'the answer should be the same sentence GET gets, got: ' + apiPost.text);
  });

  // A write to a file that was never served cannot name the methods it "answers".
  const missingDotTxt = await request('POST', '/nope.txt');
  const missingDotJs = await request('OPTIONS', '/web-missing.js');
  test('a write to a missing static file is a 404, not a 405 for a file that is not there', function () {
    assert.strictEqual(missingDotTxt.status, 404, 'POST /nope.txt answered ' + missingDotTxt.status);
    assert.strictEqual(missingDotJs.status, 404, 'OPTIONS /web-missing.js answered ' + missingDotJs.status);
    assert.strictEqual(missingDotTxt.headers.allow, undefined);
  });

  // The surfaces that DO exist keep the 405 docs/API.md promises, with Allow.
  const postRoot = await request('POST', '/');
  const postIndex = await request('POST', '/index.html');
  test('a write to a read-only surface that exists is still a 405 naming Allow', function () {
    for (const pair of [{ res: postRoot, path: '/' }, { res: postIndex, path: '/index.html' }]) {
      assert.strictEqual(pair.res.status, 405, 'POST ' + pair.path + ' answered ' + pair.res.status);
      assert.strictEqual(pair.res.headers.allow, 'GET, HEAD');
      assert.ok(String(pair.res.body && pair.res.body.error).indexOf(pair.path) !== -1);
    }
  });

  // The printed plan is a resource only when its project exists.
  const projectId = await new Promise(function (resolve, reject) {
    const payload = Buffer.from(JSON.stringify({ name: 'plan probe', olt: 'gpon-b-plus-8' }));
    const req = http.request(base + '/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length }
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')).id); });
    });
    req.on('error', reject);
    req.end(payload);
  });
  const planPost = await request('POST', '/print/project/' + projectId);
  const missingPlanPost = await request('POST', '/print/project/does-not-exist');
  test('the printed plan answers 405 only for a project that exists', function () {
    assert.strictEqual(planPost.status, 405);
    assert.strictEqual(planPost.headers.allow, 'GET, HEAD');
    assert.strictEqual(missingPlanPost.status, 404, 'POST to a missing plan answered ' + missingPlanPost.status);
    assert.strictEqual(missingPlanPost.headers.allow, undefined);
  });

  // A traversal is the caller's mistake on either method, and both doors say so.
  const traversal = await request('POST', '/..%2fpackage.json');
  test('a traversal on a write is the same 400 bad path the read door gives', function () {
    assert.strictEqual(traversal.status, 400, 'POST /..%2fpackage.json answered ' + traversal.status);
    assert.ok(String(traversal.body && traversal.body.error).indexOf('bad path') !== -1,
      'got: ' + traversal.text);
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
