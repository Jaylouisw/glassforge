// A splitter publishes its ratio; a node names the part - and a `ratio` echoed on the node used to be
// dropped in silence.
//
// `engine/budget.js` refuses a disagreeing ratio on a design entry, because the part's figure is what
// the budget cascades and the splice sheet numbers: `design.splitters[0] carries "ratio" 16, but
// plc-1x8-sca is 1:8 ... a splitter with a different ratio is a different model`. The saved plant is
// the same figure one surface over, and no reader looked at it. Measured on main at 70648f2, a plant of
// OLT - 100 m - `{ type: 'splitter', model: 'plc-1x8-sca', ratio: 16 }` - 30 m - ONT:
//
//   validate ok true   errors []                 # PUT answers 200 and stores it
//   capacity().splitterPorts[0].ratio 8          # the part's, not the file's
//   /budget odnLossDb 11.319, verdict ok         # the 1:8 split loss for a file that claims 1:16
//
// A 1:16 cassette is 3 dB more split loss than a 1:8 and half the ports per site, so a plant that says
// 1:16 and is designed, ranked and bought as 1:8 is the "two implementations of one figure" failure
// the budget's own sentence exists to prevent - one surface refuses it, the other stores it.
//
// Refused rather than honoured: the part is the model (SPEC section 1 - a node names its part, and the
// ratio is the published figure), so a disagreeing echo is a different part. An agreeing figure is
// accepted, exactly as the budget entry accepts a re-sent answer, so a caller who lifts a site out of a
// capacity() row and writes it back is not refused. `null` is this model's spelling of "not set".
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
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'splitter', model: 'plc-1x8-sca', lat: 51.5005, lon: -0.1 },
      { id: 'n3', type: 'ont', model: 'gpon-ont-1ge', lat: 51.501, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 },
      { id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 30 }
    ]
  };
}

function odnOf(p) {
  const rows = engine.network.allOntBudgets(p, registry, {});
  return rows[0].result.odnLossDb;
}

test('a splitter node echoing another ratio is refused, naming the node and both figures', function () {
  const p = plant();
  // The plant says 1:16; its part is a 1:8 cassette.
  p.nodes[1].ratio = 16;
  const result = engine.network.validate(p, registry);
  assert.strictEqual(result.errors.length, 1, JSON.stringify(result.errors));
  const message = result.errors[0];
  assert.ok(message.indexOf('"n2"') !== -1, 'the node is named: ' + message);
  assert.ok(message.indexOf('16') !== -1, 'the figure the file wrote is quoted back: ' + message);
  assert.ok(message.indexOf('1:8') !== -1, 'the ratio the part publishes is named: ' + message);
  assert.ok(message.indexOf('plc-1x8-sca') !== -1, 'the part is named: ' + message);
  assert.ok(message.indexOf('different model') !== -1,
    'the refusal says what a disagreeing ratio is, not just that it is wrong: ' + message);
});

test('the ratio the part publishes is accepted and changes nothing', function () {
  const written = plant();
  written.nodes[1].ratio = 8;
  const plain = plant();
  assert.deepStrictEqual(engine.network.validate(written, registry).errors, []);
  // The part's figure is what is budgeted either way: the echo is a re-sent answer, not a setting.
  assert.strictEqual(engine.network.capacity(written, registry).splitterPorts[0].ratio, 8);
  assert.strictEqual(odnOf(written), odnOf(plain), 'the echo moved the ODN');
});

test('a null ratio claims nothing, and a plant with no echo is untouched', function () {
  const p = plant();
  p.nodes[1].ratio = null;
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, []);
  delete p.nodes[1].ratio;
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, []);
  // The 1:8 cassette's 10.5 dB split loss plus 130 m of fibre, two connectors and one splice is an ODN
  // over 11 dB (11.319 dB measured on the plant this suite was written against).
  assert.ok(odnOf(p) > 11, 'the cassette is not in the ODN: ' + odnOf(p));
});

test('an unknown splitter model is refused as an unknown model, not as a ratio for a part that is not there', function () {
  const p = plant();
  p.nodes[1].model = 'plc-1x64-nope';
  p.nodes[1].ratio = 64;
  const result = engine.network.validate(p, registry);
  assert.strictEqual(result.errors.length, 1, JSON.stringify(result.errors));
  assert.ok(result.errors[0].indexOf('unknown splitter model') !== -1, result.errors[0]);
});

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-splitter-ratio-'));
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
  const created = await request('POST', '/api/projects', { name: 'splitter ratio' });

  const wrong = plant();
  wrong.name = 'splitter ratio';
  wrong.nodes[1].ratio = 16;
  const putWrong = await request('PUT', '/api/projects/' + created.body.id, wrong);
  test('PUT refuses a splitter node that claims a ratio its part does not publish', function () {
    assert.strictEqual(created.status, 201, created.text);
    assert.strictEqual(putWrong.status, 400, 'a plant that says 1:16 was saved as 1:8: ' + putWrong.text);
    assert.ok(putWrong.body.errors.join(' ').indexOf('1:8') !== -1,
      'the 400 names the ratio the part publishes: ' + putWrong.text);
  });

  const agreeing = plant();
  agreeing.name = 'splitter ratio';
  agreeing.nodes[1].ratio = 8;
  const putAgreeing = await request('PUT', '/api/projects/' + created.body.id, agreeing);
  // `capacity()` is part of the project's derived summary, not an endpoint of its own.
  const capacity = await request('GET', '/api/projects/' + created.body.id);
  test('a plant echoing its own part is saved, and the part is what capacity reports', function () {
    assert.strictEqual(putAgreeing.status, 200, putAgreeing.text);
    assert.strictEqual(capacity.status, 200, capacity.text);
    const row = (((capacity.body || {}).derived || {}).summary || {}).capacity;
    const site = row && (row.splitterPorts || [])[0];
    assert.ok(site, 'no splitter in capacity(): ' + capacity.text);
    assert.strictEqual(site.ratio, 8, JSON.stringify(site));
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
