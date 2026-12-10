'use strict';
// The four fields the server stamps are not the caller's to rewrite.
//
// `PUT /api/projects/:id` merges the body with `Object.assign({}, project, body, { id: id })`, so
// `createdAt`, `updatedAt`, `version` and `id` arrive through the same door as `name` - and each was
// treated differently, none of them correctly. Measured on main at 5398aff through the real server,
// reading the project file back after every request:
//
//   PUT {"createdAt":"1999-01-01T00:00:00.000Z"}   -> 200, the file's createdAt is 1999
//   PUT {"version":"banana"}                       -> 200, the file's version is "banana"
//   PUT {"id":"zzzz"}                              -> 200, the id silently dropped
//   PUT {"updatedAt":"1999-01-01T00:00:00.000Z"}   -> 200, the value silently dropped
//
// The first two are permanent: `replacePlant`, `recordEdit` and `undo` each carry the stored value
// forward (`next.createdAt = project.createdAt`, `next.version = project.version || 1`), so a
// creation time that never happened and a schema marker no reader can compare outlive every later
// write. The last two are the "a field nothing applies, answered 200" class this door already
// refuses for `plant` (plantKeyProblem), a typo of `name`/`history` (mergeFieldProblem) and a `name`
// no surface can show (mergeNameProblem).
//
// The rule is one rule for all four: a body value that equals the stored project's is the
// GET-modify-PUT round trip and is accepted; a value that disagrees is a 400 naming the field, the
// value sent and the value stored. `version: "1"` is a disagreement with the number 1 on purpose -
// a schema marker a reader compares is a number, and the string is what a form post would send.
//
// The requests are awaited in main and the cases below are synchronous, because the harness runs a
// test body synchronously: an async body would be scored a pass the moment it returned a pending
// promise, whatever it asserted later.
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

function stored(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const created = await request('POST', '/api/projects', { name: 'stamped', olt: 'gpon-c-plus-8' });
  const id = created.body && created.body.id;
  const filePath = path.join(dataRoot, 'projects', id + '.json');
  const original = stored(filePath);
  // The create's own stamps: the values every refusal below has to leave alone.
  const createdAt = original.createdAt;
  const version = original.version;
  const historyBefore = (original.history || []).length;

  const badCreated = await request('PUT', '/api/projects/' + id, { createdAt: '1999-01-01T00:00:00.000Z' });
  const afterCreated = stored(filePath);
  const badVersion = await request('PUT', '/api/projects/' + id, { version: 'banana' });
  const afterVersion = stored(filePath);
  const badId = await request('PUT', '/api/projects/' + id, { id: 'zzzz' });
  const badUpdated = await request('PUT', '/api/projects/' + id, { updatedAt: '1999-01-01T00:00:00.000Z' });
  const stringVersion = await request('PUT', '/api/projects/' + id, { version: '1' });
  const afterRefusals = stored(filePath);

  // The round trip the rule has to keep working: the whole GET body, with the stamps the GET
  // returned and a real edit beside them.
  const got = await request('GET', '/api/projects/' + id);
  const roundTripBody = Object.assign({}, got.body, { name: 'renamed' });
  const roundTrip = await request('PUT', '/api/projects/' + id, roundTripBody);
  const afterRoundTrip = stored(filePath);

  test('the project is created with the stamps the server assigns', function () {
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    assert.strictEqual(typeof createdAt, 'string', 'createdAt is an ISO string: ' + createdAt);
    assert.strictEqual(version, 1, 'version is the schema marker, the number 1: ' + JSON.stringify(version));
  });

  test('a PUT that disagrees with createdAt is a 400 naming the field and both values', function () {
    assert.strictEqual(badCreated.status, 400,
      'a creation time that never happened may not answer 200: ' + JSON.stringify(badCreated.body));
    const error = badCreated.body && badCreated.body.error ? badCreated.body.error : '';
    assert.ok(error.indexOf('"createdAt"') !== -1, 'the refusal names the field: ' + error);
    assert.ok(error.indexOf('1999-01-01T00:00:00.000Z') !== -1, 'the refusal quotes the value sent: ' + error);
    assert.ok(error.indexOf(createdAt) !== -1, 'the refusal quotes the value stored: ' + error);
  });

  test('the refused createdAt wrote nothing', function () {
    assert.strictEqual(afterCreated.createdAt, createdAt,
      'the refused body rewrote the project creation time: ' + JSON.stringify(afterCreated.createdAt));
  });

  test('a PUT that disagrees with version is a 400, and a string is not the number', function () {
    assert.strictEqual(badVersion.status, 400,
      'a schema marker no reader can compare may not be stored: ' + JSON.stringify(badVersion.body));
    const error = badVersion.body && badVersion.body.error ? badVersion.body.error : '';
    assert.ok(error.indexOf('"version"') !== -1, 'the refusal names the field: ' + error);
    assert.ok(error.indexOf('"banana"') !== -1, 'the refusal quotes the value sent as JSON: ' + error);
    assert.strictEqual(stringVersion.status, 400,
      '"1" is not the number 1 a reader compares against: ' + JSON.stringify(stringVersion.body));
    assert.strictEqual(afterVersion.version, version,
      'the refused body rewrote the schema marker: ' + JSON.stringify(afterVersion.version));
  });

  test('a PUT that disagrees with id is a 400, because the merge discards it', function () {
    assert.strictEqual(badId.status, 400,
      'an id the merge drops is a field nothing applies, answered 200: ' + JSON.stringify(badId.body));
    const error = badId.body && badId.body.error ? badId.body.error : '';
    assert.ok(error.indexOf('"id"') !== -1, 'the refusal names the field: ' + error);
    assert.ok(error.indexOf('"zzzz"') !== -1, 'the refusal quotes the value sent: ' + error);
  });

  test('a PUT that disagrees with updatedAt is a 400, because the write stamps its own', function () {
    assert.strictEqual(badUpdated.status, 400,
      'a timestamp the write overwrites is a field nothing applies, answered 200: ' +
      JSON.stringify(badUpdated.body));
    const error = badUpdated.body && badUpdated.body.error ? badUpdated.body.error : '';
    assert.ok(error.indexOf('"updatedAt"') !== -1, 'the refusal names the field: ' + error);
  });

  test('the refusals recorded no undo step and changed no stamp', function () {
    assert.strictEqual((afterRefusals.history || []).length, historyBefore,
      'a refused write is not an edit: ' + JSON.stringify((afterRefusals.history || []).length));
    assert.strictEqual(afterRefusals.createdAt, createdAt);
    assert.strictEqual(afterRefusals.version, version);
    assert.strictEqual(afterRefusals.id, id);
  });

  test('the GET-modify-PUT round trip still carries the stamps back', function () {
    assert.strictEqual(roundTrip.status, 200,
      'GET returns these fields, so a round trip carries them back: ' + JSON.stringify(roundTrip.body));
    assert.strictEqual(afterRoundTrip.name, 'renamed', 'the edit beside the stamps landed');
    assert.strictEqual(afterRoundTrip.createdAt, createdAt,
      'the round trip kept the creation time the server assigned');
    assert.strictEqual(afterRoundTrip.version, version, 'the round trip kept the schema marker');
  });
}

main().then(function () { server.close(); done(); }).catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  try { server.close(); } catch (e) { /* already closed */ }
  process.exitCode = 1;
  done();
});
