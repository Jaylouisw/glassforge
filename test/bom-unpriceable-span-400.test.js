'use strict';
// `/bom` is the endpoint somebody spends money against, so its answer to a plant it cannot price is a
// sentence, not a 500. It already answers 400 for the span faults its own scan models (an unknown
// cable, a missing length, a bad bundles/splices/closures count). The scan did not model two refusals
// `length.billOfMaterials` raises itself - a span whose route rounds to 0.00 m (gh#164) and a design
// length that overflows to Infinity - so a project the API had just saved answered `/bom` with a 500
// carrying the BOM's own sentence, which reads as the server breaking. This suite is those two spans.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');
const length = require('../engine/length');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-bom-span-'));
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
        try { json = JSON.parse(text); } catch (err) { /* a plan page is HTML */ }
        resolve({ status: res.statusCode, body: json, text: text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function plantWith(span) {
  return {
    name: 'bom span',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 1, lon: 1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa', lat: 1.001, lon: 1 }
    ],
    spans: [Object.assign({ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 }, span)]
  };
}

async function savedProject(span) {
  const created = await request('POST', '/api/projects', { name: 'bom span', olt: 'gpon-c-plus-8' });
  assert.strictEqual(created.status, 201, JSON.stringify(created.body));
  const id = created.body.id;
  const put = await request('PUT', '/api/projects/' + id, plantWith(span));
  // The write gate accepts the span (a positive length; a whole count), which is why the project is
  // on disk at all - the disagreement is `/bom`'s answer to a saved file, not a bypassed PUT.
  assert.strictEqual(put.status, 200, JSON.stringify(put.body));
  return id;
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const tinyId = await savedProject({ lengthM: 0.004 });
  const tiny = await request('GET', '/api/projects/' + tinyId + '/bom');
  test('a span that rounds to 0.00 m makes /bom a 400 naming the span, not a 500', function () {
    assert.strictEqual(tiny.status, 400, JSON.stringify(tiny.body));
    assert.ok(tiny.body && typeof tiny.body.error === 'string', 'the refusal is a sentence');
    // The BOM's own gh#164 sentence: 0.004 m measures 0.004, and the purchase rounds it away.
    assert.ok(/rounds to 0\.00 m/.test(tiny.body.error), tiny.body.error);
    assert.ok(tiny.body.error.indexOf('s1') !== -1, 'the refusal names the span: ' + tiny.body.error);
  });

  const overflowId = await savedProject({ lengthM: 100, splices: 1e308 });
  const overflow = await request('GET', '/api/projects/' + overflowId + '/bom');
  test('a design length that overflows to Infinity makes /bom a 400 naming the span', function () {
    assert.strictEqual(overflow.status, 400, JSON.stringify(overflow.body));
    assert.ok(overflow.body && typeof overflow.body.error === 'string', 'the refusal is a sentence');
    assert.ok(/overflows to Infinity/.test(overflow.body.error), overflow.body.error);
    // `cableToBuy` prices a route and cannot name the span it came from; the BOM adds it.
    assert.ok(overflow.body.error.indexOf('s1') !== -1, 'the refusal names the span: ' + overflow.body.error);
  });

  const goodId = await savedProject({});
  const good = await request('GET', '/api/projects/' + goodId + '/bom');
  test('a healthy span still prices: 100 m + 3% = 103 m, one 2000 m drum', function () {
    assert.strictEqual(good.status, 200, JSON.stringify(good.body));
    // 100 m x 1.03 = 103.0 m of design length; the drum is the cable's own 2000 m.
    assert.strictEqual(good.body.byCable[0].designM, 103);
    assert.strictEqual(good.body.byCable[0].drumM, 2000);
    assert.strictEqual(good.body.byCable[0].drums, 1);
    assert.strictEqual(good.body.byCable[0].purchaseM, 2000);
  });

  // The engine marks the refusal with the span it priced; that marker is what the endpoint reads.
  test('billOfMaterials marks a per-span refusal with the span it priced', function () {
    const plant = { root: 'n1', nodes: [], spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 0.004 }
    ] };
    let tinyErr = null;
    try { length.billOfMaterials(plant, registry, {}); } catch (err) { tinyErr = err; }
    assert.ok(tinyErr, 'a four-millimetre span is refused');
    assert.strictEqual(tinyErr.spanId, 's1');

    const over = { root: 'n1', nodes: [], spans: [
      { id: 's7', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, splices: 1e308 }
    ] };
    let overErr = null;
    try { length.billOfMaterials(over, registry, {}); } catch (err) { overErr = err; }
    assert.ok(overErr, 'an overflowing design length is refused');
    assert.strictEqual(overErr.spanId, 's7');
    assert.ok(overErr.message.indexOf('s7') !== -1, 'the overflow sentence names the span: ' + overErr.message);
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
