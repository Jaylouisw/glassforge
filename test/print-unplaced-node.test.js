'use strict';
// A node with no coordinates is not placed yet - the legitimate state `docs/API.md` and
// `test/node-coordinate-pair.test.js` both name - and the printed plan drew it anyway, at the centre
// of the sheet, in a position it does not have.
//
// `web/scene.js` answers `{ x: width / 2, y: height / 2, placed: false }` for such a node (so the
// canvas has something to click and place), and `planSvg` drew every transformed node without reading
// `placed` - while its span loop skipped any span with an unplaced end. Measured on `main` at ed252ee,
// `POST /api/projects { "name": "Fresh", "olt": "gpon-c-plus-8" }` then `GET /print/project/<id>`
// (the project the API itself creates, whose only node has `lat: null, lon: null`):
//
//   <circle cx="450" cy="280" r="14" .../>            the OLT, drawn at the centre of the estate
//   "1 px = 0.107 m on this drawing (scale bar: 10 m)"  a scale from the 25 m "one place" fallback
//
// A crew measures along a printed plan, so a scale and a position the plant does not carry are worse
// than a blank sheet: they look surveyed. The plan must draw the nodes it can place, name the ones it
// cannot, and draw no scale bar when there is no placed node to measure against.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-unplaced-'));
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
        try { json = JSON.parse(text); } catch (err) { /* html */ }
        resolve({ status: res.statusCode, body: json, text: text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

// The drawing: the OLT and the ONT are placed, the closure between them is not - the state a planner
// is in the moment a closure is dragged in from the palette but not yet located.
const placedPlant = {
  nodes: [
    { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
    { id: 'n2', type: 'closure', model: 'mufa-inline-24', name: 'Mufa', lat: null, lon: null },
    { id: 'n3', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa', lat: 51.501, lon: -0.1 }
  ],
  spans: [
    { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 500 },
    { id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 45 }
  ]
};

function circles(svg) {
  const out = [];
  const re = /<circle cx="([^"]+)" cy="([^"]+)" r="([^"]+)"/g;
  let m;
  while ((m = re.exec(svg))) out.push({ x: Number(m[1]), y: Number(m[2]), r: Number(m[3]) });
  return out;
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const created = await request('POST', '/api/projects', { name: 'Unplaced plan' });
  const id = created.body.id;
  const saved = await request('PUT', '/api/projects/' + id, placedPlant);
  const page = await request('GET', '/print/project/' + id);

  test('the printed plan draws the placed nodes and not the one that has no coordinates', function () {
    assert.strictEqual(saved.status, 200, JSON.stringify(saved.body));
    assert.strictEqual(page.status, 200);
    const svg = (/<svg[\s\S]*?<\/svg>/.exec(page.text) || [''])[0];
    assert.ok(svg, 'the plan drawing is missing from the page');
    const dots = circles(svg);
    // OLT (r 14) and ONT (r 8) are drawn; the closure (r 11) is not, because it has no position.
    assert.strictEqual(dots.length, 2, 'expected exactly the two placed nodes, got ' + JSON.stringify(dots));
    assert.ok(dots.some(function (c) { return c.r === 14; }), 'the placed OLT is not drawn');
    assert.ok(dots.some(function (c) { return c.r === 8; }), 'the placed ONT is not drawn');
    assert.ok(!dots.some(function (c) { return c.r === 11; }), 'the unplaced closure was drawn at a position it does not have');
    assert.ok(svg.indexOf('>Mufa<') === -1, 'the unplaced node is labelled on the drawing');
    assert.ok(svg.indexOf('>OLT<') !== -1 && svg.indexOf('>Casa<') !== -1, 'a placed node lost its label');
  });

  test('the page names the node it could not draw, so the sheet is not silently short', function () {
    assert.ok(page.text.indexOf('no coordinates') !== -1,
      'the page does not say a node has no coordinates: ' + page.text.slice(0, 900));
    assert.ok(page.text.indexOf('Mufa (n2)') !== -1, 'the node left off the drawing is not named');
  });

  const fresh = await request('POST', '/api/projects', { name: 'Fresh', olt: 'gpon-c-plus-8' });
  const freshPage = await request('GET', '/print/project/' + fresh.body.id);

  test('a plant with nothing placed draws no node and states no scale', function () {
    assert.strictEqual(freshPage.status, 200);
    const svg = (/<svg[\s\S]*?<\/svg>/.exec(freshPage.text) || [''])[0];
    assert.ok(svg, 'the plan area is not drawn at all');
    // The project the API creates has one OLT with null coordinates: there is nothing to place.
    assert.deepStrictEqual(circles(svg), [], 'a node with no coordinates was drawn on an empty plan');
    assert.ok(freshPage.text.indexOf('scale unavailable') !== -1,
      'an empty plan states a scale it cannot have: ' + freshPage.text.slice(0, 900));
    assert.ok(freshPage.text.indexOf('scale bar:') === -1, 'an empty plan drew a scale bar');
    assert.ok(freshPage.text.indexOf('gpon-c-plus-8') !== -1,
      'the page must still name the plant it could not draw');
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
