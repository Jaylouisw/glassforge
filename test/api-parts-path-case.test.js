'use strict';
// The part path is the endpoint whatever the case of its kind or model, and the refusal it gives is
// the one the query form gives.
//
// GET /api/parts/banana/anything answers 400 naming the eight kinds ("unknown part kind \"banana\" -
// expected one of cable, splitter, ..."), and the handler's own comment says the query form and the
// path form now say the same sentence. They do - while the kind is lower case. The route is matched
// by a regex that only admits [a-z]+ before the kind check runs, so a caller who typed a kind the
// way it is printed on the page (CABLE, Splitter) never reached the sentence: measured through
// the real server on main at 0cc56bc,
//
//   GET  /api/parts/CABLE/g652d-loose-12     404  "no such endpoint: /api/parts/CABLE/g652d-loose-12"
//   GET  /api/parts?kind=CABLE               400  "unknown part kind \"CABLE\" - expected one of ..."
//   POST /api/parts/CABLE/x                  404  "no such endpoint: /api/parts/CABLE/x"  (no Allow)
//   GET  /api/parts/cable/G652D-LOOSE-12     404  "no such endpoint: /api/parts/cable/G652D-LOOSE-12"
//
// The first is a path in docs/API.md (GET /api/parts/:kind/:model) that exists, so docs/API.md's
// own rule applies: 404 is for a path that is not an endpoint at all, and an unknown kind is a 400.
// A case slip on the *model* is the same shape one field over: the endpoint exists, and SPEC section 8
// says an unknown model is refused naming the models that do exist - the query form answers that
// sentence for G652D-LOOSE-12.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-parts-path-case-'));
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
        try { json = JSON.parse(text); } catch (err) { /* not JSON */ }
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

  // The kinds come from the catalogue, never hand-written: a parts PR adds a kind and this suite
  // follows it (the same rule test/api-http.test.js keeps for the same sentence).
  const catalogue = await request('GET', '/api/parts');
  const kinds = Object.keys(catalogue.body.parts).join(', ');

  const upperKind = await request('GET', '/api/parts/CABLE/g652d-loose-12');
  test('a kind in the wrong case is refused as a kind, not as a missing endpoint', function () {
    // The part path exists (the same path in lower case answers 200 below), so a 404 claiming no such
    // endpoint sends the caller hunting for a URL that is in docs/API.md.
    assert.strictEqual(upperKind.status, 400, upperKind.status + ': ' + upperKind.text.slice(0, 300));
    assert.ok(String(upperKind.body.error).indexOf('unknown part kind "CABLE"') !== -1,
      'the refusal names the kind that was asked for: ' + upperKind.text.slice(0, 300));
    assert.ok(String(upperKind.body.error).indexOf('expected one of ' + kinds) !== -1,
      'the refusal names the kinds that exist, exactly as the query form does: ' +
      upperKind.text.slice(0, 300));
    assert.ok(String(upperKind.body.error).indexOf('no such endpoint') === -1,
      'the endpoint exists: ' + upperKind.text.slice(0, 300));
  });

  const mixedKind = await request('GET', '/api/parts/Splitter/plc-1x8-sca');
  test('a title-cased kind is the same mistake and the same sentence', function () {
    assert.strictEqual(mixedKind.status, 400, mixedKind.status + ': ' + mixedKind.text.slice(0, 300));
    assert.ok(String(mixedKind.body.error).indexOf('unknown part kind "Splitter"') !== -1,
      mixedKind.text.slice(0, 300));
    assert.ok(String(mixedKind.body.error).indexOf('expected one of ' + kinds) !== -1,
      mixedKind.text.slice(0, 300));
  });

  const typoKind = await request('GET', '/api/parts/cabel/g652d-loose-12');
  test('a lower-case misspelling of a kind is still a 400 naming the kinds', function () {
    // The behaviour the query/path parity was closed for; widening the route must not lose it.
    assert.strictEqual(typoKind.status, 400, typoKind.status + ': ' + typoKind.text.slice(0, 300));
    assert.ok(String(typoKind.body.error).indexOf('unknown part kind "cabel"') !== -1,
      typoKind.text.slice(0, 300));
  });

  const upperModel = await request('GET', '/api/parts/cable/G652D-LOOSE-12');
  test('a model in the wrong case is refused naming the models that exist', function () {
    // SPEC section 8: an unknown model is an error naming the models that exist. The kind is real, so
    // this is the model sentence, not "no such endpoint" - the model is simply not in the catalogue.
    assert.strictEqual(upperModel.status, 404, upperModel.status + ': ' + upperModel.text.slice(0, 300));
    assert.ok(String(upperModel.body.error).indexOf('no cable part with model "G652D-LOOSE-12"') !== -1,
      upperModel.text.slice(0, 300));
    assert.ok(String(upperModel.body.error).indexOf('known models: ') !== -1,
      'the refusal names the models that exist: ' + upperModel.text.slice(0, 300));
    assert.ok(String(upperModel.body.error).indexOf('no such endpoint') === -1,
      'the endpoint exists: ' + upperModel.text.slice(0, 300));
  });

  const postUpperCase = await request('POST', '/api/parts/CABLE/g652d-loose-12');
  test('a wrong method on a case-slipped part path is a 405 carrying Allow', function () {
    // docs/API.md: a 405 names the path and the methods it does answer, and carries them in Allow.
    // A 404 here says the endpoint does not exist; it does, and the same path in lower case answers
    // 405 ... it answers GET, HEAD.
    assert.strictEqual(postUpperCase.status, 405, postUpperCase.status + ': ' + postUpperCase.text.slice(0, 300));
    assert.strictEqual(postUpperCase.headers.allow, 'GET, HEAD');
  });

  const healthy = await request('GET', '/api/parts/cable/g652d-loose-12');
  test('a correctly spelled part still answers its spec', function () {
    assert.strictEqual(healthy.status, 200, healthy.status + ': ' + healthy.text.slice(0, 300));
    assert.strictEqual(healthy.body.model, 'g652d-loose-12');
    assert.strictEqual(healthy.body.kind, 'cable');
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
