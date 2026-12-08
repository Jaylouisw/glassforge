'use strict';
// A project file whose bytes are not JSON at all is the same unreadable file as one whose root is
// not a project - and it was the one file that answered a parser instead of a sentence.
//
// `projectProblem` in `server/store.js` reads the value `JSON.parse` returns, so a file the parser
// throws on never reaches it: the `SyntaxError` escaped both readers. Measured on main at 8854ce5
// over the real server, against a data directory holding `{"id": "trunc1", "name": "Week 42` (a hand
// edit saved mid-string, the shape a truncated copy leaves):
//
//   GET /api/projects/trunc1   404 {"error":"Expected property name or '}' in JSON at position 1
//                                                   (line 1 column 2)"}
//   GET /api/projects          a row "(unreadable) trunc1.json" whose error is that same V8 sentence
//
// The status was right - the plant cannot be read - and the sentence was not: it names no file, says
// nothing about what a project is, offers no way out, and leaks the engine's own wording into a page
// a person reads. docs/API.md answers "a project file that does not hold a project" with a `404`
// "naming the file and what it holds"; a file a parser cannot read is that file with more bytes, so
// it takes the same sentence, with the parser's own position as the detail.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const store = require('../server/store');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-not-json-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-06T00:00:00.000Z';

/** One healthy PON, so the only fault in the directory is a file's bytes. */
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

/** Every way a file's bytes can stop being JSON: cut mid-string, cut mid-array, and never JSON. */
const BAD_BYTES = {
  trunc1: '{\n  "id": "trunc1",\n  "name": "Week 42 estate',
  trunc2: '[{"id": "x"',
  garb1: 'garbage'
};

fs.writeFileSync(path.join(projectsDir, 'healthy1.json'), JSON.stringify(HEALTHY, null, 2));
for (const id of Object.keys(BAD_BYTES)) {
  fs.writeFileSync(path.join(projectsDir, id + '.json'), BAD_BYTES[id]);
}

// ---- the store, before any HTTP -----------------------------------------------------------------

test('readProject names a file whose bytes are not JSON, and says what a project is', function () {
  for (const id of Object.keys(BAD_BYTES)) {
    let threw = null;
    try { store.readProject(id, dataRoot); } catch (err) { threw = err; }
    assert.ok(threw, id + ': a file that is not JSON was read as a project');
    // The sentence has to be usable on its own: the file it is about, what a project is, and the
    // fact that the bytes - not the plant - are what could not be read.
    assert.ok(threw.message.indexOf(id + '.json') !== -1,
      id + ': the sentence does not name the file: ' + threw.message);
    assert.ok(threw.message.indexOf('not JSON') !== -1,
      id + ': the sentence does not say the bytes are not JSON: ' + threw.message);
    assert.ok(/JSON object with an id, nodes and spans/.test(threw.message),
      id + ': the sentence does not say what a project is: ' + threw.message);
    assert.notStrictEqual(threw.code, 'ENOENT', 'a present file is not a missing one');
  }
});

test('the parser position survives in the sentence, so the edit can be found', function () {
  // The one thing a parser knows that the store does not is where the file stopped being JSON.
  // Dropping it would trade one opaque sentence for another.
  let threw = null;
  try { store.readProject('trunc1', dataRoot); } catch (err) { threw = err; }
  assert.ok(threw, 'trunc1 was read as a project');
  assert.ok(/line \d+ column \d+|position \d+|Unexpected|Expected/.test(threw.message),
    'the sentence carries no parser position: ' + threw.message);
});

