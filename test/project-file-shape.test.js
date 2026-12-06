'use strict';
// A project *file* that is not a project object is a named fault, not a 500 and not a 200.
//
// The last two shape suites pinned what is *inside* a project file: an entry that is not an object
// (gh#289) and a list that is not a list (`test/plant-list-shape.test.js`). This is the same defect
// one level further out - the value `JSON.parse` returns for the file itself. Measured on main at
// 8802b98, through the real server, against a data directory holding each of these as `p*.json`:
//
//   file holds   GET /api/projects/<id>                    GET /api/projects
//   ----------   ---------------------------------------   --------------------------------
//   null         500 "Cannot read properties of null"      row "(unreadable) x.json" + TypeError
//   [1,2]        200 {"0":1,"1":2,...} five "nodes"        row with no id, no error
//   "glassforge" 200 {"0":"g","1":"l",...}                 same anonymous row
//   42           200 {} plus a derived block               same
//
// A 500 is the one status docs/API.md reserves for the server breaking; a 200 that spreads an
// array's indices into a project is worse, because a tool that exported a list of projects is read
// back as a plant with no nodes and no complaint. A file in `GF_DATA/projects/` is user work (an
// interrupted save, an editor that wrote an empty buffer), so the fault is a sentence naming the
// file and what it holds - and DELETE must still remove it, or the user cannot clear the file
// through the only surface they use.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const store = require('../server/store');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-file-shape-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

// One healthy project, so the guard is shown to be about the root and not about refusing files.
const HEALTHY = {
  id: 'phealthy001',
  name: 'Healthy plant',
  createdAt: '2026-12-06T00:00:00.000Z',
  updatedAt: '2026-12-06T00:00:00.000Z',
  nodes: [
    { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
    { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 }
  ],
  spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 300, strands: [1] }],
  history: [],
  version: 1
};
fs.writeFileSync(path.join(projectsDir, HEALTHY.id + '.json'), JSON.stringify(HEALTHY, null, 2));

// id -> the JSON text, and the words the refusal must use for the value it holds.
const BROKEN = new Map([
  ['pbnull0001', { text: 'null', holds: 'null' }],
  ['pbarray0001', { text: '[1,2]', holds: 'an array' }],
  ['pbstring001', { text: '"glassforge"', holds: 'a string' }],
  ['pbnumber001', { text: '42', holds: 'a number' }]
]);
for (const [id, file] of BROKEN) {
  fs.writeFileSync(path.join(projectsDir, id + '.json'), file.text);
}

// ---- the store, before any HTTP ----------------------------------------------------------------

test('readProject refuses a root that is not a project object, naming the file and what it holds', function () {
  for (const [id, file] of BROKEN) {
    let caught = null;
    try { store.readProject(id, dataRoot); } catch (err) { caught = err; }
    assert.ok(caught, id + ': readProject returned a value that is not a project');
    assert.strictEqual(caught.code, 'ENOTPROJECT', id + ': ' + caught.message);
    // 3.0 words: the name the user sees in the directory, and the kind of value that is in it.
    assert.ok(caught.message.indexOf(id + '.json') !== -1, id + ': ' + caught.message);
    assert.ok(caught.message.indexOf(file.holds) !== -1, id + ': ' + caught.message);
    assert.ok(caught.message.indexOf('a project is a JSON object') !== -1, id + ': ' + caught.message);
  }
});

test('the healthy file still reads, so the guard is about the root and nothing else', function () {
  const project = store.readProject(HEALTHY.id, dataRoot);
  assert.strictEqual(project.id, HEALTHY.id);
  assert.strictEqual(project.nodes.length, 2);
});

// ---- the same files over HTTP ------------------------------------------------------------------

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

  for (const [id, file] of BROKEN) {
    const detail = await request('GET', '/api/projects/' + id);
    test(id + ': GET answers 404 with the sentence, never 500 and never 200', function () {
      assert.strictEqual(detail.status, 404, id + ': ' + detail.text.slice(0, 200));
      assert.ok(detail.body.error.indexOf(id + '.json') !== -1, detail.body.error);
      assert.ok(detail.body.error.indexOf(file.holds) !== -1, detail.body.error);
    });
  }

  const listed = await request('GET', '/api/projects');
  test('the picker names each broken file and can still identify it', function () {
    assert.strictEqual(listed.status, 200, listed.text.slice(0, 200));
    for (const [id, file] of BROKEN) {
      const row = listed.body.projects.filter(function (p) { return p.id === id; })[0];
      assert.ok(row, id + ' is not in the list: ' + listed.text.slice(0, 400));
      assert.strictEqual(row.name, '(unreadable) ' + id + '.json');
      assert.ok(row.error && row.error.indexOf('a project is a JSON object') !== -1, id + ': ' + row.error);
      assert.ok(row.error.indexOf(file.holds) !== -1, id + ': ' + row.error);
      assert.strictEqual(row.nodes, undefined, id + ': a broken root was counted as a plant');
    }
    // The healthy row is untouched by the guard.
    const healthy = listed.body.projects.filter(function (p) { return p.id === HEALTHY.id; })[0];
    assert.ok(healthy, 'the healthy project fell out of the list');
    assert.strictEqual(healthy.name, 'Healthy plant');
    assert.strictEqual(healthy.nodes, 2);
  });

  const edited = await request('POST', '/api/projects/pbarray0001/ops', { op: 'rename', name: 'Nope' });
  test('an edit against a broken root is a 404 with the sentence, not a 500', function () {
    assert.strictEqual(edited.status, 404, edited.status + ': ' + edited.text.slice(0, 200));
    assert.ok(edited.body.error.indexOf('pbarray0001.json') !== -1, edited.body.error);
  });

  // DELETE is the one route that must not need to read the file: a broken file the user cannot
  // remove through the API is a broken file they must find on disk first.
  for (const [id] of BROKEN) {
    const removed = await request('DELETE', '/api/projects/' + id);
    test(id + ': DELETE removes a file it cannot read as a project', function () {
      assert.strictEqual(removed.status, 200, id + ': ' + removed.text.slice(0, 200));
      assert.strictEqual(removed.body.removed, true);
      assert.ok(!fs.existsSync(path.join(projectsDir, id + '.json')), id + ' is still on disk');
    });
  }

  const missing = await request('DELETE', '/api/projects/pgone00001');
  test('DELETE of an id with no file is still a 404', function () {
    assert.strictEqual(missing.status, 404, missing.text.slice(0, 200));
    assert.ok(/no project with id/.test(missing.body.error), missing.body.error);
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
  done();
}

main().catch(function (err) { console.error(err && err.stack || err); process.exit(1); });
