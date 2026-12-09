'use strict';
// A real catalogue model named under the wrong kind was reported as a model that does not exist.
//
// `gpon-ont-1ge` is an ONT this engine ships; `sfp-1g-lx-10km` is a transceiver. Asked for as a root,
// or on a span as a cable, they were refused with
//
//   no olt part with model "gpon-ont-1ge" - known: adtran-sdx-6010-cplus-16, ...   (POST /api/projects)
//   span "s1" uses unknown cable model "gpon-ont-1ge" - known models: ...
//
// and the only remedy those sentences offer is the asked kind's own catalogue - sixty OLT names for a
// caller whose part exists one directory across. The spelling is not the fault, so `known models` and
// `no ... part with model` both send the caller to the wrong fix. The engine already refuses a model
// that arrived in the wrong *shape* by naming the shape (`modelShape`); a model in the wrong *kind* is
// the same fact one level out: the part exists, the lookup is what is wrong, and the sentence has to
// say which kind holds it.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const parts = require('../engine/parts');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = parts.createRegistry();

function refusal(fn) {
  try {
    fn();
  } catch (err) {
    return String(err.message);
  }
  return null;
}

test('registry.get names the kind that holds the model, and does not call the model missing', function () {
  const message = refusal(function () { registry.get('olt', 'gpon-ont-1ge'); });
  assert.ok(message, 'an ONT model asked for as an OLT must be refused');
  assert.strictEqual(message.indexOf('unknown olt model "gpon-ont-1ge"'), 0,
    'the sentence still names the kind and the model it was asked for: ' + message);
  assert.ok(message.indexOf('that model is an ont, not an olt') !== -1,
    'the refusal names the kind the catalogue actually holds: ' + message);
  assert.ok(message.indexOf('the kind is what is wrong here, not the model') !== -1,
    'the refusal says the spelling is not the fault: ' + message);
  assert.ok(message.indexOf('known models: ') !== -1,
    'the catalogue of the asked kind is still offered as a remedy: ' + message);
});

test('a model that exists nowhere keeps the old sentence, with no kind clause', function () {
  const message = refusal(function () { registry.get('olt', 'nope-9'); });
  assert.strictEqual(message.slice(0, 'unknown olt model "nope-9" - known models: '.length),
    'unknown olt model "nope-9" - known models: ',
    'an unknown model is still the plain unknown-model refusal: ' + message);
  assert.strictEqual(message.indexOf('that model is'), -1, 'no kind clause for a model no kind holds: ' + message);
});

test('asking for the kind that holds the model is unchanged', function () {
  assert.strictEqual(registry.get('ont', 'gpon-ont-1ge').model, 'gpon-ont-1ge');
  assert.strictEqual(registry.get('olt', 'gpon-b-plus-8').model, 'gpon-b-plus-8');
});

test('kindsOf answers every kind holding the model, in catalogue order', function () {
  assert.deepStrictEqual(registry.kindsOf('gpon-ont-1ge'), ['ont']);
  assert.deepStrictEqual(registry.kindsOf('sfp-1g-lx-10km'), ['transceiver']);
  assert.deepStrictEqual(registry.kindsOf('not-a-model-at-all'), []);
  // A catalogue may hold one id under two kinds, so the sentence lists both rather than picking one.
  const dual = new parts.Registry([
    { kind: 'splice', model: 'dual-model' },
    { kind: 'cable', model: 'dual-model' }
  ]);
  assert.deepStrictEqual(dual.kindsOf('dual-model'), ['cable', 'splice']);
  const message = refusal(function () { dual.get('olt', 'dual-model'); });
  assert.ok(message.indexOf('that model is a cable or a splice, not an olt') !== -1, message);
});

test('the plant validator names the kind a span cable really is', function () {
  const plant = {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8' },
      { id: 'n2', type: 'ont', model: 'gpon-ont-1ge' }
    ],
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'gpon-ont-1ge', lengthM: 10 }]
  };
  const checked = engine.network.validate(plant, registry);
  const message = checked.errors.filter(function (e) { return e.indexOf('span "s1"') === 0; })[0] || '';
  assert.ok(message.indexOf('uses unknown cable model "gpon-ont-1ge"') !== -1, message);
  assert.ok(message.indexOf('that model is an ont, not a cable') !== -1,
    'the validator names the kind that holds the model: ' + message);
});

test('the plant validator names the kind a node model really is', function () {
  const plant = {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-ont-1ge' },
      { id: 'n2', type: 'ont', model: 'gpon-ont-1ge' }
    ],
    spans: []
  };
  const checked = engine.network.validate(plant, registry);
  const message = checked.errors.filter(function (e) { return e.indexOf('node "n1"') === 0; })[0] || '';
  assert.ok(message.indexOf('uses unknown olt model "gpon-ont-1ge"') !== -1, message);
  assert.ok(message.indexOf('that model is an ont') !== -1, 'the validator names the kind: ' + message);
});

async function apiChecks() {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-wrong-kind-'));
  const server = createServer({ dataRoot: dataRoot });
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  const base = 'http://127.0.0.1:' + server.address().port;

  function request(method, pathname, body) {
    return new Promise(function (resolve, reject) {
      const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const req = http.request(base + pathname, {
        method: method,
        agent: false,
        headers: payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}
      }, function (res) {
        const chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (err) { /* not JSON */ }
          resolve({ status: res.statusCode, body: json });
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  const before = await request('GET', '/api/projects');
  const part = await request('GET', '/api/parts/olt/gpon-ont-1ge');
  const created = await request('POST', '/api/projects', { name: 'wrong kind', olt: 'gpon-ont-1ge' });
  const after = await request('GET', '/api/projects');

  test('GET /api/parts names the kind that holds a real model', function () {
    assert.strictEqual(part.status, 404, 'an ONT asked for as an OLT is still a 404');
    assert.ok(part.body.error.indexOf('that model is an ont, not an olt') !== -1, part.body.error);
    assert.ok(part.body.error.indexOf('known models: ') !== -1, 'the OLT catalogue is still offered');
  });

  test('POST /api/projects names the kind instead of listing the wrong catalogue alone', function () {
    assert.strictEqual(created.status, 400, 'an ONT model as the root is a 400');
    assert.ok(created.body.error.indexOf('no olt part with model "gpon-ont-1ge"') === 0, created.body.error);
    assert.ok(created.body.error.indexOf('that model is an ont, not an olt') !== -1,
      'the refusal says the part exists as an ONT: ' + created.body.error);
    assert.strictEqual(after.body.projects.length, before.body.projects.length,
      'a create refused for the wrong kind still writes nothing');
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
}

apiChecks().then(done, function (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
  done();
});
