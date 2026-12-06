'use strict';
// A project file whose root is not a project is a sentence, not a 500.
//
// `test/plant-list-shape.test.js` fixed this one level down: a `nodes` or `spans` that is not a list
// is named by field, and the picker still draws that project by name. This is the same rule at the
// file's root - the value `JSON.parse` returns for the whole file. Measured on main at 8802b98,
// driven through the real server against a data directory holding:
//
//   file "null"          GET /api/projects/<id>    500  "Cannot read properties of null (reading 'id')"
//                        GET /api/projects          a row "(unreadable) <id>.json" whose error is
//                                                   that TypeError
//                        DELETE /api/projects/<id>  404 - the file could not even be removed
//   file "[1,2]"         GET /api/projects/<id>    200  {"0":1,"1":2,"derived":{...}}: the array's
//                                                   indices spread into a project object, and the
//                                                   picker row carries no id and no error
//   file "\"glassforge\""  GET /api/projects/<id>  200  {"0":"g","1":"l",...} - five "nodes" in a
//                                                   project with no plant at all
//
// A project file is user work - a week of survey can live in it - so the store owes the person a
// sentence naming what the file holds and a way out of it. docs/API.md reserves the `500` for "the
// server broke, not that your design is wrong", which is not what an interrupted save is. So: the
// list labels the file `(unreadable)` and carries the sentence; the detail, `/bom`, `/ops` and the
// printed plan answer `404` with it; and `DELETE` still removes the file, because deleting it is one
// of the two ways to fix it (the other is editing it).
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

const CREATED = '2026-12-06T00:00:00.000Z';

