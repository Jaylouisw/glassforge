'use strict';
// A project file whose name is not a lowercase slug is a row the picker draws and no door opens.
//
// The store is addressed by file name - `readProject(id)` opens `<id>.json`, `DELETE` removes it,
// `/ops` saves to it - and the id a project carries *is* that name (`withFileId`). But every id rule
// was written as if the only names on disk were the ones `newId()` mints: `[a-z0-9-]{4,64}` in the
// store and `[a-z0-9-]+` in the server's project routes. A copy made in the file manager - Windows
// calls it `Barrio Norte - Copy.json` - is a healthy plant with a name the API cannot spell.
// Measured against the real server with `Barrio Norte.json` on disk:
//
//   GET  /api/projects                  lists { "id": "Barrio Norte", ... } - the row the picker draws
//   GET  /api/projects/Barrio%20Norte   404 { "error": "no such endpoint: /api/projects/Barrio Norte" }
//   GET  /api/projects/Barrio%20Norte/bom        same 404
//   POST /api/projects/Barrio%20Norte/budget     same 404
//   DELETE /api/projects/Barrio%20Norte          same 404
//
// The sentence is the second fault: `no such endpoint` is the answer reserved for a URL that is not
// an endpoint at all, and here the endpoint exists and the file exists. A project the picker lists
// must be one the API can open under that name; a name that does not exist is still `no project
// with id "x"`, and a name that is not one path segment is still refused as an invalid id.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, throws, done } = require('./harness');
const store = require('../server/store');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-id-name-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-08T00:00:00.000Z';

// One healthy PON, with the splitter a real one has: a 300 m span straight into an ONT is 2.3 dBm
// at the receiver, past the -8 dBm overload point, so the control would fail on its own optics
// rather than on the id under test. Two 300 m spans through a 1:8 cassette put ~11 dB in the ODN,
// which budgets `ok`; 300 m of g652d-loose-12 carries 12 strands, so the BOM and the ledger have
// figures that do not depend on the id either.
function plant(name) {
  return {
    name: name,
    createdAt: CREATED,
    updatedAt: CREATED,
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n3', type: 'splitter', model: 'plc-1x8-sca', name: 'Cassette', lat: 51.5002, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n3', cable: 'g652d-loose-12', lengthM: 300, strands: [1] },
      { id: 's2', from: 'n3', to: 'n2', cable: 'g652d-loose-12', lengthM: 300 }
    ],
    history: [],
    version: 1
  };
}

// `Barrio Norte.json` is the file a copy makes; `ab.json` is shorter than the slug floor. Both are
// valid projects, and both are named the way a user's file manager names a file.
const SPACED = Object.assign({ id: 'Barrio Norte' }, plant('Barrio Norte'));
const SHORT = Object.assign({ id: 'ab' }, plant('Short name'));

fs.writeFileSync(path.join(projectsDir, 'Barrio Norte.json'), JSON.stringify(SPACED, null, 2));
fs.writeFileSync(path.join(projectsDir, 'ab.json'), JSON.stringify(SHORT, null, 2));

// ---- the store, before any HTTP --------------------------------------------------------------

test('the picker lists the file under the name it has', function () {
  const ids = store.listProjects(dataRoot).map(function (r) { return r.id; }).sort();
  assert.deepStrictEqual(ids, ['Barrio Norte', 'ab'], 'the picker listed something else: ' + JSON.stringify(ids));
});

test('readProject opens a file whose name has a space and a capital', function () {
  const project = store.readProject('Barrio Norte', dataRoot);
  assert.strictEqual(project.id, 'Barrio Norte', 'the detail answered an id no file has: ' + JSON.stringify(project.id));
  assert.strictEqual(project.name, 'Barrio Norte');
  assert.strictEqual(project.nodes.length, 3);
});

