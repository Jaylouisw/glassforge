'use strict';
// The project budget takes its counts from the plant, so a count on the body is refused by name.
//
// /api/design/budget charges splices, connectors and splitters from the design object, and
// docs/API.md says so. /api/projects/:id/budget is the other door: designForOnt builds those counts
// from the path it traced - one splice at each closure node, one at a fusion splitter, two
// connectors at the ONT, two more at each connectorised splitter - and reads only the knobs in
// PROJECT_BUDGET_FIELDS. A caller who reuses the design shape therefore wrote
// {"splices": 8, "connectors": 2} and got a 200: the near-miss guard does not see an exact name from
// the other endpoint, so the counts were dropped and the verdict came back computed without them.
// That is gh#784's shape one endpoint over - a body that reads complete and a loss that left the
// plan - so each of the three is now a 400 naming the field, where the plant charges it, and the
// endpoint that does take it.
//
// The refusal is narrow: null (or an empty list) is a form's empty state and passes, and so does a
// caller's own metadata, exactly as the near-miss guard allows it.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, done } = require('./harness');

const { createServer } = require('../server/index');
const engine = require('../engine');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-counts-'));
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
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (err) { /* not JSON */ }
        resolve({ status: res.statusCode, body: json });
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

  // The engine guard, before any socket: each name is refused, and the sentence says three things a
  // caller can act on - the field, that the plant supplies it, and the door that takes it.
  test('the project budget refuses a design count on its body, by name', function () {
    const splices = throws(function () { engine.budget.assertProjectBudgetFields({ splices: 8 }); },
      '"splices"', 'the count that arrived');
    assert.ok(splices.message.indexOf('/api/design/budget') !== -1,
      'the refusal names the endpoint that does take a count: ' + splices.message);
    const connectors = throws(function () { engine.budget.assertProjectBudgetFields({ connectors: 2 }); },
      '"connectors"', 'the connector count');
    assert.ok(connectors.message.indexOf('/api/design/budget') !== -1, connectors.message);
    // A splitter list is the third loss a plant supplies: 10.5 dB for a 1:8, dropped in silence.
    const splitters = throws(function () {
      engine.budget.assertProjectBudgetFields({ splitters: [{ model: 'plc-1x8-sca' }] });
    }, '"splitters"', 'the splitter list');
    assert.ok(splitters.message.indexOf('/api/design/budget') !== -1, splitters.message);
  });

  test('the empty state and a caller metadata key still pass', function () {
    // A form that always sends the key in its empty state is not wrong - the active budget allows
    // splitters: [] - and a caller own bookkeeping was never refused.
    let error = null;
    try {
      engine.budget.assertProjectBudgetFields({ splices: null, connectors: null, splitters: [] });
      engine.budget.assertProjectBudgetFields({ marginDb: 4, ontId: 'n2', note: 'surveyed' });
    } catch (err) { error = err; }
    assert.strictEqual(error, null, error ? error.message : 'an allowed body was refused');
  });

  // Over the real socket: a plant whose path crosses one closure charges one splice (0.10 dB at the
  // default fusion model). A body that adds eight is refused rather than answered 0.7 dB short.
  const created = await request('POST', '/api/projects', { name: 'counts', olt: 'gpon-b-plus-8' });
  const id = created.body.id;
  const plant = {
    name: 'counts',
    nodes: [
      { id: 'o1', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'c1', type: 'closure', model: 'nap-8', lat: 51.505, lon: -0.1 },
      { id: 't1', type: 'ont', model: 'gpon-ont-1ge', lat: 51.51, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'o1', to: 'c1', cable: 'g652d-loose-12', lengthM: 600 },
      { id: 's2', from: 'c1', to: 't1', cable: 'g652d-loose-12', lengthM: 600 }
    ]
  };
  const saved = await request('PUT', '/api/projects/' + id, plant);
  test('the two-span plant with one closure saves', function () {
    assert.strictEqual(saved.status, 200, 'status ' + saved.status + ': ' + JSON.stringify(saved.body));
  });

  const honest = await request('POST', '/api/projects/' + id + '/budget', {});
  const askedFor = await request('POST', '/api/projects/' + id + '/budget', { splices: 8 });
  const askedConnectors = await request('POST', '/api/projects/' + id + '/budget', { connectors: 2 });
  const metadata = await request('POST', '/api/projects/' + id + '/budget', { note: 'surveyed' });

  test('the honest budget charges the one splice the plant draws', function () {
    assert.strictEqual(honest.status, 200, JSON.stringify(honest.body));
    // 1.2 km of G.652.D at 1490 nm: 1.2 x 0.22 = 0.264 dB of fibre; 2 x sc-apc = 0.6 dB;
    // one closure on the path = 1 x 0.10 dB -> ODN 0.964 dB.
    assert.strictEqual(honest.body.budgets.length, 1);
    const result = honest.body.budgets[0].result;
    assert.strictEqual(result.odnLossDb, 0.964, 'ODN with one plant splice: ' + result.odnLossDb);
  });

  test('a count on the body is a 400, on both counts, and names the field', function () {
    assert.strictEqual(askedFor.status, 400,
      'status ' + askedFor.status + ': ' + JSON.stringify(askedFor.body));
    assert.ok(askedFor.body.error.indexOf('"splices"') !== -1, askedFor.body.error);
    assert.strictEqual(askedConnectors.status, 400, JSON.stringify(askedConnectors.body));
    assert.ok(askedConnectors.body.error.indexOf('"connectors"') !== -1, askedConnectors.body.error);
  });

  test('a caller own key is still ignored rather than refused', function () {
    assert.strictEqual(metadata.status, 200,
      'status ' + metadata.status + ': ' + JSON.stringify(metadata.body));
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
  done();
}

main().catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
  done();
});
