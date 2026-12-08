'use strict';
// gh#678: `fibers` on a span was a 400 on one write door and a silent 200 on the other.
//
// gh#667/#668 made `validate()` refuse a key `suggestField` maps to a field the model reads, so `PUT`
// and `/ops` agree about a near miss. The orthographic rule (case, plural, prefix, one edit) cannot
// see a word that names the same thing, and the catalogue supplies the wrong word itself: every cable
// publishes `fiberCount` and `fibersPerTube`. Measured over the real server on a two-node plant
// (OLT -> ONT, g657a2-drop-4, 100 m), a span carrying `fibers: [1, 2]` was:
//
//   PUT /api/projects/:id   200, the key stored, `strands: undefined` - the ledger then read
//                           0 of 4 used with two strands assigned, and the splice sheet had no rows;
//   /ops add-span           400, "not one of them", with no suggestion, because it is not a slip.
//
// The fix is a short synonym table in `suggestField` (`fibers`/`fibres` -> `strands`,
// `cableModel` -> `cable`), consulted only when the field it names is in the list being checked.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const designFields = require('../engine/design-fields');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();
const SPAN_FIELDS = engine.network.SPAN_FIELDS;
const NODE_FIELDS = ['id', 'type', 'model', 'name', 'lat', 'lon'];

// A valid PON with one drop that carries either a strand list or the key under test.
function plantWithSpan(extra) {
  return {
    name: 'Synonym door',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.501, lon: -0.1 }
    ],
    spans: [Object.assign({ id: 's1', from: 'n1', to: 'n2', cable: 'g657a2-drop-4', lengthM: 100,
      purpose: 'drop' }, extra || {})]
  };
}

test('the word for a strand list resolves to `strands`, both spellings', function () {
  // `fiberCount` and `fibersPerTube` are the catalogue's own field names, so `fibers` is the spelling a
  // caller has in front of them; `fibres` is the same noun in the catalogue's prose.
  assert.strictEqual(designFields.suggestField('fibers', SPAN_FIELDS), 'strands');
  assert.strictEqual(designFields.suggestField('fibres', SPAN_FIELDS), 'strands');
  // Every other part field is `model`, so a span's cable slug under `cableModel` is the same silence.
  assert.strictEqual(designFields.suggestField('cableModel', SPAN_FIELDS), 'cable');
});

test('the synonym only fires when the field it names is in the list being checked', function () {
  // A node has no `strands`, so `fibers` on a node is a caller's own key, not a slip: unchanged.
  assert.strictEqual(designFields.suggestField('fibers', NODE_FIELDS), null);
  assert.strictEqual(designFields.suggestField('fibres', NODE_FIELDS), null);
});

test('singular `fiber`/`fibre` stays out: on a span it is a count or a glass grade', function () {
  // The boundary the table states. A guard that refused `fibre` would refuse the name of the thing the
  // cable is made of, and that narrowness is what lets the rule be trusted on a caller's own keys.
  assert.strictEqual(designFields.suggestField('fiber', SPAN_FIELDS), null);
  assert.strictEqual(designFields.suggestField('fibre', SPAN_FIELDS), null);
});

test('the write gate refuses a span carrying `fibers`, naming `strands`', function () {
  const errors = engine.network.validate(plantWithSpan({ fibers: [1, 2] }), registry).errors;
  assert.strictEqual(errors.length, 1, 'one sentence for the one key: ' + errors.join(' | '));
  assert.ok(errors[0].indexOf('"fibers"') !== -1, 'the refusal quotes the key: ' + errors[0]);
  assert.ok(errors[0].indexOf('did you mean "strands"?') !== -1, 'and names the field it meant: ' + errors[0]);
});

test('the edit path refuses the same key with the same suggestion', function () {
  // `apply` is what `/ops` calls: before this, its sentence said only "not one of them".
  const project = { id: 'p1', name: 'p', nodes: [], spans: [], history: [], version: 1 };
  const applied = engine.project.apply(project, { op: 'add-span', span: {
    from: 'n1', to: 'n2', cable: 'g657a2-drop-4', lengthM: 100, fibers: [1, 2]
  } }, {});
  assert.ok(applied.error, 'add-span with `fibers` is refused');
  assert.ok(applied.error.indexOf('did you mean "strands"?') !== -1,
    'the suggestion is in the sentence: ' + applied.error);
});

