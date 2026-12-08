'use strict';
// A whole plant sent under `plant` is refused, not stored.
//
// `PUT /api/projects/:id` merges the body into the saved project, so a key the write does not read
// is not ignored - it is *written*. `plant` is the word this API uses for a plant (`POST
// /api/design/synthesise` answers `plant`; `POST /api/projects` refuses an unstored `plant` by name
// and points the caller at PUT "to send the plant"), so it is the key a client reaches for first.
// Measured on main at 057a1fb, before this guard: `PUT {"plant": {"nodes":[<one OLT>],"spans":[]}}`
// answered `200`, the saved plant stayed the two nodes it already had, and the sent plant was
// written into the project file as a field nothing reads - every later GET, /bom, /budget and
// /print then describing the old plant. A 200 for a plant that was not saved is the one answer a
// write gate may not give.
//
// The requests are awaited in `main` and the cases below are synchronous, because the harness runs
// a `test` body synchronously: an async body would be scored a pass the moment it returned a
// pending promise, whatever it asserted later.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');

const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-plant-key-'));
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

const SENT_PLANT = {
  nodes: [{ id: 'olt-sent', type: 'olt', model: 'gpon-c-plus-8', name: 'Sent OLT', lat: 51.5, lon: -0.1 }],
  spans: []
};

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const created = await request('POST', '/api/projects', { name: 'plant-key', olt: 'gpon-c-plus-8' });
  const id = created.body && created.body.id;
  const filePath = path.join(dataRoot, 'projects', id + '.json');

  const withPlant = await request('PUT', '/api/projects/' + id, { plant: SENT_PLANT });
  const storedAfterPlant = JSON.parse(fs.readFileSync(filePath, 'utf8'));

  const nullPlant = await request('PUT', '/api/projects/' + id, { plant: null });
  const pluralPlant = await request('PUT', '/api/projects/' + id, { plants: SENT_PLANT });

  const renamed = await request('PUT', '/api/projects/' + id, { name: 'renamed' });
  const replaced = await request('PUT', '/api/projects/' + id, { nodes: SENT_PLANT.nodes, spans: SENT_PLANT.spans });
  const storedAfterReplace = JSON.parse(fs.readFileSync(filePath, 'utf8'));

  test('the project is created and its root is the OLT that was planted', function () {
    assert.strictEqual(created.status, 201, JSON.stringify(created.body));
    assert.strictEqual(created.body.nodes.length, 1);
    assert.strictEqual(created.body.nodes[0].type, 'olt');
  });

  test('a PUT body carrying a whole plant under "plant" is a 400 naming nodes and spans', function () {
    assert.strictEqual(withPlant.status, 400,
      'a plant that would not be applied may not answer 200: ' + JSON.stringify(withPlant.body));
    const error = withPlant.body && withPlant.body.error ? withPlant.body.error : '';
    assert.ok(/"plant"/.test(error), 'the refusal names the key that arrived: ' + error);
    assert.ok(/"nodes"/.test(error) && /"spans"/.test(error),
      'the refusal names the fields the write reads: ' + error);
  });

  test('the refused write leaves the file alone - no inert plant key, plant unchanged', function () {
    assert.strictEqual(Object.prototype.hasOwnProperty.call(storedAfterPlant, 'plant'), false,
      'the sent plant was written as a field nothing reads: ' + JSON.stringify(Object.keys(storedAfterPlant)));
    assert.strictEqual(storedAfterPlant.nodes.length, 1, 'the plant on the project is the one that was created');
    assert.strictEqual(storedAfterPlant.nodes[0].type, 'olt', 'the created OLT is still the root');
  });

  test('an explicit null plant and the plural slip are refused by the same sentence', function () {
    assert.strictEqual(nullPlant.status, 400, JSON.stringify(nullPlant.body));
    assert.ok(/"plant"/.test(nullPlant.body.error), nullPlant.body.error);
    assert.strictEqual(pluralPlant.status, 400, JSON.stringify(pluralPlant.body));
    assert.ok(/"plants"/.test(pluralPlant.body.error), pluralPlant.body.error);
  });

  test('a rename is still a write, and a nodes/spans body still replaces the plant', function () {
    assert.strictEqual(renamed.status, 200, JSON.stringify(renamed.body));
    assert.strictEqual(renamed.body.name, 'renamed');
    assert.strictEqual(replaced.status, 200, JSON.stringify(replaced.body));
    assert.strictEqual(storedAfterReplace.nodes.length, 1);
    assert.strictEqual(storedAfterReplace.nodes[0].id, 'olt-sent');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(storedAfterReplace, 'plant'), false);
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
