'use strict';
// A list that is not a list is a named fault, not a stack trace.
//
// `test/plant-entry-shape.test.js` pinned the *entry*: a `null` where a node or a span belongs is
// refused by position, and every derived reader skips it. This is the same file one level up - a
// project whose `nodes` or `spans` is not an array at all (a hand edit, a merge that kept `{}` where
// the list should be, a tool that wrote a string). `validate` has always named it (`nodes must be an
// array`), but the readers that `GET /api/projects/:id` builds `derived` from did not survive the
// file, so the named fault never reached the person who could fix it.
//
// Measured on main before this suite, driven through the real server against a project file with
// `"nodes": {}` and a healthy OLT inside it:
//
//   GET /api/projects/<id>      500 "(project.nodes || []).filter is not a function"
//   GET /api/projects           200, but the entry is named "(unreadable) <id>.json" with that
//                               TypeError as its message - the null-entry defect again, for the list
//                               itself: the picker draws a corrupt file instead of the project
//   GET /print/project/<id>     500, so the crew's page is not printed either
//   POST /api/projects/<id>/ops 500 out of `next.nodes.some` - an edit the caller cannot make
//
// A file with `"spans": "oops"` fails the same way from `strandLedger`, `stats`, `summary` and the
// `/bom` error reader. The rule the project already keeps: a project is user work, so a fault in it
// is a sentence naming the field - not a 500 that locks the user out of the file they need to edit.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-list-shape-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-06T00:00:00.000Z';

