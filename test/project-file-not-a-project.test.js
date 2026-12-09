'use strict';
// A project file whose bytes parse but whose root is not a project - an array from a tool that
// exported a list, a `null` from an interrupted save - is the fault `projectProblem` names. It was
// named on every door that reads one project and *not* on the picker's row: `GET /api/projects`
// listed `[1,2,3].json` with `error: "does not hold a project - ..."`, a clause beginning mid
// sentence and naming no file, where `GET /api/projects/arr` answered `the project file "arr.json"
// does not hold a project - ...`.
//
// docs/API.md: the file "is a `404` naming the file and what it holds", and the list carries "that
// sentence" - one sentence, two readers. A row that starts at the second clause reads as a rendering
// fault, and a caller who logs `row.error` has lost the name of the file to open.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const store = require('../server/store');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-not-a-project-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

/** Each root a JSON file can hold and still not be a project, and the word the sentence uses. */
const BAD_ROOTS = {
  arr: { bytes: '[1,2,3]', shape: 'an array' },
  nil: { bytes: 'null', shape: 'null' },
  str: { bytes: '"just a label"', shape: 'a string' },
  num: { bytes: '42', shape: 'the number 42' },
  // A root that IS an object and still holds no project: a GeoJSON export dropped in the data
  // directory, a saved API error, anything that parses as `{...}` without a plant. It used to be
  // read as a project - `GET /api/projects/<id>` answered 200 with no `nodes`/`spans`, the printed
  // plan rendered a plant with none, and the picker drew a row with no name and no error, the exact
  // blank row this suite is here to prevent one root shape further out.
  obj: {
    bytes: '{"type":"FeatureCollection","features":[]}',
    shape: 'an object with neither a "nodes" nor a "spans" list'
  }
};

// The boundary, on purpose: a JSON object carrying ONE of the plant's two lists is a project with a
// fault the validator names (`spans must be an array`), not a file that holds no project. It stays
// readable and keeps its name - the object rule may not widen into a refusal of half-written plants.
const HALF_PLANT = { id: 'halfplant', name: 'Half a plant', nodes: [] };
fs.writeFileSync(path.join(projectsDir, 'halfplant.json'), JSON.stringify(HALF_PLANT, null, 2));

const HEALTHY = {
  id: 'healthy1',
  name: 'Healthy estate',
  createdAt: '2026-12-06T00:00:00.000Z',
  updatedAt: '2026-12-06T00:00:00.000Z',
  nodes: [{ id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 }],
  spans: [],
  history: [],
  version: 1
};

fs.writeFileSync(path.join(projectsDir, 'healthy1.json'), JSON.stringify(HEALTHY, null, 2));
for (const id of Object.keys(BAD_ROOTS)) {
  fs.writeFileSync(path.join(projectsDir, id + '.json'), BAD_ROOTS[id].bytes);
}

// ---- the store, before any HTTP -----------------------------------------------------------------

test('readProject names the file and the root it holds', function () {
  for (const id of Object.keys(BAD_ROOTS)) {
    let threw = null;
    try { store.readProject(id, dataRoot); } catch (err) { threw = err; }
    assert.ok(threw, id + ': a root that is not a project was read as one');
    assert.strictEqual(threw.message,
      'the project file "' + id + '.json" does not hold a project - a project is a JSON object with' +
      ' an id, nodes and spans, and this file holds ' + BAD_ROOTS[id].shape,
      id + ': the sentence does not name the file and its root: ' + threw.message);
  }
});

test('an object root with one of the plant two lists is a project, not an unreadable file', function () {
  const rows = store.listProjects(dataRoot);
  const row = rows.filter(function (r) { return r.id === 'halfplant'; })[0];
  assert.ok(row, 'the half-written plant fell out of the picker: ' + JSON.stringify(rows));
  assert.strictEqual(row.name, 'Half a plant', 'a readable file kept its name');
  assert.strictEqual(row.error, undefined, 'a project with a named plant fault is not "(unreadable)"');
});

test('the picker carries the same sentence as the door, not its second clause', function () {
  const rows = store.listProjects(dataRoot);
  const healthy = rows.filter(function (r) { return r.id === 'healthy1'; })[0];
  assert.ok(healthy, 'the healthy project fell out of the list: ' + JSON.stringify(rows));
  for (const id of Object.keys(BAD_ROOTS)) {
    const row = rows.filter(function (r) { return r.id === id; })[0];
    assert.ok(row, id + ' is not in the list: ' + JSON.stringify(rows));
    assert.strictEqual(row.name, '(unreadable) ' + id + '.json');
    let threw = null;
    try { store.readProject(id, dataRoot); } catch (err) { threw = err; }
    // One sentence, two readers: a row that logs the second half of it leaves its reader to guess
    // which file to open.
    assert.strictEqual(row.error, threw.message,
      id + ': the row and the door describe one fault in two sentences: ' + row.error);
    assert.ok(row.error.indexOf('"' + id + '.json"') !== -1,
      id + ': the row does not name the file: ' + row.error);
    assert.strictEqual(row.nodes, undefined, id + ': the row counts a plant it does not have');
  }
});

// ---- the same directory over HTTP ---------------------------------------------------------------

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
        try { json = JSON.parse(text); } catch (err) { /* the print page is HTML */ }
        resolve({ status: res.statusCode, body: json, text: text });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;
  const listed = await request('GET', '/api/projects');
  const doors = {};
  for (const id of Object.keys(BAD_ROOTS)) doors[id] = await request('GET', '/api/projects/' + id);

  test('the picker row and the 404 answer one sentence about one file', function () {
    assert.strictEqual(listed.status, 200);
    for (const id of Object.keys(BAD_ROOTS)) {
      const row = listed.body.projects.filter(function (p) { return p.id === id; })[0];
      assert.ok(row, id + ' is not in the picker: ' + listed.text.slice(0, 300));
      assert.strictEqual(doors[id].status, 404, id + ': ' + doors[id].text.slice(0, 200));
      assert.strictEqual(row.error, doors[id].body.error,
        id + ': the picker and the door disagree: ' + row.error + ' / ' + doors[id].body.error);
    }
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
