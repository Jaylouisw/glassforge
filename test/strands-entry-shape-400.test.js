'use strict';
// The strand ledger refuses a plant whose spans hold an entry it cannot read, instead of skipping it.
//
// `GET /api/projects/:id/strands` refuses a plant whose `nodes` or `spans` is not a list (gh#501):
// the ledger used to read the broken list as empty and answer `{"rows":[],"totalStrands":0,
// "totalUsed":0,"utilisation":0,"overbooked":0}` - a clean bill for a file it could not see. The
// entry one level down is the same fault: `strandLedger` skips a span that is not an object, so a
// file holding `"spans": [null]` still answers 200 with no rows, and a file holding a readable span
// plus a null answers 200 with a ledger for the part of the plant it could read - no row, no count
// and no warning for the cable that could not be measured.
//
// `/bom` and `/budget` already refuse that file by position, with the validator's own sentence:
//
//   POST /api/projects/<id>/budget   400  "spans[0] is not a span object - a span is an object with
//                                          an id, a cable and a length in metres"
//   GET  /api/projects/<id>/bom      400  "span #0 is not a span object - the bill of materials
//                                          prices objects with an id, a cable and a length in metres"
//   GET  /api/projects/<id>/strands  200  {"rows":[],"totalStrands":0,...}   (before this suite)
//
// The ledger is a tick sheet, so its refusal uses `entryShapeProblems` - the helper `/budget`
// shares - narrowed to the list this reader walks. A null node is not a cable fact the ledger
// states, and `/strands` does not walk `nodes`; it stays `/budget`'s refusal, not this one.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-strands-entry-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-07T00:00:00.000Z';

/** A healthy little PON, so the only fault in the file is the entry a fixture breaks. */
function project(id, tweak) {
  const base = {
    id: id,
    name: 'Strand entry ' + id,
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

const readable = { id: 's2', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 120, strands: [1, 2] };

const fixtures = [
  // The one span in the file is unreadable: without the refusal this is the empty-plant shape.
  project('strands-entry-null', { spans: [null] }),
  // One readable span and one that is not: without the refusal the answer is a partial ledger.
  project('strands-entry-mixed', { spans: [readable, null] }),
  // A text entry is the same fault, named by position.
  project('strands-entry-text', { spans: [readable, 'oops'] }),
  // A null node is not a span: the ledger walks spans, and this plant must still answer.
  project('strands-entry-null-node', {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      null,
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 }
    ]
  }),
  project('strands-entry-healthy', {})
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
        try { json = JSON.parse(text); } catch (err) { /* not a JSON answer */ }
        resolve({ status: res.statusCode, body: json, text: text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const SPAN_ENTRY = 'spans[0] is not a span object - a span is an object with an id, a cable and a length in metres';

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  // The helper narrowed to `spans` names a span entry and not one of the node list, so the route can
  // ask for the list it walks; the default is still both lists, which is what `/budget` answers with.
  test('entryShapeProblems narrows to the list it is given', function () {
    const plant = project('helper');
    plant.nodes.push(null);
    plant.spans = [null];
    assert.deepStrictEqual(engine.network.entryShapeProblems(plant, ['spans']), [SPAN_ENTRY]);
    // No `kinds`: the call `/budget` makes, naming both lists.
    assert.strictEqual(engine.network.entryShapeProblems(plant).length, 2,
      engine.network.entryShapeProblems(plant).join('; '));
  });

  const nullSpan = await request('GET', '/api/projects/strands-entry-null/strands');
  test('a plant whose only span is null is 400 naming the entry, not an empty ledger', function () {
    assert.strictEqual(nullSpan.status, 400, nullSpan.status + ': ' + nullSpan.text.slice(0, 200));
    assert.strictEqual(nullSpan.body.error, SPAN_ENTRY);
  });

  const mixed = await request('GET', '/api/projects/strands-entry-mixed/strands');
  test('a readable span beside an unreadable one is no partial ledger', function () {
    // The readable span is spans[0]; the null is spans[1]. Without the refusal: one row counted and
    // one cable silently missing from the tick sheet.
    assert.strictEqual(mixed.status, 400, mixed.status + ': ' + mixed.text.slice(0, 200));
    assert.strictEqual(mixed.body.error, SPAN_ENTRY.replace('spans[0]', 'spans[1]'));
  });

  const text = await request('GET', '/api/projects/strands-entry-text/strands');
  test('an entry that is text is the same refusal, by position', function () {
    assert.strictEqual(text.status, 400, text.status + ': ' + text.text.slice(0, 200));
    assert.strictEqual(text.body.error, SPAN_ENTRY.replace('spans[0]', 'spans[1]'));
  });

  const nullNode = await request('GET', '/api/projects/strands-entry-null-node/strands');
  test('a null node is not a cable the ledger counts, so the ledger still answers', function () {
    // One 12-fibre span, strand 1 listed: 12 strands, 1 used, 11 spare.
    assert.strictEqual(nullNode.status, 200, nullNode.status + ': ' + nullNode.text.slice(0, 200));
    assert.strictEqual(nullNode.body.rows.length, 1);
    assert.strictEqual(nullNode.body.totalStrands, 12);
    assert.strictEqual(nullNode.body.totalUsed, 1);
  });

  const healthy = await request('GET', '/api/projects/strands-entry-healthy/strands');
  test('a healthy plant still answers its ledger', function () {
    assert.strictEqual(healthy.status, 200, healthy.status + ': ' + healthy.text.slice(0, 300));
    assert.strictEqual(healthy.body.totalStrands, 12);
    assert.strictEqual(healthy.body.totalUsed, 1);
    assert.strictEqual(healthy.body.overbooked, 0);
  });

  // The same file through `/budget`: one fault, one sentence, whichever reader names it.
  const budget = await request('POST', '/api/projects/strands-entry-null/budget', {});
  test('the budget names the same entry in the same words', function () {
    assert.strictEqual(budget.status, 400, budget.status + ': ' + budget.text.slice(0, 200));
    assert.strictEqual(budget.body.error, SPAN_ENTRY);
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
