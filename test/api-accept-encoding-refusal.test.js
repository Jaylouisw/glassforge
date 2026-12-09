'use strict';
// `Accept-Encoding` is a list of codings with q-values (RFC 9110 §12.5.3), and `gzip;q=0` is a
// caller saying it does NOT accept gzip. The server tested the raw header with `/\bgzip\b/`, which
// reads that refusal as a request: measured on this server, `curl -H 'Accept-Encoding: gzip;q=0'
// /api/parts` answered 973 kB of `Content-Encoding: gzip` to a client that had just said it could
// not decode it. The same regex also missed `GZIP`, which the RFC says is the same token (coding
// names are case-insensitive), and treated an unknown coding (`br`) as no opinion - which is right
// only by accident, because `br` alone is not a gzip request either.
//
// The suite drives the real socket, not the matcher: the wire size test in `api-http.test.js`
// already pins that gzip is used when it is accepted, so this one pins when it must not be.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { test, assert, done } = require('./harness');

const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-encoding-'));
const server = createServer({ dataRoot: dataRoot });
let base = null;

function request(pathname, acceptEncoding) {
  return new Promise(function (resolve, reject) {
    const headers = acceptEncoding === undefined ? {} : { 'Accept-Encoding': acceptEncoding };
    const req = http.request(base + pathname, { method: 'GET', headers: headers }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        let raw = Buffer.concat(chunks);
        // Decode only when the server said it encoded: a body decoded without the header would hide
        // the defect this suite exists for.
        if (res.headers['content-encoding'] === 'gzip') raw = zlib.gunzipSync(raw);
        resolve({ status: res.statusCode, headers: res.headers, body: raw });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

(async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  // 973 kB of catalogue: over the 512-byte threshold, so this is the endpoint that compresses.
  const plain = await request('/api/parts', 'gzip');
  const refused = await request('/api/parts', 'gzip;q=0');
  const refusedBesideIdentity = await request('/api/parts', 'gzip;q=0, identity;q=1');
  const upper = await request('/api/parts', 'GZIP');
  const unknownOnly = await request('/api/parts', 'br');
  const acceptable = await request('/api/parts', 'br, gzip;q=0.8');

  test('a refused gzip is answered identity, and the body is readable JSON', function () {
    // The baseline: the same 973 kB endpoint, gzip accepted, is encoded - otherwise "identity" below
    // could pass on a server that never compresses anything.
    assert.strictEqual(plain.headers['content-encoding'], 'gzip', 'gzip accepted is gzip encoded');
    assert.strictEqual(refused.headers['content-encoding'], undefined,
      '`gzip;q=0` asked for identity and was sent ' + refused.headers['content-encoding']);
    const parsed = JSON.parse(refused.body.toString('utf8'));
    assert.ok(parsed.parts && parsed.parts.cable.length >= 8, 'the identity body parses');
  });

  test('a q=0 refusal is not overridden by an explicit identity preference', function () {
    assert.strictEqual(refusedBesideIdentity.headers['content-encoding'], undefined,
      'gzip was refused and identity asked for, yet the body was ' + refusedBesideIdentity.headers['content-encoding']);
    assert.ok(JSON.parse(refusedBesideIdentity.body.toString('utf8')).parts, 'identity body parses');
  });

  test('the coding name is case-insensitive', function () {
    // RFC 9110 §12.5.3: "content coding names are case-insensitive".
    assert.strictEqual(upper.headers['content-encoding'], 'gzip', '`GZIP` is the `gzip` token');
  });

  test('a coding the server does not offer is not an opinion about gzip', function () {
    assert.strictEqual(unknownOnly.headers['content-encoding'], undefined, '`br` alone is not a gzip request');
    assert.strictEqual(acceptable.headers['content-encoding'], 'gzip',
      '`gzip;q=0.8` still accepts gzip beside a coding this server does not speak');
  });

  test('the answer varies by Accept-Encoding, and says so', function () {
    // A cache that stored the identity variant without `Vary` could hand it to a gzip client - legal
    // but wrong way round for the header this response is now selected on - and a 304 that drops
    // `Vary` leaves the stored entry describing the wrong request. Both carry it.
    assert.strictEqual(refused.headers.vary, 'Accept-Encoding', 'identity response carries Vary');
    assert.strictEqual(plain.headers.vary, 'Accept-Encoding', 'gzip response carries Vary');
  });

  test('cleanup', function () {
    fs.rmSync(dataRoot, { recursive: true, force: true });
    server.close(function () { done(); });
  });
})();
