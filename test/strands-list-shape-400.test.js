'use strict';
// The strand ledger refuses a plant whose list fields are not lists, instead of answering zero.
//
// A project is a JSON file a person can edit, so `nodes: {}` or `spans: "oops"` is a state `validate`
// names by field. `/bom` has refused that file since gh#444 and `/budget` since gh#451;
// `GET /api/projects/:id/strands` was the one derived reader left reading the broken list as an empty
// one - and the ledger is a tick sheet: `overbooked: 0` on a plant whose spans nobody could read is
// not an answer, it is a clean bill.
//
// Measured on main before this suite, through the real server, against a project file with an OLT,
// one ONT and `"spans": "oops"`:
//
//   GET  /api/projects/<id>/bom      400  "spans must be an array - the bill of materials prices a
//                                         list of spans"
//   POST /api/projects/<id>/budget   400  "spans must be an array"
//   GET  /api/projects/<id>/strands  200  {"rows":[],"totalStrands":0,"totalUsed":0,
//                                         "utilisation":0,"overbooked":0}
//
// The last answer is the empty-plant shape a scripted gate reads as every cable having room, for a
// file that holds one. The rule the project keeps for a file it cannot read: name the field, once,
// with the validator's own sentence - `listShapeProblems`, the one definition `/budget` shares.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-strands-list-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-07T00:00:00.000Z';

/** A healthy little PON, so the only fault in the file is the list a fixture breaks. */
function project(id, tweak) {
  const base = {
    id: id,
    name: 'Strand list ' + id,
    createdAt: CREATED,
    updatedAt: CREATED,
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 300, strands: [1] }
    ],
    history: [],
    version: 1
  };
  return Object.assign(base, tweak || {});
}

const fixtures = [
  project('strands-span-string', { spans: 'oops' }),
  project('strands-span-object', { spans: {} }),
  project('strands-node-string', { nodes: 'oops' }),
  project('strands-healthy', {})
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

  const spanString = await request('GET', '/api/projects/strands-span-string/strands');
  test('a plant whose spans is a string is 400 naming spans, not an empty ledger', function () {
    assert.strictEqual(spanString.status, 400, spanString.status + ': ' + spanString.text.slice(0, 200));
    // The validator's sentence, the same one /budget answers: one definition of the fault.
    assert.strictEqual(spanString.body.error, 'spans must be an array');
  });

  const spanObject = await request('GET', '/api/projects/strands-span-object/strands');
  test('a plant whose spans is an object is refused the same way', function () {
    assert.strictEqual(spanObject.status, 400, spanObject.status + ': ' + spanObject.text.slice(0, 200));
    assert.strictEqual(spanObject.body.error, 'spans must be an array');
  });

  const nodeString = await request('GET', '/api/projects/strands-node-string/strands');
  test('a plant whose nodes is a string is refused by field, like /budget', function () {
    assert.strictEqual(nodeString.status, 400, nodeString.status + ': ' + nodeString.text.slice(0, 200));
    assert.strictEqual(nodeString.body.error, 'nodes must be an array');
  });

  const healthy = await request('GET', '/api/projects/strands-healthy/strands');
  test('a healthy plant still answers its ledger', function () {
    // 300 m of g652d-loose-12 with strand 1 listed: 12 strands, 1 used, 11 spare (SPEC section 6).
    assert.strictEqual(healthy.status, 200, healthy.status + ': ' + healthy.text.slice(0, 300));
    assert.strictEqual(healthy.body.totalStrands, 12);
    assert.strictEqual(healthy.body.totalUsed, 1);
    assert.strictEqual(healthy.body.rows.length, 1);
    assert.strictEqual(healthy.body.rows[0].span, 's1');
    assert.strictEqual(healthy.body.overbooked, 0);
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
