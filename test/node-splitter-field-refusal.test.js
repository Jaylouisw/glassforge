// A `splitter` key on a node is not a splitter.
//
// A splitter is its own node type in this model (SPEC section 1: `{ type: 'splitter', model }` on
// the path), and the budget charges a splitter's insertion loss by walking those nodes. A closure -
// the box a splitter cassette actually sits in on site - carrying `splitter: 'plc-1x8-sca'` was
// therefore stored, validated clean and drawn, while `designForOnt` walked straight past it.
//
// Measured on main at 1a88fa9 over the real API: a plant of OLT - 100 m - closure(nap-8,
// `splitter: "plc-1x8-sca-conn"`) - 30 m - ONT answered `PUT 200`, no warning, and `/budget`
// charged 0.729 dB of ODN - no splitter loss at all - where the same plant with `type: "splitter"`
// charges 11.729 dB. The difference is not a rounding: 10.5 dB is the 1:8 cassette's insertion
// loss, the whole difference between a link that lights and one that does not. The verdict that
// came back was `fail`, for the opposite reason (the ONT was over its overload point, because
// nothing was in the way), so a planner reading it would fit a pad rather than a splitter.
//
// The engine refuses the key rather than honouring it: a closure holding a splitter is a second
// plant model, and inventing one here would make the canvas and the auto-design (which emit
// closure + splitter as two nodes) describe the same site two ways. `null` is the absent spelling
// this model uses everywhere (`lat`/`lon`), so a template that always emits the key with no value
// is still accepted.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();

function plant() {
  return {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-16', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'closure', model: 'nap-8', lat: 51.501, lon: -0.1 },
      { id: 'n3', type: 'ont', model: 'gpon-ont-1ge', lat: 51.502, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 },
      { id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 30 }
    ]
  };
}

test('a closure carrying a splitter key is refused, naming the node and the shape that works', function () {
  const p = plant();
  // The box a cassette is screwed into is a closure; the cassette is a node of its own.
  p.nodes[1].splitter = 'plc-1x8-sca';
  const result = engine.network.validate(p, registry);
  assert.strictEqual(result.errors.length, 1, JSON.stringify(result.errors));
  const message = result.errors[0];
  assert.ok(message.indexOf('"n2"') !== -1, 'the node is named: ' + message);
  assert.ok(message.indexOf('"splitter"') !== -1, 'the field is named: ' + message);
  assert.ok(message.indexOf('"type": "splitter"') !== -1,
    'the shape that works is named, not just the one that does not: ' + message);
  assert.ok(message.indexOf('plc-1x8-sca') !== -1,
    'the model the caller sent is quoted back, as every other refusal here does: ' + message);
});

test('the key is refused on any node, not only a closure', function () {
  // The loss is the same wherever it is dropped: an OLT or an ONT with a splitter key budgets a
  // plant the caller did not draw.
  const p = plant();
  p.nodes[0].splitter = 'plc-1x8-sca';
  const result = engine.network.validate(p, registry);
  assert.strictEqual(result.errors.length, 1, JSON.stringify(result.errors));
  assert.ok(result.errors[0].indexOf('"n1"') !== -1, result.errors[0]);
});

test('a splitter null claims nothing and is still accepted', function () {
  // `null` is this model's spelling of "not set" (`lat`/`lon` are the other two), so a template
  // that always emits the key must not be refused for it.
  const p = plant();
  p.nodes[1].splitter = null;
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, []);
  delete p.nodes[1].splitter;
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, []);
});

test('a real splitter node still validates, so the refusal is not a false positive', function () {
  const p = plant();
  p.nodes.splice(2, 0, { id: 'n2s', type: 'splitter', model: 'plc-1x8-sca', lat: 51.5012, lon: -0.1 });
  p.spans = [
    { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 },
    { id: 's2', from: 'n2', to: 'n2s', cable: 'g652d-loose-12', lengthM: 1 },
    { id: 's3', from: 'n2s', to: 'n3', cable: 'g657a2-drop-1', lengthM: 30 }
  ];
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, []);
});

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-splitter-field-'));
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
  const created = await request('POST', '/api/projects', { name: 'splitter key' });
  const bad = plant();
  bad.name = 'splitter key';
  bad.nodes[1].splitter = 'plc-1x8-sca';
  const put = await request('PUT', '/api/projects/' + created.body.id, bad);
  test('PUT /api/projects/:id refuses the key with the sentence that says how to draw it', function () {
    assert.strictEqual(created.status, 201, created.text);
    assert.strictEqual(put.status, 400, 'a plant that budgets no splitter loss was saved: ' + put.text);
    assert.ok(put.body.errors.join(' ').indexOf('"type": "splitter"') !== -1,
      'the 400 carries the sentence that says how to draw it: ' + put.text);
  });

  // The same plant with the splitter as its own node is accepted and charges the cassette.
  const good = plant();
  good.name = 'splitter node';
  good.nodes.splice(2, 0, { id: 'n2s', type: 'splitter', model: 'plc-1x8-sca', lat: 51.5012, lon: -0.1 });
  good.spans = [
    { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 },
    { id: 's2', from: 'n2', to: 'n2s', cable: 'g652d-loose-12', lengthM: 1 },
    { id: 's3', from: 'n2s', to: 'n3', cable: 'g657a2-drop-1', lengthM: 30 }
  ];
  const putGood = await request('PUT', '/api/projects/' + created.body.id, good);
  const budget = await request('POST', '/api/projects/' + created.body.id + '/budget', {});
  test('the splitter as its own node is accepted and its loss reaches the ODN', function () {
    assert.strictEqual(putGood.status, 200, putGood.text);
    assert.strictEqual(budget.status, 200, budget.text);
    const row = budget.body.budgets[0];
    // The cassette's insertion loss is in the ODN: 10.5 dB for a 1:8 plc plus the fibre, the
    // splice and the connectors (11.729 dB measured on main at 1a88fa9).
    assert.ok(row.result && row.result.odnLossDb > 11, JSON.stringify(row));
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