test('the list labels such a file (unreadable) with the sentence, never as a project row', function () {
  const rows = store.listProjects(dataRoot);
  const healthy = rows.filter(function (r) { return r.id === 'healthy1'; })[0];
  assert.ok(healthy, 'the healthy project fell out of the list: ' + JSON.stringify(rows));
  assert.strictEqual(healthy.name, 'Healthy estate');
  for (const id of Object.keys(BAD_BYTES)) {
    const row = rows.filter(function (r) { return r.id === id; })[0];
    assert.ok(row, id + ' is not in the list: ' + JSON.stringify(rows));
    assert.strictEqual(row.name, '(unreadable) ' + id + '.json');
    assert.ok(row.error && row.error.indexOf(id + '.json') !== -1,
      id + ': the row does not name the file: ' + JSON.stringify(row));
    assert.ok(row.error.indexOf('not JSON') !== -1,
      id + ': the row describes a parser, not the file: ' + JSON.stringify(row));
    assert.strictEqual(row.nodes, undefined, id + ': the row counts a plant it does not have');
  }
});

// ---- the same directory over HTTP: every door answers the sentence, none answers a parser ------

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
  const seen = {};
  for (const id of Object.keys(BAD_BYTES)) {
    seen[id] = {
      detail: await request('GET', '/api/projects/' + id),
      bom: await request('GET', '/api/projects/' + id + '/bom'),
      strands: await request('GET', '/api/projects/' + id + '/strands'),
      budget: await request('POST', '/api/projects/' + id + '/budget', {}),
      printed: await request('GET', '/print/project/' + id),
      edited: await request('POST', '/api/projects/' + id + '/ops', { op: 'rename', name: 'x' })
    };
  }
  const listed = await request('GET', '/api/projects');
  // Deleting the file is one of the ways out the sentence names, so it has to work on bad bytes.
  const deleted = await request('DELETE', '/api/projects/garb1');
  const afterDelete = await request('GET', '/api/projects/garb1');

  test('one file that is not JSON does not take the healthy project down with it', function () {
    assert.strictEqual(healthy.status, 200, healthy.status + ': ' + healthy.text.slice(0, 200));
    assert.strictEqual(healthy.body.name, 'Healthy estate');
    assert.deepStrictEqual(healthy.body.derived.errors, []);
  });

  test('every door answers 404 with the unreadable-file sentence, never a bare parser message', function () {
    for (const id of Object.keys(BAD_BYTES)) {
      for (const door of Object.keys(seen[id])) {
        const r = seen[id][door];
        assert.strictEqual(r.status, 404, id + ' ' + door + ' answered ' + r.status + ': ' + r.text.slice(0, 200));
        const sentence = door === 'printed' ? r.text : (r.body && r.body.error) || '';
        assert.ok(sentence.indexOf(id + '.json') !== -1,
          id + ' ' + door + ' does not name the file: ' + sentence.slice(0, 200));
        assert.ok(sentence.indexOf('not JSON') !== -1,
          id + ' ' + door + ' describes a parser, not the file: ' + sentence.slice(0, 200));
        assert.ok(/JSON object with an id, nodes and spans/.test(sentence),
          id + ' ' + door + ' does not say what a project is: ' + sentence.slice(0, 200));
      }
    }
  });

  test('the picker carries the same sentence for a file that is not JSON', function () {
    assert.strictEqual(listed.status, 200);
    for (const id of Object.keys(BAD_BYTES)) {
      const row = listed.body.projects.filter(function (p) { return p.id === id; })[0];
      assert.ok(row, id + ' is not in the picker: ' + listed.text.slice(0, 300));
      assert.strictEqual(row.name, '(unreadable) ' + id + '.json');
      assert.ok(row.error.indexOf('not JSON') !== -1, id + ' picker row: ' + row.error);
    }
  });

  test('DELETE removes a file the parser refuses, and the id is then a plain 404', function () {
    assert.strictEqual(deleted.status, 200, deleted.status + ': ' + deleted.text.slice(0, 200));
    assert.deepStrictEqual(deleted.body, { id: 'garb1', removed: true });
    assert.strictEqual(fs.existsSync(path.join(projectsDir, 'garb1.json')), false,
      'the file the API reported removed is still on disk');
    assert.strictEqual(afterDelete.status, 404);
    assert.ok(/no project with id "garb1"/.test(afterDelete.body.error), afterDelete.body.error);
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
