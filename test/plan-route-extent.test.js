'use strict';
// The drawing must fit the route, not only the nodes.
//
// A routed span is drawn along its street geometry, but the projection was fitted to the nodes
// alone. Two properties on one east-west line leave the vertical extent at 0 m, so the fit takes
// its scale from the width only; a street that bends 334 m north is then drawn at y = -367.9 on a
// 560 px page - outside the viewBox, clipped, and the plan a crew measures along loses the part of
// the route that leaves the page. Measured on `main` at 1b35c11, two nodes 415.3 m apart with a
// 642 m three-point route between them:
//
//   scale text   1 px = 0.5 m      (scale bar 50 m, drawn 97.2 px = 49.96 m, so the bar was right)
//   polyline     points="46,280 450,-367.9 854,280"   - the bend 651 px above the canvas centre
//
// The same transform drives the browser canvas (web/app.js), so one fix serves both drawings.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, close, done } = require('./harness');
const scene = require('../web/scene');
const { createServer } = require('../server/index');

const WIDTH = 900, HEIGHT = 560, PAD = 46;

// Two properties on one latitude, 415.3 m apart (0.006 deg of longitude at 51.5), and a street
// that goes 334 m north and back: the bend is the geometry the old fit never saw.
const nodes = [
  { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
  { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.5, lon: -0.094 }
];
const route = [{ lat: 51.5, lon: -0.1 }, { lat: 51.503, lon: -0.097 }, { lat: 51.5, lon: -0.094 }];

function inside(x, y) {
  return x >= PAD - 0.5 && x <= WIDTH - PAD + 0.5 && y >= PAD - 0.5 && y <= HEIGHT - PAD + 0.5;
}

test('the projection widens to a routed span the nodes do not span vertically', function () {
  const projected = scene.project(nodes, { width: WIDTH, height: HEIGHT, pad: PAD, include: route });
  const drawn = scene.projectPoints(route, {
    width: WIDTH, height: HEIGHT, scale: projected.scale, centre: projected.centre
  });
  for (const point of drawn) {
    assert.ok(inside(point.x, point.y), 'a route point is drawn outside the box: ' + point.x + ',' + point.y);
  }
  // The nodes stay inside, and the scale is still the same on both axes (an unstretched drawing).
  const byId = new Map(projected.nodes.map(function (n) { return [n.id, n]; }));
  assert.ok(inside(byId.get('n1').x, byId.get('n1').y), 'n1 moved outside the box');
  assert.ok(inside(byId.get('n2').x, byId.get('n2').y), 'n2 moved outside the box');
  close(projected.metresPerPixel, 1 / projected.scale, 1e-9, 'metres per pixel');
});

test('a route the plan does not draw as a polyline does not move the drawing', function () {
  // Three entries, one unreadable: the printed plan filters them to two and draws node-to-node, so
  // the stray bend must not shrink the drawing to fit a line that is not on the page.
  const readable = scene.drawnRoutePoints(nodes, [{ from: 'n1', to: 'n2', route: [route[0], null, route[2]] }]);
  assert.deepStrictEqual(readable, []);
  const drawn = scene.drawnRoutePoints(nodes, [{ from: 'n1', to: 'n2', route: route }]);
  assert.strictEqual(drawn.length, 3, 'a readable route is the geometry to fit');
});

test('a route whose span has an unplaced end is not geometry the page draws', function () {
  const unplaced = [nodes[0], { id: 'n2', type: 'ont', model: 'gpon-ont-4ge' }];
  assert.deepStrictEqual(scene.drawnRoutePoints(unplaced, [{ from: 'n1', to: 'n2', route: route }]), []);
});

test('a route that adds nothing to the extent leaves the drawing where it was', function () {
  const plain = scene.project(nodes, { width: WIDTH, height: HEIGHT, pad: PAD });
  const straight = scene.project(nodes, { width: WIDTH, height: HEIGHT, pad: PAD, include: [route[0], route[2]] });
  close(straight.scale, plain.scale, 1e-12, 'scale with an inline route');
  close(straight.centre.lat, plain.centre.lat, 1e-12, 'centre latitude');
});

// ---------------------------------------------------------------- the printed page

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-route-extent-'));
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

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const created = await request('POST', '/api/projects', { name: 'Route extent' });
  const id = created.body.id;
  const saved = await request('PUT', '/api/projects/' + id, {
    nodes: nodes,
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 642, route: route }]
  });
  const page = await request('GET', '/print/project/' + id);

  test('the printed plan draws every route vertex inside its own viewBox', function () {
    assert.strictEqual(saved.status, 200, JSON.stringify(saved.body));
    assert.strictEqual(page.status, 200);
    const polyline = /<polyline points="([^"]+)"/.exec(page.text);
    assert.ok(polyline, 'the routed span was not drawn as a polyline: ' + page.text.slice(0, 700));
    const drawn = polyline[1].split(' ').map(function (pair) {
      const parts = pair.split(',');
      return { x: Number(parts[0]), y: Number(parts[1]) };
    });
    assert.strictEqual(drawn.length, 3, 'one vertex per route point');
    for (const point of drawn) {
      assert.ok(point.x >= 0 && point.x <= WIDTH && point.y >= 0 && point.y <= HEIGHT,
        'a route vertex is drawn outside the 900 x 560 plan: ' + point.x + ',' + point.y);
    }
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