test('readProject opens a name shorter than four characters', function () {
  // The floor was `{4,64}`; nothing about a two-letter file name makes it unreadable.
  assert.strictEqual(store.readProject('ab', dataRoot).id, 'ab');
});

test('an id that is not one path segment is still refused', function () {
  // The reason the id was a slug in the first place: `path.join` must not be given a separator by a
  // caller. Widening the charset must not widen this.
  ['../ab', '..\ab', 'a/b', '', '..'].forEach(function (id) {
    throws(function () { store.readProject(id, dataRoot); },
      'invalid project id', 'readProject(' + JSON.stringify(id) + ')');
  });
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
        resolve({ status: res.statusCode, headers: res.headers, body: json, text: text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// `request()` hands its URL to `http.request(base + pathname)`, which parses it with `new URL` and so
// resolves a dot segment before the request leaves the client. A dot segment that must reach the
// server as written - the case the id rule is about - goes through the options form instead: an
// `options.path` is written to the socket verbatim.
function rawRequest(pathname) {
  return new Promise(function (resolve, reject) {
    const url = new URL(base);
    const req = http.request({ host: url.hostname, port: url.port, path: pathname, method: 'GET' }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (err) { /* the print page is HTML */ }
        resolve({ status: res.statusCode, headers: res.headers, body: json, text: text });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const spaced = encodeURIComponent('Barrio Norte');
  const detail = await request('GET', '/api/projects/' + spaced);
  const bom = await request('GET', '/api/projects/' + spaced + '/bom');
  const strands = await request('GET', '/api/projects/' + spaced + '/strands');
  const budget = await request('POST', '/api/projects/' + spaced + '/budget', {});
  const short = await request('GET', '/api/projects/ab');
  const missing = await request('GET', '/api/projects/missing-one');
  const wrongMethod = await request('POST', '/api/projects/' + spaced);
  const traversal = await request('GET', '/api/projects/..%5Cab');
  const dotSegment = await rawRequest('/api/projects/.');
  const dotDotSegment = await rawRequest('/api/projects/..');
  const percentEncodedDot = await rawRequest('/api/projects/%252E');
  const printed = await request('GET', '/print/project/' + spaced);
  const renamed = await request('POST', '/api/projects/' + spaced + '/ops', { op: 'rename', name: 'Named' });
  // Captured before the delete below, which runs before any `test()` body does.
  const onDisk = JSON.parse(fs.readFileSync(path.join(projectsDir, 'Barrio Norte.json'), 'utf8'));
  const removed = await request('DELETE', '/api/projects/' + spaced);

  test('GET answers the project under the name its file has', function () {
    assert.strictEqual(detail.status, 200, detail.status + ': ' + detail.text.slice(0, 200));
    assert.strictEqual(detail.body.id, 'Barrio Norte');
    assert.deepStrictEqual(detail.body.derived.errors, [], 'a valid plant gained an error: ' + detail.text.slice(0, 300));
  });

  test('the BOM prices the project the picker lists', function () {
    assert.strictEqual(bom.status, 200, bom.status + ': ' + bom.text.slice(0, 200));
    assert.strictEqual(bom.body.lines.length, 2);
    // 2 x (300 m x 1.03) = 618 m of design length on the default 3% overlength.
    assert.strictEqual(bom.body.lines[0].designM, 309, 'the BOM priced ' + JSON.stringify(bom.body.lines));
    assert.strictEqual(bom.body.byCable[0].designM, 618, 'the aggregate priced ' + JSON.stringify(bom.body.byCable));
  });

  test('the strand ledger reads the same file', function () {
    assert.strictEqual(strands.status, 200, strands.status + ': ' + strands.text.slice(0, 200));
    assert.strictEqual(strands.body.totalStrands, 24);
    assert.strictEqual(strands.body.totalUsed, 1);
  });

  test('the signal tab budgets the same file', function () {
    assert.strictEqual(budget.status, 200, budget.status + ': ' + budget.text.slice(0, 200));
    assert.strictEqual(budget.body.budgets.length, 1);
    assert.strictEqual(budget.body.budgets[0].ont, 'n2');
    assert.strictEqual(budget.body.budgets[0].error, undefined, 'the budget answered an error: ' + budget.text.slice(0, 300));
    assert.strictEqual(budget.body.budgets[0].result.verdict, 'ok', 'the verdict moved: ' + budget.text.slice(0, 300));
  });

  test('a name shorter than the old slug floor is a project, not a bad id', function () {
    assert.strictEqual(short.status, 200, short.status + ': ' + short.text.slice(0, 200));
    assert.strictEqual(short.body.id, 'ab');
  });

  test('an id no file has is still answered by name', function () {
    assert.strictEqual(missing.status, 404);
    assert.strictEqual(missing.body.error, 'no project with id "missing-one"',
      'a missing project stopped naming the id: ' + missing.text.slice(0, 200));
  });

  test('a path is not an id: a separator is refused, not followed', function () {
    assert.strictEqual(traversal.status, 404, 'a backslash reached the store as a path: ' + traversal.text.slice(0, 200));
  });

  test('a dot segment is resolved before routing, so `.` is not an id a URL can carry', function () {
    // `readProject('.')` and `readProject('..')` above are refused by the store, but no URL delivers
    // either name: the parser resolves the segment before routing, so `/api/projects/.` arrives at
    // the router as `/api/projects/`, which is not an endpoint. The API doc used to list `.` and `..`
    // among the ids HTTP answers `invalid project id` for; it answers `no such endpoint`, and this is
    // the pair of answers the doc now separates.
    assert.strictEqual(dotSegment.status, 404);
    assert.strictEqual(dotSegment.body.error, 'no such endpoint: /api/projects/',
      'a dot segment reached the store as an id: ' + dotSegment.text.slice(0, 200));
    // `..` resolves one level further: `/api/projects/..` is `/api/`.
    assert.strictEqual(dotDotSegment.status, 404);
    assert.strictEqual(dotDotSegment.body.error, 'no such endpoint: /api/',
      '`..` did not resolve to the projects root: ' + dotDotSegment.text.slice(0, 200));
    // Percent-encoded once the parser still resolves it, so only an encoded *twice* segment is a
    // literal - and `%2E` is an ordinary id, answered by the store rather than by the router.
    assert.strictEqual(percentEncodedDot.status, 404);
    assert.strictEqual(percentEncodedDot.body.error, 'no project with id "%2E"',
      'a double-encoded dot segment stopped being a name: ' + percentEncodedDot.text.slice(0, 200));
  });

  test('the end of the plan reads the file under its name', function () {
    assert.strictEqual(printed.status, 200, printed.status + ': ' + printed.text.slice(0, 200));
    assert.ok(printed.text.indexOf('Barrio Norte') !== -1, 'the plan does not name the project: ' + printed.text.slice(0, 300));
  });

  test('the method gate knows the endpoint, so a wrong method is a 405', function () {
    assert.strictEqual(wrongMethod.status, 405, wrongMethod.text.slice(0, 200));
    assert.ok(/GET/.test(wrongMethod.headers.allow || ''), 'no Allow header: ' + JSON.stringify(wrongMethod.headers));
  });

  test('an edit saves to the file the name points at', function () {
    assert.strictEqual(renamed.status, 200, renamed.status + ': ' + renamed.text.slice(0, 200));
    assert.strictEqual(renamed.body.id, 'Barrio Norte');
    assert.strictEqual(renamed.body.name, 'Named');
    assert.strictEqual(onDisk.name, 'Named', 'the edit did not land in the file the name points at');
  });

  test('DELETE removes the file the picker drew', function () {
    assert.strictEqual(removed.status, 200, removed.text.slice(0, 200));
    assert.ok(!fs.existsSync(path.join(projectsDir, 'Barrio Norte.json')), 'the file survived its own delete');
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
