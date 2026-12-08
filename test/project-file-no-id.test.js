'use strict';
// A project file whose root is an object with no id is a project the picker cannot open.
//
// The store is addressed by file name: readProject(id) opens <id>.json, DELETE removes it, and
// /undo has always written that name back onto a project that arrived without one. A file holding
// a plant but no id was read as-is instead, so the readers disagreed about one file. Measured over
// the real server against the same valid PON with its id line deleted:
//
//   GET  /api/projects            a row with no id and no error - nothing for the picker to open,
//                                 the exact failure store.js projectProblem says must not happen
//   GET  /api/projects/noid1      a project whose own id is missing
//   POST /api/projects/noid1/ops  500 {"error":"project.id is required before saving"} - a 500,
//                                 which docs/API.md reserves for the server breaking, for a file
//                                 the user can fix
//   POST /api/projects/noid1/undo 200 - and it writes "id": "noid1" into the file
//
// The plant is not corrupt, so the answer is to read the file name as the project's id: never to
// call a good plant unreadable, and never to answer 500 for a saved file.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const store = require('../server/store');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-no-id-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-06T00:00:00.000Z';

// One healthy PON, so the only fault in the directory is a missing id.
function plant() {
  return {
    name: 'Anon estate',
    createdAt: CREATED,
    updatedAt: CREATED,
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 300, strands: [1] }
    ],
    history: [],
    version: 1
  };
}

// The control keeps its id; the subject has the same plant with no id at all.
const HEALTHY = Object.assign({ id: 'healthy1' }, plant(), { name: 'Healthy estate' });
const NO_ID = plant();

fs.writeFileSync(path.join(projectsDir, 'healthy1.json'), JSON.stringify(HEALTHY, null, 2));
fs.writeFileSync(path.join(projectsDir, 'noid1.json'), JSON.stringify(NO_ID, null, 2));

// ---- the store, before any HTTP --------------------------------------------------------------

test('readProject reads a file with no id as the project its filename names', function () {
  const project = store.readProject('noid1', dataRoot);
  // The file is noid1.json; the project holds no id of its own, so the file name is it.
  assert.strictEqual(project.id, 'noid1', 'a stored project has the id of its file, got ' + JSON.stringify(project.id));
  assert.strictEqual(project.name, 'Anon estate', 'adopting the id must not touch the plant');
  assert.strictEqual(project.nodes.length, 2);
});

test('a project that states its own id keeps it', function () {
  assert.strictEqual(store.readProject('healthy1', dataRoot).id, 'healthy1');
});

test('the picker lists a file with no id as a project row, not an unopenable one', function () {
  const rows = store.listProjects(dataRoot);
  const row = rows.filter(function (r) { return r.id === 'noid1'; })[0];
  assert.ok(row, 'the project is not in the list by its filename: ' + JSON.stringify(rows));
  assert.strictEqual(row.error, undefined, 'a readable project is not an unreadable row: ' + row.error);
  assert.strictEqual(row.name, 'Anon estate', 'the row lost the name the picker draws');
  assert.strictEqual(row.nodes, 2);
  assert.strictEqual(row.onts, 1);
});

// ---- the same directory over HTTP: the write doors agree with the read doors ------------------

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
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (err) { /* the print page is HTML */ }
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

  const detail = await request('GET', '/api/projects/noid1');
  const bom = await request('GET', '/api/projects/noid1/bom');
  const renamed = await request('POST', '/api/projects/noid1/ops', { op: 'rename', name: 'Named at last' });
  const listed = await request('GET', '/api/projects');
  const onDisk = JSON.parse(fs.readFileSync(path.join(projectsDir, 'noid1.json'), 'utf8'));

  test('GET answers the project under the id its file names', function () {
    assert.strictEqual(detail.status, 200, detail.status + ': ' + detail.text.slice(0, 200));
    assert.strictEqual(detail.body.id, 'noid1', 'the detail has no id: ' + JSON.stringify(detail.body.id));
    assert.deepStrictEqual(detail.body.derived.errors, [], 'a valid plant must not gain an error');
  });

  test('/bom prices it rather than refusing it', function () {
    assert.strictEqual(bom.status, 200, bom.status + ': ' + bom.text.slice(0, 200));
    assert.strictEqual(bom.body.spanCount, 1);
  });

  test('an edit saves instead of answering 500 project.id is required before saving', function () {
    assert.strictEqual(renamed.status, 200, renamed.status + ': ' + renamed.text.slice(0, 200));
    assert.strictEqual(renamed.body.id, 'noid1');
    assert.strictEqual(renamed.body.name, 'Named at last');
    // The file it wrote carries the id every later read is addressed by.
    assert.strictEqual(onDisk.id, 'noid1', 'the saved file still has no id: ' + JSON.stringify(onDisk.id));
    assert.strictEqual(onDisk.name, 'Named at last');
  });

  test('the picker row is the edited project, under its id', function () {
    assert.strictEqual(listed.status, 200);
    const row = listed.body.projects.filter(function (p) { return p.id === 'noid1'; })[0];
    assert.ok(row, 'the edited project fell out of the picker: ' + listed.text.slice(0, 300));
    assert.strictEqual(row.error, undefined);
    assert.strictEqual(row.name, 'Named at last');
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
  done();
}

main().catch(function (err) {
  // A rejected promise would otherwise vanish into an unhandled rejection and be read as a pass.
  console.error('FAIL the suite threw before its assertions\n      ' + (err && err.stack ? err.stack : err));
  process.exitCode = 1;
  done();
});
