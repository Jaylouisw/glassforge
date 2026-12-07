'use strict';
// A span with no cable model is a file fault, and the bill of materials says which field is missing.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const length = require('../engine/length');
const parts = require('../engine/parts');
const { createServer } = require('../server/index');

const registry = parts.createRegistry();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-bom-cable-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-07T00:00:00.000Z';
function plant(id, cable) {
  return {
    id: id,
    name: 'Cable fault',
    createdAt: CREATED,
    updatedAt: CREATED,
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: cable, lengthM: 300 }],
    history: [],
    version: 1
  };
}
fs.writeFileSync(path.join(projectsDir, 'missingcable.json'), JSON.stringify(plant('missingcable', null)));
fs.writeFileSync(path.join(projectsDir, 'emptycable.json'), JSON.stringify(plant('emptycable', '')));
fs.writeFileSync(path.join(projectsDir, 'unknowncable.json'), JSON.stringify(plant('unknowncable', 'no-such-cable')));

const server = createServer({ dataRoot: dataRoot });
let base = null;

function request(method, pathname) {
  return new Promise(function (resolve, reject) {
    const req = http.request(base + pathname, { method: method }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (err) { /* the printed plan is HTML */ }
        resolve({ status: res.statusCode, body: json, text: raw });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  for (const id of ['missingcable', 'emptycable']) {
    const bom = await request('GET', '/api/projects/' + id + '/bom');
    test(id + ': /bom names the missing cable model, as a 400', function () {
      assert.strictEqual(bom.status, 400, id + ': /bom answered ' + bom.status + ' ' + bom.text.slice(0, 160));
      assert.ok(bom.body && bom.body.error, id + ': no error sentence');
      assert.ok(bom.body.error.indexOf('span "s1" has no cable model') !== -1,
        id + ': ' + bom.body.error);
      assert.ok(bom.body.error.indexOf('unknown cable model "null"') === -1,
        id + ': the sentence still names a model called null: ' + bom.body.error);
    });

    const detail = await request('GET', '/api/projects/' + id);
    test(id + ': GET /api/projects/:id reports the same sentence', function () {
      assert.strictEqual(detail.status, 200);
      const errors = (detail.body.derived && detail.body.derived.errors) || [];
      assert.ok(errors.indexOf('span "s1" has no cable model') !== -1,
        id + ': ' + JSON.stringify(errors));
    });

    const page = await request('GET', '/print/project/' + id);
    test(id + ': the printed plan carries the sentence, not a model named null', function () {
      assert.strictEqual(page.status, 200);
      // The plan escapes its HTML, so the quotes arrive as `&quot;`; the claim is the sentence's
      // words, not its rendering.
      assert.ok(page.text.indexOf('has no cable model') !== -1,
        id + ': the plan does not name the missing field');
      assert.ok(page.text.indexOf('unknown cable model') === -1,
        id + ': the plan still blames a model called null');
    });
  }

  test('billOfMaterials refuses a span with no cable model by field', function () {
    let threw = null;
    try { length.billOfMaterials(plant('missingcable', null), registry, {}); } catch (err) { threw = err; }
    assert.ok(threw, 'the BOM priced a span with no cable');
    assert.strictEqual(threw.message, 'span "s1" has no cable model');
  });

  const unknown = await request('GET', '/api/projects/unknowncable/bom');
  test('an unknown cable model still names the models that exist', function () {
    assert.strictEqual(unknown.status, 400);
    assert.ok(unknown.body.error.indexOf('span "s1" uses unknown cable model "no-such-cable"') !== -1,
      unknown.body.error);
    assert.ok(unknown.body.error.indexOf('known models:') !== -1, unknown.body.error);
  });

  server.close(function () { done(); });
}

main();
