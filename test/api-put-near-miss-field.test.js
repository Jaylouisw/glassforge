'use strict';
// A PUT whose key is one keystroke from a field the merge reads answers 200 and changes nothing.
//
// PUT /api/projects/:id merges the body into the saved project key by key, so a key the write does
// not *read* is still **written** - into the project file, as a field nothing applies. "plant" is
// refused by name for exactly that reason (plantKeyProblem) and "history" for its shape
// (historyProblem), but neither guard can see a typo: measured on main at c9107bc, against the real
// server,
//
//   PUT {"nmae":"Site A"}   -> 200, the project still called what it was called, "nmae" in the file
//   PUT {"Name":"Site B"}   -> 200, same, because the merge reads the lower-case spelling only
//   PUT {"histor":[]}       -> 200, "histor" stored and no undo step recorded
//
// The caller is told the rename happened. That is the same defect POST /api/projects was fixed for
// in gh#755 - a create dropped "nmae" and saved "Untitled project" - at the door that edits a
// project the caller already has, where the mistake is harder to notice because nothing about the
// project looks new. engine/design-fields.js suggestField is the matcher the budget, the cable
// calculation, the BOM and the create all use, so the merge uses it too rather than a second rule.
//
// The guard stays narrow: "notes" is one substitution from "nodes", so the plant fields are not on
// the matched list and a caller's bookkeeping key still passes; "derived" round-trips; a correct
// spelling still renames. The four-character floor of the matcher leaves a three-letter fragment
// ("nam") alone, the same way it leaves "pom" alone for "pon".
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

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-put-near-miss-'));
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

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const created = await request('POST', '/api/projects', { name: 'rename me', olt: 'gpon-c-plus-8' });
  const id = created.body && created.body.id;
  const filePath = path.join(dataRoot, 'projects', id + '.json');

  const typoName = await request('PUT', '/api/projects/' + id, { nmae: 'Site A' });
  const storedAfterTypo = JSON.parse(fs.readFileSync(filePath, 'utf8'));

  const caseSlip = await request('PUT', '/api/projects/' + id, { Name: 'Site B' });
  const typoHistory = await request('PUT', '/api/projects/' + id, { histor: [] });

  // The guard is narrow: a caller's own bookkeeping key is merged and ignored, "derived" round-trips,
  // and the spelling the merge actually reads still renames.
  const bookkeeping = await request('PUT', '/api/projects/' + id, { notes: 'pole 14 needs a stay' });
  const roundTrip = await request('PUT', '/api/projects/' + id, { derived: { summary: { name: 'rename me' } } });
  const renamed = await request('PUT', '/api/projects/' + id, { name: 'Site C' });
  const storedAfterRename = JSON.parse(fs.readFileSync(filePath, 'utf8'));

  test('the project is created with the name it was given', function () {
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    assert.strictEqual(created.body.name, 'rename me');
  });

  test('a PUT typo of "name" is a 400 naming the field and the spelling it meant', function () {
    assert.strictEqual(typoName.status, 400,
      'a rename that did not happen may not answer 200: ' + JSON.stringify(typoName.body));
    const error = typoName.body && typoName.body.error ? typoName.body.error : '';
    assert.ok(error.indexOf('"nmae"') !== -1, 'the refusal names the key that arrived: ' + error);
    assert.ok(error.indexOf('did you mean "name"') !== -1,
      'the refusal names the field that was meant: ' + error);
  });

  test('the refused typo wrote nothing - the name and the file are what they were', function () {
    assert.strictEqual(storedAfterTypo.name, 'rename me',
      'the refused body changed the name anyway: ' + JSON.stringify(storedAfterTypo.name));
    assert.strictEqual(Object.prototype.hasOwnProperty.call(storedAfterTypo, 'nmae'), false,
      'the typo was stored as a field nothing reads: ' + JSON.stringify(Object.keys(storedAfterTypo)));
  });

  test('a case slip is the same typo, refused the same way', function () {
    assert.strictEqual(caseSlip.status, 400,
      'the merge reads the lower-case spelling only, so "Name" would be stored inertly: ' +
      JSON.stringify(caseSlip.body));
    const error = caseSlip.body && caseSlip.body.error ? caseSlip.body.error : '';
    assert.ok(error.indexOf('did you mean "name"') !== -1, error);
  });

  test('a PUT typo of "history" is refused rather than stored as a field no undo reads', function () {
    assert.strictEqual(typoHistory.status, 400,
      '"histor" is one keystroke from a field the merge reads: ' + JSON.stringify(typoHistory.body));
    const error = typoHistory.body && typoHistory.body.error ? typoHistory.body.error : '';
    assert.ok(error.indexOf('"histor"') !== -1, error);
    assert.ok(error.indexOf('did you mean "history"') !== -1, error);
  });

  test('a bookkeeping key is still merged, not refused', function () {
    assert.strictEqual(bookkeeping.status, 200,
      'a caller own key is not a typo of anything the write reads: ' + JSON.stringify(bookkeeping.body));
  });

  test('a returned "derived" round-trips through PUT', function () {
    assert.strictEqual(roundTrip.status, 200,
      'GET returns derived, so a GET-modify-PUT cycle carries it back: ' + JSON.stringify(roundTrip.body));
  });

  test('the correct spelling still renames', function () {
    assert.strictEqual(renamed.status, 200, JSON.stringify(renamed.body));
    assert.strictEqual(storedAfterRename.name, 'Site C');
  });
}

main().then(function () { server.close(); done(); }).catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  try { server.close(); } catch (e) { /* already closed */ }
  process.exitCode = 1;
  done();
});