/** One healthy PON, so the only fault in the directory is a file's root. */
const HEALTHY = {
  id: 'healthy1',
  name: 'Healthy estate',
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

/** Every root shape a tool or an interrupted save can leave in a project file. */
const ROOTS = {
  rootnull: { text: 'null', holds: 'null' },
  rootarr: { text: '[1,2]', holds: 'an array' },
  rootstr: { text: '"glassforge"', holds: 'a string' },
  rootnum: { text: '42', holds: 'the number 42' }
};

fs.writeFileSync(path.join(projectsDir, 'healthy1.json'), JSON.stringify(HEALTHY, null, 2));
for (const id of Object.keys(ROOTS)) {
  fs.writeFileSync(path.join(projectsDir, id + '.json'), ROOTS[id].text);
}

// ---- the store, before any HTTP: the reader names the file, the list labels it -----------------

test('readProject refuses a file whose root is not a project, by name and by shape', function () {
  for (const id of Object.keys(ROOTS)) {
    let threw = null;
    try { store.readProject(id, dataRoot); } catch (err) { threw = err; }
    assert.ok(threw, id + ': the file was read as a project');
    assert.ok(threw.message.indexOf(id + '.json') !== -1, id + ': ' + threw.message);
    assert.ok(threw.message.indexOf(ROOTS[id].holds) !== -1,
      id + ': the sentence does not say what the file holds: ' + threw.message);
    assert.ok(/JSON object with an id, nodes and spans/.test(threw.message),
      id + ': the sentence does not say what a project is: ' + threw.message);
    assert.notStrictEqual(threw.code, 'ENOENT', 'a present file is not a missing one');
  }
});

test('the list labels such a file (unreadable) with the sentence, never as a project row', function () {
  const rows = store.listProjects(dataRoot);
  const healthy = rows.filter(function (r) { return r.id === 'healthy1'; })[0];
  assert.ok(healthy, 'the healthy project fell out of the list: ' + JSON.stringify(rows));
  assert.strictEqual(healthy.name, 'Healthy estate');
  assert.strictEqual(healthy.nodes, 2);
  for (const id of Object.keys(ROOTS)) {
    const row = rows.filter(function (r) { return r.id === id; })[0];
    assert.ok(row, id + ' is not in the list: ' + JSON.stringify(rows));
    assert.strictEqual(row.name, '(unreadable) ' + id + '.json');
    assert.ok(row.error && row.error.indexOf(ROOTS[id].holds) !== -1,
      id + ': the row does not say what the file holds: ' + JSON.stringify(row));
    assert.strictEqual(row.nodes, undefined, id + ': the row counts a plant it does not have');
  }
});

// ---- the same directory over HTTP: every door answers a sentence, none answers a 500 -----------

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

  const healthy = await request('GET', '/api/projects/healthy1');

  const details = {};
  const boms = {};
  const printed = {};
  const edited = {};
  for (const id of Object.keys(ROOTS)) {
    details[id] = await request('GET', '/api/projects/' + id);
    boms[id] = await request('GET', '/api/projects/' + id + '/bom');
    printed[id] = await request('GET', '/print/project/' + id);
    edited[id] = await request('POST', '/api/projects/' + id + '/ops', { op: 'rename', name: 'x' });
  }

  const listed = await request('GET', '/api/projects');
  // The file is removed through the API, then read again: deleting it is the way out the sentence
  // names, so it has to work on the file the reader refuses.
  const deleted = await request('DELETE', '/api/projects/rootnull');
  const afterDelete = await request('GET', '/api/projects/rootnull');

  test('one unreadable file does not take the healthy project down with it', function () {
    assert.strictEqual(healthy.status, 200, healthy.status + ': ' + healthy.text.slice(0, 200));
    assert.strictEqual(healthy.body.name, 'Healthy estate');
    assert.strictEqual(healthy.body.derived.stats.nodes, 2);
    assert.deepStrictEqual(healthy.body.derived.errors, []);
  });

  test('the detail answers 404 naming the file and what it holds, not a 500', function () {
    for (const id of Object.keys(ROOTS)) {
      const r = details[id];
      assert.strictEqual(r.status, 404, id + ' answered ' + r.status + ': ' + r.text.slice(0, 200));
      assert.ok(r.body && typeof r.body.error === 'string', id + ': no sentence: ' + r.text.slice(0, 200));
      assert.ok(r.body.error.indexOf(id + '.json') !== -1, id + ': ' + r.body.error);
      assert.ok(r.body.error.indexOf(ROOTS[id].holds) !== -1,
        id + ': the sentence does not say what the file holds: ' + r.body.error);
    }
  });

  test('/bom and /ops answer the same sentence, and never a 500', function () {
    for (const id of Object.keys(ROOTS)) {
      assert.strictEqual(boms[id].status, 404, id + ' /bom answered ' + boms[id].status);
      assert.ok(boms[id].body.error.indexOf(ROOTS[id].holds) !== -1, id + ' /bom: ' + boms[id].body.error);
      assert.strictEqual(edited[id].status, 404, id + ' /ops answered ' + edited[id].status);
      assert.ok(edited[id].body.error.indexOf(ROOTS[id].holds) !== -1, id + ' /ops: ' + edited[id].body.error);
    }
  });

  test('the printed plan is the 404 page naming the file, not a 500', function () {
    for (const id of Object.keys(ROOTS)) {
      assert.strictEqual(printed[id].status, 404, id + ' print answered ' + printed[id].status);
      assert.ok(printed[id].text.indexOf(ROOTS[id].holds) !== -1,
        id + ': the page does not say what the file holds');
    }
  });

  test('the picker carries the sentence for every unreadable file', function () {
    assert.strictEqual(listed.status, 200);
    for (const id of Object.keys(ROOTS)) {
      const row = listed.body.projects.filter(function (p) { return p.id === id; })[0];
      assert.ok(row, id + ' is not in the list: ' + listed.text.slice(0, 300));
      assert.strictEqual(row.name, '(unreadable) ' + id + '.json');
      assert.ok(row.error.indexOf(ROOTS[id].holds) !== -1, id + ': ' + row.error);
    }
  });

  test('DELETE removes the file the reader refuses, and the id is then a plain 404', function () {
    assert.strictEqual(deleted.status, 200, deleted.status + ': ' + deleted.text.slice(0, 200));
    assert.deepStrictEqual(deleted.body, { id: 'rootnull', removed: true });
    assert.strictEqual(fs.existsSync(path.join(projectsDir, 'rootnull.json')), false,
      'the file the API reported removed is still on disk');
    assert.strictEqual(afterDelete.status, 404);
    assert.ok(/no project with id "rootnull"/.test(afterDelete.body.error), afterDelete.body.error);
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
