'use strict';
// A plant whose list fields are not lists cannot be budgeted, and the answer says which field.
//
// `test/plant-list-shape.test.js` pinned the tolerant readers: a project file with `nodes: {}` or
// `spans: "oops"` (a hand edit, a merge that kept `{}` where a list belongs, a tool that wrote a
// string) opens, prints and lists, and `GET /api/projects/:id` names the fault in `derived.errors`.
// `/bom` was taught to refuse the same file with a 400 naming the field (gh#444), because a purchase
// order cannot be priced from it.
//
// `/api/projects/:id/budget` was left reading the broken list as an empty one, and an empty answer
// is not a refusal. Measured on main before this suite, through the real server:
//
//   a project with `nodes: "oops"` and an ONT named n2 in the text
//     POST /budget {}           200 {"budgets":[]} - the same answer a plant with no ONTs gives, so
//                               `budgets.every(row => row.result.verdict === 'ok')` is vacuously true
//     POST /budget {ontId:n2}   400 "no node with id \"n2\" - this project has no ONTs" - a sentence
//                               naming the id and the plant, for a file whose `nodes` is a string
//   a project with `spans: "oops"` and two healthy nodes
//     POST /budget {}           200 with one row repeating "trace needs a plant object with nodes and
//                               spans" - the per-ONT shape gh#440 exists to stop, and a sentence that
//                               does not name the field the validator names
//
// The rule the project keeps for a file it cannot read: name the field, once, before any row. This
// suite re-drives `/budget` against both files and asserts the validator's own sentence comes back.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-budget-list-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-07T00:00:00.000Z';

/** A healthy little PON, so the only fault in the file is the list a fixture breaks. */
function project(id, tweak) {
  const base = {
    id: id,
    name: 'Budget list ' + id,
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

const fixtures = [
  project('budget-node-string', { nodes: 'oops' }),
  project('budget-node-object', { nodes: {} }),
  project('budget-span-string', { spans: 'oops' }),
  project('budget-healthy', {})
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

  const nodeString = await request('POST', '/api/projects/budget-node-string/budget', {});
  test('a plant whose nodes is a string is refused by field, not answered as no ONTs', function () {
    assert.strictEqual(nodeString.status, 400, nodeString.status + ': ' + nodeString.text.slice(0, 200));
    // The validator's own sentence: one definition, so /budget cannot describe the file differently
    // from GET /api/projects/:id.
    assert.strictEqual(nodeString.body.error, 'nodes must be an array');
  });

  const nodeObject = await request('POST', '/api/projects/budget-node-object/budget', {});
  test('a plant whose nodes is an object is refused the same way', function () {
    assert.strictEqual(nodeObject.status, 400, nodeObject.status + ': ' + nodeObject.text.slice(0, 200));
    assert.strictEqual(nodeObject.body.error, 'nodes must be an array');
  });

  const pinned = await request('POST', '/api/projects/budget-node-string/budget', { ontId: 'n2' });
  test('an ontId on such a file names the field, not "this project has no ONTs"', function () {
    // The plant in the file does have n2: the ONT is in the text and only the list around it is a
    // string. "no node with id ... this project has no ONTs" is a sentence about a plant nobody
    // wrote, and a caller cannot act on it without opening the file.
    assert.strictEqual(pinned.status, 400, pinned.status + ': ' + pinned.text.slice(0, 200));
    assert.strictEqual(pinned.body.error, 'nodes must be an array');
  });

  const spanString = await request('POST', '/api/projects/budget-span-string/budget', {});
  test('a plant whose spans is a string is one 400 naming spans, not a row per ONT', function () {
    assert.strictEqual(spanString.status, 400, spanString.status + ': ' + spanString.text.slice(0, 200));
    assert.strictEqual(spanString.body.error, 'spans must be an array');
    assert.ok(!spanString.body.budgets, 'rows were returned beside the refusal');
  });

  const pinnedSpan = await request('POST', '/api/projects/budget-span-string/budget', { ontId: 'n2' });
  test('the pinned form answers the same single sentence', function () {
    assert.strictEqual(pinnedSpan.status, 400, pinnedSpan.status + ': ' + pinnedSpan.text.slice(0, 200));
    assert.strictEqual(pinnedSpan.body.error, 'spans must be an array');
  });

  const healthy = await request('POST', '/api/projects/budget-healthy/budget', {});
  test('a healthy plant is still budgeted, one row per ONT', function () {
    // The guard is about the shape the file was read with, not about refusing plants: 300 m of
    // through a 1:8 splitter at 1490 nm is a legal answer and the suite must not take it away.
    assert.strictEqual(healthy.status, 200, healthy.status + ': ' + healthy.text.slice(0, 300));
    assert.strictEqual(healthy.body.budgets.length, 1, healthy.text.slice(0, 300));
    assert.ok(healthy.body.budgets[0].result, healthy.text.slice(0, 300));
    assert.strictEqual(healthy.body.budgets[0].result.verdict, 'ok');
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
