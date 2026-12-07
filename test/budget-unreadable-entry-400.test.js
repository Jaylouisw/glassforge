'use strict';
// A plant whose node or span *entry* is not an object cannot be budgeted, and the answer says which.
//
// `test/budget-list-shape-400.test.js` pinned the field guard: a project file whose `nodes` or `spans`
// is not a list is refused with the validator's sentence, once, before any row.
//
// The same file fault has a second shape: the list is a list and an *entry* in it is not an object -
// `spans: [null]` from an interrupted save, or an array where an object belongs. `listOf` filters such
// an entry out so the file stays openable, and `/budget` then walked a plant with a missing span.
// Measured on main before this suite, through the real server, against a healthy OLT-splitter-ONT plant
// with its `s2` replaced by `null`:
//
//   GET  /api/projects/<id>           200 derived.errors "spans[1] is not a span object - a span is an
//                                         object with an id, a cable and a length in metres"
//   GET  /api/projects/<id>/bom       400 "span #1 is not a span object - the bill of materials prices
//                                         objects with an id, a cable and a length in metres"
//   POST /api/projects/<id>/budget    200 {"budgets":[{"ont":"n2","name":null,
//                                         "error":"ont \"n2\" is not connected to the OLT"}]}
//
// The budget's sentence is false: the file wires n2 to the splitter. It sends a planner to rewire a
// house that is wired instead of to the corrupt entry the other two readers name. The budget row is
// the right shape for an ONT that really is disconnected - a plant mid-edit has those - so the fix is
// not to fill the path in, but to read the entry fault first, in the validator's own words.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-budget-entry-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-07T00:00:00.000Z';

/** A healthy little PON, so the only fault in the file is the entry a fixture breaks. */
function project(id, tweak) {
  const base = {
    id: id,
    name: 'Budget entry ' + id,
    createdAt: CREATED,
    updatedAt: CREATED,
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n3', type: 'splitter', model: 'plc-1x8-sca', name: 'Splitter', lat: 51.5002, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n3', cable: 'g652d-loose-12', lengthM: 100, strands: [1] },
      { id: 's2', from: 'n3', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, strands: [1] }
    ],
    history: [],
    version: 1
  };
  return Object.assign(base, tweak || {});
}

const SPAN_SENTENCE = 'spans[1] is not a span object - a span is an object with an id, a cable and a length in metres';
const NODE_SENTENCE = 'nodes[0] is not a node object - a node is an object with an id, a type and a model';

const healthy = project('entry-healthy', {});
const fixtures = [
  // The shape an interrupted save leaves: the list and its neighbours are intact, one entry is nil.
  project('entry-span-null', { spans: [healthy.spans[0], null] }),
  // An array where a span object belongs is not an entry either.
  project('entry-span-array', { spans: [healthy.spans[0], []] }),
  project('entry-node-null', { nodes: [null].concat(healthy.nodes) }),
  healthy
];
for (const fixture of fixtures) {
  fs.writeFileSync(path.join(projectsDir, fixture.id + '.json'), JSON.stringify(fixture, null, 2));
}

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

  const spanNull = await request('POST', '/api/projects/entry-span-null/budget', {});
  test('a plant with a null span entry is refused by index, not blamed on the ONT', function () {
    assert.strictEqual(spanNull.status, 400, spanNull.status + ': ' + spanNull.text.slice(0, 200));
    // The sentence the project page and the printed plan already carry (validate's), so one file is
    // never described three ways.
    assert.strictEqual(spanNull.body.error, SPAN_SENTENCE);
    assert.ok(!spanNull.body.budgets, 'rows were returned beside the refusal');
  });

  const page = await request('GET', '/api/projects/entry-span-null');
  test('the project page names the same entry with the same sentence', function () {
    assert.strictEqual(page.status, 200, page.status + ': ' + page.text.slice(0, 200));
    assert.ok(page.body.derived.errors.indexOf(SPAN_SENTENCE) !== -1,
      JSON.stringify(page.body.derived.errors));
  });

  const spanArray = await request('POST', '/api/projects/entry-span-array/budget', {});
  test('an array in the spans list is not an entry either', function () {
    assert.strictEqual(spanArray.status, 400, spanArray.status + ': ' + spanArray.text.slice(0, 200));
    assert.strictEqual(spanArray.body.error, SPAN_SENTENCE);
  });

  const pinned = await request('POST', '/api/projects/entry-span-null/budget', { ontId: 'n2' });
  test('the pinned ontId form answers the one sentence, not a per-ONT row', function () {
    assert.strictEqual(pinned.status, 400, pinned.status + ': ' + pinned.text.slice(0, 200));
    assert.strictEqual(pinned.body.error, SPAN_SENTENCE);
    assert.ok(!pinned.body.budgets, 'rows were returned beside the refusal');
  });

  const nodeNull = await request('POST', '/api/projects/entry-node-null/budget', {});
  test('a null node entry is refused by index too', function () {
    assert.strictEqual(nodeNull.status, 400, nodeNull.status + ': ' + nodeNull.text.slice(0, 200));
    assert.strictEqual(nodeNull.body.error, NODE_SENTENCE);
  });

  const ok = await request('POST', '/api/projects/entry-healthy/budget', {});
  test('a healthy plant is still budgeted, one row per ONT', function () {
    // The guard reads the entries the file holds, not the plant's design: 200 m through a 1:8
    // splitter is a legal answer and the suite must not take it away.
    assert.strictEqual(ok.status, 200, ok.status + ': ' + ok.text.slice(0, 300));
    assert.strictEqual(ok.body.budgets.length, 1, ok.text.slice(0, 300));
    assert.ok(ok.body.budgets[0].result, ok.text.slice(0, 300));
    assert.strictEqual(ok.body.budgets[0].result.verdict, 'ok');
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
  done();
}

main().catch(function (err) {
  console.error('FAIL suite crashed: ' + (err && err.stack ? err.stack : err));
  require('./harness').state.failed++;
  try { server.close(); } catch (e) { /* already closed */ }
  done();
  process.exitCode = 1;
});
