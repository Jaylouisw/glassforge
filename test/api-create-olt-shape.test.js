'use strict';
// `POST /api/projects` reads `olt` as the *model string* of the part to plant as the root, but every
// other endpoint in the API names a part with an object - a design has `olt: { model }`, an `/ops`
// node has `{ type: "olt", model }`, a link has `headEnd: { model }`. A caller who follows that habit
// and writes `{"name":"p","olt":{"model":"gpon-c-plus-8"}}` was answered by `registry.has`, which read
// the object as a key and refused with:
//
//   no olt part with model "[object Object]" - known: gpon-b-plus-16, ...
//
// a refusal quoting a value the caller never typed and listing the models that exist, which says
// nothing about the shape being wrong. Measured on main at 8b55d6b. The refusal has to name the field,
// the shape it does read and - when the object carries one - the model inside it, because that is the
// value the caller meant. A working `"olt": "gpon-c-plus-8"` is unchanged, and nothing refused here
// may be written to disk.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-olt-shape-'));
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

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const before = await request('GET', '/api/projects');
  // Red before the guard: this answered 400 quoting "[object Object]" for a model that exists.
  const nested = await request('POST', '/api/projects', { name: 'nested', olt: { model: 'gpon-c-plus-8' } });
  const listed = await request('POST', '/api/projects', { name: 'listed', olt: ['gpon-c-plus-8'] });
  const numbered = await request('POST', '/api/projects', { name: 'numbered', olt: 8 });
  const afterRefusals = await request('GET', '/api/projects');
  // The shape the endpoint does read, unchanged.
  const rooted = await request('POST', '/api/projects', { name: 'rooted', olt: 'gpon-c-plus-8' });
  // A present-but-empty model. `""` is the one non-string-guarded value that reached the truthiness
  // tests below (`if (body.olt && ...)`), so it answered 201 with no root at all - measured on main
  // at a9ee756. The blank-string spelling is the same mistake with a form's stray spaces.
  const blank = await request('POST', '/api/projects', { name: 'blank', olt: '' });
  const spaced = await request('POST', '/api/projects', { name: 'spaced', olt: '   ' });
  const afterBlank = await request('GET', '/api/projects');
  // Absent and `null` are the documented "no root yet" default and stay a 201.
  const unrooted = await request('POST', '/api/projects', { name: 'unrooted' });
  const nulled = await request('POST', '/api/projects', { name: 'nulled', olt: null });

  test('an object olt is refused by name, not as the model "[object Object]"', function () {
    assert.strictEqual(nested.status, 400,
      'POST with olt: { model } answered ' + nested.status + ' - a create reads olt as a model string');
    const message = nested.body && nested.body.error;
    assert.ok(message, 'the refusal must carry an error sentence');
    assert.strictEqual(message.indexOf('[object Object]'), -1,
      'the refusal must not quote a value the caller never typed: ' + message);
    assert.ok(message.indexOf('"olt"') !== -1, 'the refusal names "olt": ' + message);
    assert.ok(message.indexOf('gpon-c-plus-8') !== -1,
      'the refusal names the model the caller meant, so the fix is one edit: ' + message);
  });

  test('a list or a number is refused as a shape, not as a model that does not exist', function () {
    assert.strictEqual(listed.status, 400, 'POST with olt as a list answered ' + listed.status);
    assert.ok(listed.body.error.indexOf('"olt"') !== -1, 'the list refusal names "olt": ' + listed.body.error);
    // Before the guard this said `no olt part with model "gpon-c-plus-8"` - a real model reported
    // missing because the array was stringified into the key.
    assert.strictEqual(listed.body.error.indexOf('no olt part with model'), -1,
      'a real model must not be reported missing because it arrived in a list: ' + listed.body.error);
    assert.strictEqual(numbered.status, 400, 'POST with olt as a number answered ' + numbered.status);
    assert.ok(numbered.body.error.indexOf('"olt"') !== -1, 'the number refusal names "olt": ' + numbered.body.error);
  });

  test('the refusal says what the create reads instead', function () {
    const message = nested.body.error;
    assert.ok(message.indexOf('"olt": "gpon-c-plus-8"') !== -1,
      'the refusal spells the shape the create reads, with the model the caller sent: ' + message);
  });

  test('a refused olt shape writes no project', function () {
    assert.strictEqual(afterRefusals.body.projects.length, before.body.projects.length,
      'a create refused for its olt shape wrote a project anyway');
  });

  test('an empty olt is refused by name, not answered 201 with a rootless project', function () {
    assert.strictEqual(blank.status, 400,
      'POST with olt: "" answered ' + blank.status + ' - an empty model names no part, so a 201 ' +
      'creates a project with nothing planted as the root');
    const message = blank.body && blank.body.error;
    assert.ok(message, 'the refusal must carry an error sentence');
    assert.ok(message.indexOf('"olt"') !== -1, 'the refusal names "olt": ' + message);
    assert.ok(message.indexOf('an empty string') !== -1,
      'the refusal says the field arrived empty, so the typo is one edit: ' + message);
    assert.ok(message.indexOf('exactly one olt or headend node is required') !== -1,
      'the refusal names the answer a rootless project gets from its budget: ' + message);
    assert.strictEqual(spaced.status, 400,
      'POST with olt as whitespace answered ' + spaced.status + ' - a blank string is an empty ' +
      'model padded by the form');
  });

  test('a refused blank olt writes no project', function () {
    // Exactly one create since `before` has succeeded - `rooted` - because every other POST up to
    // here carried a shape this endpoint refuses. A blank olt must not add a second.
    assert.strictEqual(afterBlank.body.projects.length, before.body.projects.length + 1,
      'a blank olt wrote a project anyway');
  });

  test('an absent or null olt is still a 201 with no root', function () {
    assert.strictEqual(unrooted.status, 201, 'a create from { name } alone answered ' + unrooted.status);
    assert.strictEqual(unrooted.body.nodes.length, 0,
      'a create without olt plants no node - the canvas adds them');
    assert.strictEqual(nulled.status, 201, 'a create with olt: null answered ' + nulled.status);
  });

  test('a model string is still a 201 with a planted root', function () {
    assert.strictEqual(rooted.status, 201, 'a create from { name, olt: "model" } answered ' + rooted.status);
    assert.strictEqual(rooted.body.nodes.length, 1, 'the olt create planted the root node');
    assert.strictEqual(rooted.body.nodes[0].model, 'gpon-c-plus-8', 'the root carries the model string');
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
  done();
}

main().catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
  done();
});
