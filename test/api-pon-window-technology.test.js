'use strict';
// The project budget's 400 names the plant's own windows when the plant is not GPON.
//
// `engine.budget.assertPonWavelength` was called with the request body alone, so the refusal could only
// quote the GPON pair the engine budgets every PON at. An XGS-PON project asking for the window its own
// ONT launches on (1270 nm upstream) was told "upstream is budgeted at 1310 nm, not 1270 nm - a PON
// transmits ... upstream at 1310 nm" - false about the plant in the file. The server now passes the
// root's row, and the sentence names 1577/1270, the standard, and whose limitation is refusing it.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');

const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-pon-window-'));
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

// One OLT, one ONT, one 200 m span: the smallest plant that is a valid PON, so the only thing the
// budget can refuse is the pair the caller asked for.
const XGS_PLANT = {
  nodes: [
    { id: 'n1', type: 'olt', model: 'adtran-sdx-6320-xgs-n2-16', lat: 51.5, lon: -0.1 },
    { id: 'n2', type: 'ont', model: 'adtran-sdx-630', lat: 51.5005, lon: -0.1 }
  ],
  spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-24', lengthM: 200 }]
};

async function makeProject(name, plant) {
  const created = await request('POST', '/api/projects', { name: name });
  const id = created.body.id;
  const put = await request('PUT', '/api/projects/' + id, Object.assign({ name: name }, plant));
  assert.strictEqual(put.status, 200, 'fixture did not save: ' + JSON.stringify(put.body));
  return id;
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const id = await makeProject('XGS plant', XGS_PLANT);
  const refused = await request('POST', '/api/projects/' + id + '/budget', {
    direction: 'up', wavelength: 1270
  });
  const after = await request('GET', '/api/projects/' + id);
  const legal = await request('POST', '/api/projects/' + id + '/budget', {
    direction: 'up', wavelength: 1310
  });
  server.close();

  test('a window the engine cannot price is one 400, worded with the plant windows', function () {
    assert.strictEqual(refused.status, 400, JSON.stringify(refused.body));
    const sentence = refused.body.error;
    assert.ok(sentence.indexOf('upstream is budgeted at 1310 nm, not 1270 nm') !== -1, sentence);
    assert.ok(sentence.indexOf('transmits downstream at 1577 nm and upstream at 1270 nm') !== -1,
      "the plant's own windows, not the GPON pair: " + sentence);
    assert.ok(sentence.indexOf('XGS-PON plant') !== -1, sentence);
    assert.strictEqual(sentence.indexOf('describes a link that does not exist'), -1,
      'a 1270 nm XGS-PON pass is a link that exists: ' + sentence);
  });

  test('the refusal leaves the stored plant alone', function () {
    assert.deepStrictEqual(after.body.spans, XGS_PLANT.spans);
    assert.deepStrictEqual(after.body.nodes, XGS_PLANT.nodes);
  });

  test('the pair the engine does price is still answered', function () {
    assert.strictEqual(legal.status, 200, JSON.stringify(legal.body));
    assert.strictEqual(legal.body.budgets.length, 1);
    assert.strictEqual(legal.body.budgets[0].result.wavelength, '1310');
  });

  done();
}

main().catch(function (err) {
  console.error(err && err.stack || err);
  process.exitCode = 1;
  server.close();
  done();
});