/** A healthy little PON, so the only fault in the file is the list the suite is about. */
function project(id, tweak) {
  const base = {
    id: id,
    name: 'List shape ' + id,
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
  return Object.assign(base, tweak || {});
}

for (const fixture of [
  project('plist-node', { nodes: {} }),
  project('plist-span', { spans: 'oops' })
]) {
  fs.writeFileSync(path.join(projectsDir, fixture.id + '.json'), JSON.stringify(fixture, null, 2));
}

// ---- the engine readers, before any HTTP: each one must answer rather than throw ---------------

test('validate names a list that is not a list, by field', function () {
  const nodeFault = engine.network.validate(project('plist-node', { nodes: {} }), registry);
  assert.strictEqual(nodeFault.ok, false);
  assert.deepStrictEqual(nodeFault.errors, ['nodes must be an array']);
  const spanFault = engine.network.validate(project('plist-span', { spans: 'oops' }), registry);
  assert.strictEqual(spanFault.ok, false);
  assert.deepStrictEqual(spanFault.errors, ['spans must be an array']);
});

test('the derived readers read a non-array list as empty instead of dereferencing it', function () {
  // `nodes: {}` leaves the healthy span readable, which is the point: one broken list must not take
  // the readers down with it, and the parts of the plant that are fine are still reported.
  const nodeBroken = project('plist-node', { nodes: {} });
  const spanBroken = project('plist-span', { spans: 'oops' });
  const nodeStats = engine.network.stats(nodeBroken, registry);
  assert.strictEqual(nodeStats.nodes, 0);
  assert.strictEqual(nodeStats.spans, 1);
  assert.strictEqual(nodeStats.strands.rows.length, 1, 'the span list is still there to read');
  assert.deepStrictEqual(engine.network.spliceTable(nodeBroken, registry).points, []);
  assert.deepStrictEqual(engine.network.capacity(nodeBroken, registry).problems,
    ['capacity needs exactly one olt/headend root, found 0']);

  const spanStats = engine.network.stats(spanBroken, registry);
  assert.strictEqual(spanStats.nodes, 2);
  assert.strictEqual(spanStats.spans, 0);
  assert.deepStrictEqual(engine.network.strandLedger(spanBroken, registry).rows, []);
  assert.deepStrictEqual(engine.network.spliceTable(spanBroken, registry).points, []);
  assert.strictEqual(engine.network.capacity(spanBroken, registry).problems.length, 0);
  assert.strictEqual(engine.project.summary(spanBroken, registry).capacity.technology, 'pon');
});

test('the counts agree with the list the plant actually has', function () {
  // `nodes: {}` has no nodes, however many keys the object holds: the count is the list's length.
  const summary = engine.project.summary(project('plist-node', { nodes: {} }), registry);
  assert.strictEqual(summary.nodes, 0, JSON.stringify(summary));
  assert.strictEqual(summary.spans, 1, 'the spans list is still there');
  const spanSummary = engine.project.summary(project('plist-span', { spans: 'oops' }), registry);
  assert.strictEqual(spanSummary.nodes, 2);
  assert.strictEqual(spanSummary.spans, 0, 'a string of five letters is not five spans');
});

test('an edit against such a file is refused by field, not thrown out of it', function () {
  const applied = engine.project.apply(project('plist-node', { nodes: {} }),
    { op: 'rename', name: 'Renamed' });
  assert.ok(applied.error, 'the edit was accepted against a list that is not a list');
  assert.strictEqual(applied.error, 'nodes must be an array');
});

// ---- the same files over HTTP: the project opens, the picker names it, the plan prints ---------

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

  const detail = await request('GET', '/api/projects/plist-node');
  test('a project whose nodes is not a list opens and names the field', function () {
    assert.strictEqual(detail.status, 200, detail.status + ': ' + detail.text.slice(0, 200));
    assert.ok(detail.body.derived, 'no derived block');
    assert.ok(detail.body.derived.errors.indexOf('nodes must be an array') !== -1,
      JSON.stringify(detail.body.derived.errors));
    assert.strictEqual(detail.body.derived.stats.nodes, 0);
    assert.strictEqual(detail.body.derived.summary.nodes, 0);
    // The spans in that file are healthy and still counted.
    assert.strictEqual(detail.body.derived.stats.spans, 1);
  });

  const listed = await request('GET', '/api/projects');
  test('the picker draws it by name, not as an unreadable file', function () {
    const row = listed.body.projects.filter(function (p) { return p.id === 'plist-node'; })[0];
    assert.ok(row, 'the project is not in the list: ' + listed.text.slice(0, 300));
    assert.strictEqual(row.name, 'List shape plist-node');
    assert.ok(!row.error, 'the file was labelled unreadable: ' + row.error);
    assert.strictEqual(row.nodes, 0);
    assert.strictEqual(row.spans, 1);
  });

  const printed = await request('GET', '/print/project/plist-node');
  test('the printed plan prints the fault instead of a 500', function () {
    assert.strictEqual(printed.status, 200, printed.status + ': ' + printed.text.slice(0, 200));
    assert.ok(printed.text.indexOf('nodes must be an array') !== -1, 'the page does not name the fault');
  });

  const edited = await request('POST', '/api/projects/plist-node/ops', { op: 'rename', name: 'Renamed' });
  test('an edit is a 400 naming the field, and the file is left alone', function () {
    assert.strictEqual(edited.status, 400, edited.status + ': ' + edited.text.slice(0, 200));
    assert.strictEqual(edited.body.error, 'nodes must be an array');
    const onDisk = JSON.parse(fs.readFileSync(path.join(projectsDir, 'plist-node.json'), 'utf8'));
    assert.strictEqual(onDisk.name, 'List shape plist-node', 'the refused edit moved the file');
  });

  const spanDetail = await request('GET', '/api/projects/plist-span');
  test('a spans list that is not a list is named the same way', function () {
    assert.strictEqual(spanDetail.status, 200, spanDetail.status + ': ' + spanDetail.text.slice(0, 200));
    assert.ok(spanDetail.body.derived.errors.indexOf('spans must be an array') !== -1,
      JSON.stringify(spanDetail.body.derived.errors));
    assert.strictEqual(spanDetail.body.derived.stats.spans, 0);
  });

  const bom = await request('GET', '/api/projects/plist-span/bom');
  test('the bill of materials answers a 400 naming spans, not a 500 out of its own error reader', function () {
    assert.strictEqual(bom.status, 400, bom.status + ': ' + bom.text.slice(0, 200));
    assert.ok(/spans must be an array/.test(bom.body.error), bom.body.error);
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
