'use strict';
// `POST /api/projects` reads `name` and `olt` and builds the project itself, so a body that also
// carries a plant is not stored - and it answered `201` for it anyway. Measured on main at 7de0123,
// a POST of `{ name, nodes: [olt, splitter, ont], spans: [two spans] }` answered 201 with a project
// whose `/bom` was `{ lines: [], byCable: [], spanCount: 0 }`: the plant was dropped and the caller
// held a create response that reads as success. A create that answers 201 for a plant it did not
// store is a project that looks saved and is empty - the same reason an unknown `name` or `olt` is
// refused here rather than saved.
//
// The refusal is narrow: it names the project fields the create does not store (the shape
// `engine/project.js` `createProject` builds, plus the `derived` block a GET adds) and leaves a
// caller's own bookkeeping key alone. `PUT /api/projects/:id` is the door that stores a plant, and
// it validates it before it lands.
//
// One keystroke out is the same dropped value, and the exact-spelling check above cannot see it:
// measured over the real server, `{ nmae: 'Site A' }` answered 201 with a project named "Untitled
// project", and `{ name, olts }` answered 201 with a plant that was never planted. A near miss of
// `name` or `olt` is refused with the spelling it meant, through the same matcher the budget and
// the cable calculation use (`engine/design-fields.js`). It stays narrow: `notes` is one
// substitution from `nodes`, so the plant fields are not matched and a bookkeeping key is still
// ignored; and the matcher's four-character floor leaves a three-letter slip of `olt` (`otl`) out
// of reach, as it leaves `pom` out of reach for `pon`.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-create-'));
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

