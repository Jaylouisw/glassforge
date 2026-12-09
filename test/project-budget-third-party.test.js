'use strict';
// A leased segment on a project budget body is refused, not answered as a plant without one.
//
// /api/projects/:id/budget refuses splices, connectors and splitters on its body by name (gh#858)
// because the plant supplies those counts. `thirdParty` was the same dropped loss with a longer tail
// and no refusal: a project's plant has no node or span that carries a provider, a stated length or a
// stated loss, so a lease on the body is read by nothing and priced by nothing (gh#963).
//
// Measured on this engine, `gpon-b-plus-8` to `gpon-ont-4ge`, 45 km of g652d-loose-12, two
// connectors - ODN 10.50 dB, class headroom 17.50 dB, `ok`:
//
//   {}                                         200  ODN 10.50  leased 0     ok
//   {"thirdParty":[{... lengthM 1000, lossDb 20}]}
//                                              200  ODN 10.50  leased 0     ok
//
// The same list where the engine does read it (/api/design/budget, inside `design`) answers ODN
// 30.50 dB - 10.50 + 20, the leased loss - `leasedLengthM` 1000 and `fail` (1 dB of headroom against
// the 3 dB margin, 2.5 dB past the B+ class). So the figure exists and the endpoint that prices it
// exists; the project door dropped it in silence.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, done } = require('./harness');

const { createServer } = require('../server/index');
const engine = require('../engine');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-lease-'));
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

const LEASE = { provider: 'CityFibre', lengthM: 1000, lossDb: 20 };

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  // The engine guard, before any socket: the field is named, and the sentence says where a lease is
  // priced, because a caller who wrote one has a budget design or a link to send it to.
  test('the project budget refuses a leased segment on its body, by name', function () {
    const refused = throws(function () {
      engine.budget.assertProjectBudgetFields({ thirdParty: [LEASE] });
    }, '"thirdParty"', 'the leased segment list');
    assert.ok(refused.message.indexOf('/api/design/budget') !== -1,
      'the refusal names the endpoint that takes a lease: ' + refused.message);
    assert.ok(refused.message.indexOf('/api/design/link') !== -1,
      'and the one that prices it per leg: ' + refused.message);
    // The three plant counts keep their own refusal, one wording: where the plant charges each.
    for (const field of ['splices', 'connectors', 'splitters']) {
      const err = throws(function () {
        const body = {};
        body[field] = field === 'splitters' ? [{ model: 'plc-1x8-sca' }] : 1;
        engine.budget.assertProjectBudgetFields(body);
      }, '"' + field + '"', field + ' is still refused');
      assert.ok(err.message.indexOf('/api/design/budget') !== -1, err.message);
    }
  });

  test('the empty state and a caller metadata key still pass', function () {
    let error = null;
    try {
      // A form that always sends the key in its empty state is not wrong (the active budget allows
      // splitters: []), and a caller's own bookkeeping was never refused.
      engine.budget.assertProjectBudgetFields({ thirdParty: [] });
      engine.budget.assertProjectBudgetFields({ thirdParty: null });
      engine.budget.assertProjectBudgetFields({ marginDb: 4, ontId: 't1', note: 'leased at the B-end' });
    } catch (err) { error = err; }
    assert.strictEqual(error, null, error ? error.message : 'an allowed body was refused');
  });


  // Over the real socket, on a plant whose path is 45 km of G.652.D: 45 x 0.22 = 9.90 dB of fibre
  // plus 2 x 0.30 dB of SC/APC at the ONT = ODN 10.50 dB. At the +1.50 dBm launch that is -9.00 dBm
  // at the ONT's -30.00 dBm receiver: headroom 21.00 dB, class headroom 28 - 10.50 = 17.50 dB.
  const created = await request('POST', '/api/projects', { name: 'lease', olt: 'gpon-b-plus-8' });
  const id = created.body.id;
  const plant = {
    name: 'lease',
    nodes: [
      { id: 'o1', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 },
      { id: 't1', type: 'ont', model: 'gpon-ont-4ge', lat: 51.9, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'o1', to: 't1', cable: 'g652d-loose-12', lengthM: 45000 }
    ]
  };
  const saved = await request('PUT', '/api/projects/' + id, plant);
  test('the 45 km plant saves', function () {
    assert.strictEqual(saved.status, 200, 'status ' + saved.status + ': ' + JSON.stringify(saved.body));
  });

  const honest = await request('POST', '/api/projects/' + id + '/budget', {});
  const leased = await request('POST', '/api/projects/' + id + '/budget', { thirdParty: [LEASE] });

  test('the honest project budget is ODN 10.50 dB and ok', function () {
    assert.strictEqual(honest.status, 200, JSON.stringify(honest.body));
    const result = honest.body.budgets[0].result;
    assert.strictEqual(result.odnLossDb, 10.5, '9.90 dB of fibre + 0.60 dB of connectors');
    assert.strictEqual(result.leasedLengthM, 0, 'the plant carries no lease');
    assert.strictEqual(result.verdict, 'ok', 'headroom 21.00 dB, class headroom 17.50 dB');
  });

  test('a leased segment on the body is a 400 naming the field, not a plant without it', function () {
    assert.strictEqual(leased.status, 400,
      'status ' + leased.status + ': ' + JSON.stringify(leased.body));
    assert.ok(leased.body.error.indexOf('"thirdParty"') !== -1, leased.body.error);
    assert.ok(leased.body.error.indexOf('score') === -1, 'no stray field name: ' + leased.body.error);
  });

  // Where the engine does read the list: ODN 10.50 + 20 = 30.50 dB, 1000 m of leased length, and the
  // verdict moves - 1 dB of headroom against the 3 dB margin, 2.50 dB past the 28 dB B+ class. That is
  // the figure the project door dropped; the 20 dB between the two answers is the leased loss.
  const priced = await request('POST', '/api/design/budget', {
    design: {
      olt: { model: 'gpon-b-plus-8' },
      ont: { model: 'gpon-ont-4ge' },
      spans: [{ cable: 'g652d-loose-12', lengthM: 45000 }],
      connectors: 2,
      thirdParty: [LEASE]
    }
  });

  test('the same lease on a budget design is charged, and moves the verdict', function () {
    assert.strictEqual(priced.status, 200, JSON.stringify(priced.body));
    const result = priced.body;
    assert.strictEqual(result.odnLossDb, 30.5, '10.50 dB of plant + 20 dB of leased fibre');
    assert.strictEqual(result.leasedLengthM, 1000, 'the stated lease length');
    assert.strictEqual(result.verdict, 'fail', 'class headroom 28 - 30.50 = -2.50 dB');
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
