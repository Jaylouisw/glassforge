'use strict';
// A PUT may not rewrite the fields the server stamps on a project.
//
// `/api/projects/:id` is a merge, and the merge writes every key the body carries. Four of the
// project's top-level fields are not the caller's to set: `id` is the file's own name, `createdAt` is
// the moment the create wrote it, `updatedAt` is stamped on every write, and `version` is the schema
// marker `createProject` writes and every writer (`apply`, `undo`, `replacePlant`) carries forward
// rather than reads from a body.
//
// Measured against the real server before this suite existed:
//
//   PUT {"createdAt":"1999-01-01T00:00:00.000Z"}  -> 200, the file says the project is 27 years old
//   PUT {"version":"banana"}                      -> 200, the schema marker no reader can compare
//   PUT {"id":"hijacked"}                         -> 200, the body id dropped without a word
//   PUT {"updatedAt":"1999-01-01T00:00:00.000Z"}  -> 200, the body stamp dropped without a word
//
// The first two are stored, so the file describes itself wrongly; the last two are dropped, so the
// PUT answers 200 for a value it did not write - the same silence `plantKeyProblem` and the
// near-miss guard were added for. The rule keeps the round trip alive: GET returns these fields, a
// GET-modify-PUT cycle sends the same values back, and a value that *agrees* with the stored project
// is accepted (the reading `length.cableToBuy` gives its own answer keys, gh#313). Only a value that
// disagrees is refused, and it is refused by name.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');

const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-put-stamped-'));
const server = createServer({ dataRoot: dataRoot });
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

function errorOf(response) {
  return response.body && response.body.error ? response.body.error : '';
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const created = await request('POST', '/api/projects', { name: 'stamped', olt: 'gpon-c-plus-8' });
  const id = created.body && created.body.id;
  const filePath = path.join(dataRoot, 'projects', id + '.json');
  const original = JSON.parse(fs.readFileSync(filePath, 'utf8'));

  const backdated = await request('PUT', '/api/projects/' + id, { createdAt: '1999-01-01T00:00:00.000Z' });
  const badVersion = await request('PUT', '/api/projects/' + id, { version: 'banana' });
  const renamedId = await request('PUT', '/api/projects/' + id, { id: 'hijacked' });
  const restamped = await request('PUT', '/api/projects/' + id, { updatedAt: '1999-01-01T00:00:00.000Z' });
  const stored = JSON.parse(fs.readFileSync(filePath, 'utf8'));

  // The agreeing value is the round trip a GET-modify-PUT cycle performs, and it must keep working.
  const agreeing = await request('PUT', '/api/projects/' + id, { createdAt: original.createdAt, version: 1 });
  const roundTripBody = (await request('GET', '/api/projects/' + id)).body;
  const roundTrip = await request('PUT', '/api/projects/' + id, roundTripBody);
  const renamed = await request('PUT', '/api/projects/' + id, { name: 'Site C' });
  const storedAfter = JSON.parse(fs.readFileSync(filePath, 'utf8'));

  test('a project is created with a stamped id, createdAt, updatedAt and version', function () {
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    assert.strictEqual(original.id, id);
    assert.strictEqual(original.version, 1);
    assert.strictEqual(typeof original.createdAt, 'string');
  });

  test('a body may not backdate createdAt', function () {
    assert.strictEqual(backdated.status, 400,
      'the creation time is the one the create wrote: ' + JSON.stringify(backdated.body));
    const error = errorOf(backdated);
    assert.ok(error.indexOf('"createdAt"') !== -1, 'the refusal names the field: ' + error);
    assert.ok(error.indexOf('1999-01-01T00:00:00.000Z') !== -1, 'the refusal quotes the value: ' + error);
  });

  test('a body may not set the schema version', function () {
    assert.strictEqual(badVersion.status, 400,
      'a version no reader can compare is stored silently: ' + JSON.stringify(badVersion.body));
    assert.ok(errorOf(badVersion).indexOf('"version"') !== -1, errorOf(badVersion));
  });

  test('a body may not rename the project id', function () {
    assert.strictEqual(renamedId.status, 400,
      'the id is the file name; the merge dropped it and answered 200: ' + JSON.stringify(renamedId.body));
    assert.ok(errorOf(renamedId).indexOf('"id"') !== -1, errorOf(renamedId));
  });

  test('a body may not set updatedAt', function () {
    assert.strictEqual(restamped.status, 400,
      'the write stamps updatedAt; the body value was dropped with a 200: ' + JSON.stringify(restamped.body));
    assert.ok(errorOf(restamped).indexOf('"updatedAt"') !== -1, errorOf(restamped));
  });

  test('the refused bodies wrote nothing', function () {
    assert.strictEqual(stored.createdAt, original.createdAt,
      'the file was backdated anyway: ' + stored.createdAt);
    assert.strictEqual(stored.version, 1, 'the version was rewritten: ' + JSON.stringify(stored.version));
    assert.strictEqual(stored.id, id, 'the stored id changed: ' + stored.id);
  });

  test('a value that agrees with the stored project is the round trip, and passes', function () {
    assert.strictEqual(agreeing.status, 200,
      'GET returns these fields, so sending them back unchanged must pass: ' + JSON.stringify(agreeing.body));
  });

  test('a whole GET body round-trips through PUT', function () {
    assert.ok(roundTripBody && roundTripBody.id === id, 'the GET answered the project');
    assert.strictEqual(roundTrip.status, 200,
      'a GET-modify-PUT cycle must not be refused for fields it did not change: ' +
      JSON.stringify(roundTrip.body));
  });

  test('a real edit still lands and the stamps stay the server-owned ones', function () {
    assert.strictEqual(renamed.status, 200, JSON.stringify(renamed.body));
    assert.strictEqual(storedAfter.name, 'Site C');
    assert.strictEqual(storedAfter.createdAt, original.createdAt,
      'an edit moved the creation time: ' + storedAfter.createdAt);
    assert.strictEqual(storedAfter.version, 1);
  });
}

main().then(function () { server.close(); done(); }).catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  try { server.close(); } catch (e) { /* already closed */ }
  process.exitCode = 1;
  done();
});