test('a caller\'s unrelated key still passes and is kept', function () {
  // The rule the module header states: refusing every unknown key would refuse a caller who is not
  // wrong. `notes` is not a word for a field, so it is stored and read by nobody - as before.
  const ok = engine.network.validate(plantWithSpan({ notes: 'surveyed 2026-12-08' }), registry);
  assert.deepStrictEqual(ok.errors, [], 'a span note is not a defect: ' + ok.errors.join(' | '));
  assert.strictEqual(ok.warnings.length, 0);
});

test('a surface whose field list has no `strands` still ignores `fibres`', function () {
  // The budget reads a design through PON_DESIGN_FIELDS, which has no strand list: a budget design
  // carrying `fibres` is a caller's key there, and the alias must not turn it into a refusal.
  const r = engine.budget.opticalBudget({
    olt: { model: 'gpon-b-plus-8' }, ont: { model: 'gpon-ont-4ge' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 100 }], fibres: [1]
  }, registry);
  // 0.1 km x 0.22 dB/km = 0.022 dB, and the unknown top-level key changed nothing.
  assert.strictEqual(Math.round(r.odnLossDb * 1000) / 1000, 0.022, 'the loss is the fibre alone');
});

// ---------------------------------------------------------------- the two doors, over HTTP

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-synonym-'));
const server = createServer({ dataRoot: dataRoot });
let base = null;

function request(method, pathname, body) {
  return new Promise(function (resolve, reject) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(base + pathname, {
      method: method,
      headers: Object.assign({}, payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {})
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (err) { /* not JSON */ }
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

  const putProject = await request('POST', '/api/projects', { name: 'PUT door' });
  const put = await request('PUT', '/api/projects/' + putProject.body.id, plantWithSpan({ fibers: [1, 2] }));

  test('PUT answers 400 naming `strands`, not a 200 that keeps a key nothing reads', function () {
    assert.strictEqual(put.status, 400, 'expected a 400, got ' + put.status + ': ' + put.text.slice(0, 220));
    const errors = (put.body && put.body.errors) || [];
    assert.ok(errors.join(' ').indexOf('did you mean "strands"?') !== -1,
      'the refusal carries the suggestion: ' + errors.join(' | '));
  });

  const opsProject = await request('POST', '/api/projects', { name: 'ops door' });
  const opsId = opsProject.body.id;
  const nodes = [
    { op: 'add-node', node: { type: 'olt', model: 'gpon-b-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 } },
    { op: 'add-node', node: { type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.501, lon: -0.1 } }
  ];
  for (const node of nodes) {
    const seeded = await request('POST', '/api/projects/' + opsId + '/ops', node);
    if (seeded.status !== 200) throw new Error('seed failed: ' + seeded.text.slice(0, 200));
  }
  const ops = await request('POST', '/api/projects/' + opsId + '/ops', {
    op: 'add-span',
    span: { from: 'n1', to: 'n2', cable: 'g657a2-drop-4', lengthM: 100, fibres: [1, 2] }
  });

  test('/ops refuses the same key with the same suggestion, so the doors agree', function () {
    assert.strictEqual(ops.status, 400, 'expected a 400, got ' + ops.status + ': ' + ops.text.slice(0, 220));
    assert.ok(String(ops.body && ops.body.error).indexOf('did you mean "strands"?') !== -1,
      'the suggestion is in the refusal: ' + ops.text.slice(0, 300));
  });

  const notesProject = await request('POST', '/api/projects', { name: 'notes door' });
  const notes = await request('PUT', '/api/projects/' + notesProject.body.id, plantWithSpan({ notes: 'B7' }));

  test('PUT still stores a caller\'s own key, which is the rule the guard runs under', function () {
    assert.strictEqual(notes.status, 200, 'a span note is not a defect: ' + notes.text.slice(0, 220));
    assert.strictEqual(notes.body.spans[0].notes, 'B7', 'the key is kept as sent');
    assert.strictEqual(notes.body.spans[0].strands, undefined, 'and no strand list was invented');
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