// The plant the caller thinks it is creating: one of each node, two measured spans.
const PLANT = {
  nodes: [
    { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
    { id: 'n2', type: 'splitter', model: 'plc-1x8-sca', name: 'S1', lat: 51.504, lon: -0.1 },
    { id: 'n3', type: 'ont', model: 'gpon-ont-4ge', name: 'H1', lat: 51.506, lon: -0.1 }
  ],
  spans: [
    { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 450, splices: 2, closures: 1 },
    { id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-2', lengthM: 120, splices: 2, closures: 1 }
  ]
};

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  // Every answer is fetched before a case is registered: the harness scores a case when it is
  // registered, so an `async` body would assert after the summary had already been printed.
  const before = await request('GET', '/api/projects');
  // Red before the guard: this answered 201 with an empty project, so nodes and spans were reported
  // as created and were not on disk.
  const planted = await request('POST', '/api/projects', Object.assign({ name: 'planted' }, PLANT));
  const afterRefusal = await request('GET', '/api/projects');
  const plain = await request('POST', '/api/projects', { name: 'plain' });
  const rooted = await request('POST', '/api/projects', { name: 'rooted', olt: 'gpon-c-plus-8' });
  const noted = await request('POST', '/api/projects', { name: 'noted', notes: 'phase 2, surveyed 6 Dec' });
  const copied = await request('POST', '/api/projects', { name: 'copy', id: 'abc123', history: [], version: 2 });
  // The engine's own name for nodes+spans: `replacePlant` takes it and `synthesise` returns it, and
  // a create answered 201 for it while storing neither list (gh#617). One spelling over from the
  // guard above, so it is filed here rather than left to the next caller who designs then creates.
  // The same body one keystroke out. Red before the guard: each of these answered 201 with a
  // project that had dropped the value the caller typed.
  const beforeTypos = await request('GET', '/api/projects');
  const typoName = await request('POST', '/api/projects', { nmae: 'Site A' });
  const typoOlt = await request('POST', '/api/projects', { name: 'typo-olt', olts: ['gpon-c-plus-8'] });
  const caseSlip = await request('POST', '/api/projects', { Name: 'Site B' });
  const afterTypos = await request('GET', '/api/projects');
  const beforePlant = await request('GET', '/api/projects');
  const plantedByPlant = await request('POST', '/api/projects', { name: 'planted-by-plant', plant: PLANT });
  const afterPlantRefusal = await request('GET', '/api/projects');

  test('a create that carries a plant is refused, naming the fields it cannot store', function () {
    assert.strictEqual(planted.status, 400,
      'POST with nodes and spans answered ' + planted.status + ' - a create stores neither, so a ' +
      '201 says a plant was saved that is not there');
    const message = planted.body && planted.body.error;
    assert.ok(message, 'the refusal must carry an error sentence');
    assert.ok(message.indexOf('"nodes"') !== -1, 'the refusal names "nodes": ' + message);
    assert.ok(message.indexOf('"spans"') !== -1, 'the refusal names "spans": ' + message);
    assert.ok(message.indexOf('PUT /api/projects') !== -1,
      'the refusal says which endpoint does store a plant: ' + message);
  });

  test('a refused create leaves no project behind', function () {
    assert.strictEqual(afterRefusal.body.projects.length, before.body.projects.length,
      'a refused create wrote a project anyway');
  });

  test('a create that carries only what it reads is still a 201', function () {
    assert.strictEqual(plain.status, 201, 'a create from { name } answered ' + plain.status);
    assert.strictEqual(rooted.status, 201, 'a create from { name, olt } answered ' + rooted.status);
    assert.strictEqual(rooted.body.nodes.length, 1, 'the olt create planted the root node');
  });

  test('a bookkeeping key is not refused', function () {
    assert.strictEqual(noted.status, 201,
      'a create carrying a bookkeeping key answered ' + noted.status + ' - the guard is about the ' +
      'project fields it cannot store, not about every unknown key');
  });

  test('the whole project shape is refused, not only nodes and spans', function () {
    assert.strictEqual(copied.status, 400,
      'a create carrying id/history/version answered ' + copied.status + ' - the store assigns all three');
    assert.ok(copied.body.error.indexOf('"id"') !== -1, 'the refusal names "id": ' + copied.body.error);
  });

  test('a create carrying the plant under the name the design path uses is refused too', function () {
    assert.strictEqual(plantedByPlant.status, 400,
      'POST with a `plant` answered ' + plantedByPlant.status + ' - the create stores nodes and spans, ' +
      'and `plant` is what the design path calls them, so a 201 says a plant was saved that is not there');
    const message = plantedByPlant.body && plantedByPlant.body.error;
    assert.ok(message, 'the refusal must carry an error sentence');
    assert.ok(message.indexOf('"plant"') !== -1, 'the refusal names "plant": ' + message);
    assert.ok(message.indexOf('PUT /api/projects') !== -1,
      'the refusal says which endpoint does store a plant: ' + message);
    assert.strictEqual(afterPlantRefusal.body.projects.length, beforePlant.body.projects.length,
      'a create refused for its `plant` wrote a project anyway');
  });

  test('a typo of "name" is refused with the spelling it meant, not saved as Untitled', function () {
    assert.strictEqual(typoName.status, 400,
      'POST with "nmae" answered ' + typoName.status + ' - a create reads "name", so a 201 has ' +
      'dropped the name the caller typed and saved "Untitled project" instead');
    const message = typoName.body && typoName.body.error;
    assert.ok(message, 'the refusal must carry an error sentence');
    assert.ok(message.indexOf('"nmae"') !== -1, 'the refusal names the field it received: ' + message);
    assert.ok(message.indexOf('did you mean "name"') !== -1,
      'the refusal names the field that was meant: ' + message);
  });

  test('a typo of "olt" is refused rather than creating a project with no root', function () {
    assert.strictEqual(typoOlt.status, 400,
      'POST with "olts" answered ' + typoOlt.status + ' - a 201 plants nothing and its budget ' +
      'reads "exactly one olt or headend node is required, found 0"');
    const message = typoOlt.body && typoOlt.body.error;
    assert.ok(message.indexOf('"olts"') !== -1, 'the refusal names the field it received: ' + message);
    assert.ok(message.indexOf('did you mean "olt"') !== -1,
      'the refusal names the field that was meant: ' + message);
  });

  test('a case slip is the same near miss', function () {
    assert.strictEqual(caseSlip.status, 400,
      'POST with "Name" answered ' + caseSlip.status + ' - JSON field names are case-sensitive, ' +
      'so a 201 drops the name');
    assert.ok(caseSlip.body.error.indexOf('did you mean "name"') !== -1,
      'the refusal names the casing that is read: ' + caseSlip.body.error);
  });

  test('a create refused for a typo writes nothing', function () {
    assert.strictEqual(afterTypos.body.projects.length, beforeTypos.body.projects.length,
      'a create refused for a mistyped field wrote a project anyway');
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
