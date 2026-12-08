'use strict';
// A project file whose own `id` is not its file name is a project the picker lists and cannot open.
//
// The store is addressed by file name: `readProject(id)` opens `<id>.json`, `DELETE` removes that
// file, `/ops` saves to it, and `/print/project/:id` reads it. A file that also states an `id` was
// trusted over its name, so a copy or a rename made by hand kept the old id in its bytes and the
// readers described one file two ways. Measured over the real server with `copied.json` holding
// `"id": "original"` (the plant itself valid):
//
//   GET  /api/projects            listed { "id": "original", ... } - the row the picker links to
//   GET  /api/projects/original   404 { "error": "no project with id \"original\"" }
//   GET  /api/projects/copied     200, but the project it answered said `"id": "original"`
//
// So the project on the list that the planner is shown is the one they cannot open, and the file
// they can open answers with an id no door accepts. The plant is not corrupt, so this is not a
// fault to label `(unreadable)`: a file is not renamed by being read, it is addressed by the name it
// already has, and that name is the project's id.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const store = require('../server/store');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-wrong-id-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-06T00:00:00.000Z';

// One healthy PON, so the only fault in the directory is the id the bytes state.
function plant(name) {
  return {
    name: name,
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

// `copied.json` and `twin.json` are two copies of one estate: both still say `id: "original"`.
// `healthy1.json` is the control, whose id already is its name.
const COPIED = Object.assign({ id: 'original' }, plant('Copied estate'));
const TWIN = Object.assign({ id: 'original' }, plant('Copied estate (second copy)'));
const HEALTHY = Object.assign({ id: 'healthy1' }, plant('Healthy estate'));

fs.writeFileSync(path.join(projectsDir, 'copied.json'), JSON.stringify(COPIED, null, 2));
fs.writeFileSync(path.join(projectsDir, 'twin.json'), JSON.stringify(TWIN, null, 2));
fs.writeFileSync(path.join(projectsDir, 'healthy1.json'), JSON.stringify(HEALTHY, null, 2));

// ---- the store, before any HTTP --------------------------------------------------------------

test('readProject addresses a file by its name, not by the id its bytes state', function () {
  const project = store.readProject('copied', dataRoot);
  // The file is copied.json, so `copied` is the id every door can open. `original` is a name no
  // file has, and it was what the picker used to be told.
  assert.strictEqual(project.id, 'copied', 'a stored project has the id of its file, got ' + JSON.stringify(project.id));
  assert.strictEqual(project.name, 'Copied estate', 'adopting the file name must not touch the plant');
  assert.strictEqual(project.nodes.length, 2);
});

test('a read does not rewrite the user work on disk', function () {
  store.readProject('copied', dataRoot);
  const onDisk = JSON.parse(fs.readFileSync(path.join(projectsDir, 'copied.json'), 'utf8'));
  // The stale id is metadata; the plant beside it is a week of survey, and a read is not a write.
  assert.strictEqual(onDisk.id, 'original', 'reading the file rewrote it');
  assert.deepStrictEqual(onDisk.nodes.map(function (n) { return n.id; }), ['n1', 'n2']);
});

test('two copies of one estate are two rows under their own names, not one id twice', function () {
  const rows = store.listProjects(dataRoot);
  const ids = rows.map(function (r) { return r.id; }).sort();
  assert.deepStrictEqual(ids, ['copied', 'healthy1', 'twin'], 'the picker listed ids no file has: ' + JSON.stringify(ids));
  assert.strictEqual(rows.filter(function (r) { return r.id === 'original'; }).length, 0,
    'a row under the stale id is the row that cannot be opened');
  const copied = rows.filter(function (r) { return r.id === 'copied'; })[0];
  assert.strictEqual(copied.error, undefined, 'a readable project is not an unreadable row: ' + copied.error);
  assert.strictEqual(copied.name, 'Copied estate');
  assert.strictEqual(copied.nodes, 2);
  assert.strictEqual(copied.onts, 1);
});

test('the control still reads under the id that agrees with its name', function () {
  assert.strictEqual(store.readProject('healthy1', dataRoot).id, 'healthy1');
  assert.strictEqual(store.readProject('twin', dataRoot).id, 'twin');
});

// ---- the same directory over HTTP: every door opens the row the picker drew -------------------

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

  const detail = await request('GET', '/api/projects/copied');
  const stale = await request('GET', '/api/projects/original');
  const printed = await request('GET', '/print/project/copied');
  const renamed = await request('POST', '/api/projects/copied/ops', { op: 'rename', name: 'Named at last' });
  const sibling = await request('GET', '/api/projects/twin');
  const listed = await request('GET', '/api/projects');
  const onDisk = JSON.parse(fs.readFileSync(path.join(projectsDir, 'copied.json'), 'utf8'));

  test('GET answers the project under the id its file names', function () {
    assert.strictEqual(detail.status, 200, detail.status + ': ' + detail.text.slice(0, 200));
    assert.strictEqual(detail.body.id, 'copied', 'the detail answered an id no file has: ' + JSON.stringify(detail.body.id));
    assert.deepStrictEqual(detail.body.derived.errors, [], 'a valid plant must not gain an error');
  });

  test('the stale id in the bytes opens nothing, which is why the row must not carry it', function () {
    // The measured failure, kept as the assertion: this is the href the picker used to draw.
    assert.strictEqual(stale.status, 404, 'a file was reached under an id no file is named: ' + stale.text.slice(0, 200));
    assert.strictEqual(stale.body.error, 'no project with id "original"', 'the 404 stopped naming the id: ' + stale.text.slice(0, 200));
  });

  test('the printed plan reads the file under its name', function () {
    assert.strictEqual(printed.status, 200, printed.status + ': ' + printed.text.slice(0, 200));
    assert.ok(printed.text.indexOf('project copied') !== -1,
      'the plan does not name the project by its file: ' + printed.text.slice(0, 300));
  });

  test('an edit saves under the file name and repairs the stale id in the bytes', function () {
    assert.strictEqual(renamed.status, 200, renamed.status + ': ' + renamed.text.slice(0, 200));
    assert.strictEqual(renamed.body.id, 'copied');
    assert.strictEqual(renamed.body.name, 'Named at last');
    // The write is where the metadata is corrected: the file now states the id every door uses.
    assert.strictEqual(onDisk.id, 'copied', 'the saved file still states the stale id: ' + JSON.stringify(onDisk.id));
    assert.strictEqual(onDisk.name, 'Named at last');
  });

  test('one copy being repaired does not change how the other is addressed', function () {
    assert.strictEqual(sibling.status, 200, sibling.status + ': ' + sibling.text.slice(0, 200));
    assert.strictEqual(sibling.body.id, 'twin');
    assert.strictEqual(sibling.body.name, 'Copied estate (second copy)');
  });

  test('the picker row is the edited project, under the id the detail answers', function () {
    assert.strictEqual(listed.status, 200);
    const row = listed.body.projects.filter(function (p) { return p.id === 'copied'; })[0];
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
