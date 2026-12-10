'use strict';
// `If-None-Match` is a FIELD with grammar, not one string.
//
// RFC 9110 §13.1.2: the value is `*` or a comma-separated list of entity-tags, and it is compared
// with the WEAK comparison function. The server compared the whole header to one ETag with `===`,
// so three legal field values all missed:
//
//   If-None-Match: *                       (a cache saying "give me whatever you have, or say 304")
//   If-None-Match: "old", "current"        (a list - what a proxy with several stored variants sends)
//   If-None-Match: W/"current"             (the weak validator a revalidating cache stores)
//
// Each of them answered `200` with the whole body - the catalogue, and the static files served
// verbatim - so a conditional request revalidated nothing, and docs/API.md's "honours
// If-None-Match (-> 304)" was true only for the one spelling a browser happens to write.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { test, assert, done } = require('./harness');

const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-inm-'));
const server = createServer({ dataRoot: dataRoot });
let base = null;

function request(method, pathname, body, headers) {
  return new Promise(function (resolve, reject) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(base + pathname, {
      method: method,
      headers: Object.assign({}, payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}, headers || {})
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        let raw = Buffer.concat(chunks);
        if (res.headers['content-encoding'] === 'gzip') raw = zlib.gunzipSync(raw);
        resolve({ status: res.statusCode, headers: res.headers, raw: raw });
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

  const parts = await request('GET', '/api/parts');
  const etag = parts.headers.etag;
  assert.strictEqual(parts.status, 200);
  assert.ok(etag && etag.length > 2 && etag[0] === '"', 'a strong quoted ETag, got ' + etag);

  const wildcard = await request('GET', '/api/parts', undefined, { 'If-None-Match': '*' });
  const listed = await request('GET', '/api/parts', undefined, { 'If-None-Match': '"stale", ' + etag });
  const listedSpaced = await request('GET', '/api/parts', undefined, { 'If-None-Match': '"stale" ,  ' + etag + ' , "older"' });
  const weak = await request('GET', '/api/parts', undefined, { 'If-None-Match': 'W/' + etag });
  const head = await request('HEAD', '/api/parts', undefined, { 'If-None-Match': etag });

  test('a field value of * matches the representation the server has', function () {
    assert.strictEqual(wildcard.status, 304, 'If-None-Match: * answered ' + wildcard.status);
    assert.strictEqual(wildcard.raw.length, 0, 'a 304 carries no body');
  });

  test('a list matches when any member is the ETag, whatever the surrounding spaces', function () {
    assert.strictEqual(listed.status, 304, 'a two-member list answered ' + listed.status);
    assert.strictEqual(listedSpaced.status, 304, 'a messy three-member list answered ' + listedSpaced.status);
  });

  test('a weak validator is the same entity-tag as the strong one', function () {
    // RFC 9110 §13.1.2: If-None-Match uses the weak comparison function, so W/"x" matches "x".
    assert.strictEqual(weak.status, 304, 'If-None-Match: W/<etag> answered ' + weak.status);
  });

  test('HEAD revalidates like GET', function () {
    assert.strictEqual(head.status, 304, 'HEAD with the ETag answered ' + head.status);
  });

  const staleOnly = await request('GET', '/api/parts', undefined, { 'If-None-Match': '"stale", "older"' });
  const nearMiss = await request('GET', '/api/parts', undefined, { 'If-None-Match': etag.slice(0, -1) });
  test('a list of other tags is a miss, not a match on the nearest one', function () {
    assert.strictEqual(staleOnly.status, 200, 'stale tags answered ' + staleOnly.status);
    assert.strictEqual(staleOnly.raw.length, parts.raw.length,
      'a miss must send the representation: ' + staleOnly.raw.length + ' bytes for a ' + parts.raw.length + ' byte body');
    // One character short of the tag is a different tag: the comparison is over the whole
    // opaque-tag, never a prefix or a substring.
    assert.strictEqual(nearMiss.status, 200, 'an unterminated tag answered ' + nearMiss.status);
  });

  // The same three spellings on the two paths that serve a file verbatim: the engine's own TIA-598
  // table, and a WEB_DIR file. Both readers had their own `===` before this.
  const fiber = await request('GET', '/fiber.js');
  const fiberList = await request('GET', '/fiber.js', undefined, { 'If-None-Match': '"stale", ' + fiber.headers.etag });
  const app = await request('GET', '/app.js');
  const appWeak = await request('GET', '/app.js', undefined, { 'If-None-Match': 'W/' + app.headers.etag });
  const appStar = await request('GET', '/app.js', undefined, { 'If-None-Match': '*' });

  test('the verbatim files revalidate the same way the JSON does', function () {
    assert.strictEqual(fiber.status, 200, '/fiber.js answered ' + fiber.status);
    assert.strictEqual(fiberList.status, 304, '/fiber.js with a list answered ' + fiberList.status);
    assert.strictEqual(app.status, 200, '/app.js answered ' + app.status);
    assert.strictEqual(appWeak.status, 304, '/app.js with a weak validator answered ' + appWeak.status);
    assert.strictEqual(appStar.status, 304, '/app.js with * answered ' + appStar.status);
  });

  // A 304 is a statement about a representation the client already has. A POST is not a read, so
  // `If-None-Match: *` on a create must still create - with the wildcard honoured everywhere, an
  // unguarded 304 branch would answer a create with an empty 304 and store nothing.
  const created = await request('POST', '/api/projects', { name: 'conditional create', olt: 'gpon-c-plus-8' },
    { 'If-None-Match': '*' });
  test('a write carrying If-None-Match is still a write', function () {
    assert.notStrictEqual(created.status, 304, 'a POST answered 304 and stored nothing');
    assert.strictEqual(created.status, 201, 'POST /api/projects answered ' + created.status);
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
