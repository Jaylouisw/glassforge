'use strict';
// A printed plan states its scale twice: as a figure ("1 px = X m") and as a bar drawn from the
// projection. The bar is drawn from the *unrounded* metres-per-pixel - scaleBar divides the bar's
// metres by it - while the figure was printed at one decimal, so the two disagree on the page itself
// and the figure is the one a crew writes on the job sheet.
//
// Measured on main at 036b858, over /print/project/<id>, with the page's own 900x560 box and 46 px
// padding:
//
//   drawing                            mpp       bar                  figure   reads
//   0.006 deg of lon at 51.5 (415.7 m)  0.5146   50 m over 97.16 px    "0.5"    48.6 m  -2.8%
//   0.1 deg of lat (11.1 km)            23.746   2 km over 84.22 px    "23.7"   1996 m  -0.2%
//   two properties 26 m apart           0.05557  5 m over 89.98 px     "0.1"    9.0 m   +80%
//
// The last row is the one-decimal rule at its worst, and it is why three decimal places are not
// enough either: 0.05557 rounds to 0.056, still 0.8% off. Three significant digits hold every row
// inside 0.5%, which is the tolerance a sheet a crew measures off has to survive.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, close, done } = require('./harness');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-scale-figure-'));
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
        try { json = JSON.parse(text); } catch (err) { /* html page */ }
        resolve({ status: res.statusCode, body: json, text: text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const UNIT_M = { m: 1, km: 1000, cm: 0.01 };

/** The two scale statements a plan page makes, read off the page it actually sent. */
function scaleOf(page) {
  const figure = /1 px = ([0-9.eE+-]+) m on this drawing/.exec(page);
  const label = /scale bar: ([0-9.]+) (km|m|cm)\)/.exec(page);
  const bar = /<line x1="28" y1="524" x2="([0-9.]+)"/.exec(page);
  assert.ok(figure, 'the page states no metres-per-pixel figure: ' + page.slice(0, 600));
  assert.ok(label, 'the page labels no scale bar: ' + page.slice(0, 600));
  assert.ok(bar, 'the page draws no scale bar: ' + page.slice(0, 600));
  return {
    metresPerPixel: Number(figure[1]),
    barMetres: Number(label[1]) * UNIT_M[label[2]],
    // The bar is drawn from x = 28; the parsed x2 is its right-hand tick.
    barPixels: Number(bar[1]) - 28
  };
}

async function scaleOfProject(name, nodes) {
  const created = await request('POST', '/api/projects', { name: name });
  assert.strictEqual(created.status, 201, created.text);
  const saved = await request('PUT', '/api/projects/' + created.body.id, { nodes: nodes });
  assert.strictEqual(saved.status, 200, JSON.stringify(saved.body));
  const page = await request('GET', '/print/project/' + created.body.id);
  assert.strictEqual(page.status, 200, page.text.slice(0, 400));
  return scaleOf(page.text);
}

function assertAgrees(read, expectedBarM, what) {
  assert.ok(Math.abs(read.barMetres - expectedBarM) < 1e-6, what + ': the page draws ' + read.barMetres +
    ' m, not the ' + expectedBarM + ' m bar its own projection asks for');
  const readMetres = read.metresPerPixel * read.barPixels;
  const off = Math.abs(readMetres - read.barMetres) / read.barMetres;
  assert.ok(off <= 0.005, what + ': the page says 1 px = ' + read.metresPerPixel + ' m and draws ' +
    read.barMetres + ' m over ' + read.barPixels.toFixed(2) + ' px, which reads ' + readMetres.toFixed(2) +
    ' m - ' + (off * 100).toFixed(2) + '% off its own bar');
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const estate = await scaleOfProject('Estate', [
    { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
    { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.5, lon: -0.094 }
  ]);
  const wide = await scaleOfProject('Wide', [
    { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: 0 },
    { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.6, lon: 0 }
  ]);
  // 26.005 m of latitude: above the 25 m "this is one place" fallback, so the fit is the real
  // height-driven projection at 468 px / 26.005 m = 17.996 px/m, and 1 px = 0.05557 m.
  const short = await scaleOfProject('Short', [
    { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
    { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.500234, lon: -0.1 }
  ]);

  test('a 415 m estate prints a figure its own 50 m bar agrees with', function () {
    // 0.006 deg of longitude at 51.5 is 415.7 m over 808 usable px: 0.5146 m/px, so the largest
    // 1-2-5 bar that fits in 160 px is 50 m, drawn 97.16 px. One decimal printed "0.5" -> 48.6 m.
    assertAgrees(estate, 50, 'a 415 m estate');
  });

  test('an 11 km drawing prints a figure its own 2 km bar agrees with', function () {
    // 0.1 deg of latitude is 11.11 km over 468 usable px: 23.746 m/px, bar 2 km over 84.22 px.
    assertAgrees(wide, 2000, 'an 11 km drawing');
  });

  test('a 26 m drawing prints a figure down to three significant digits', function () {
    // 468 usable px / 26.005 m is 0.05557 m/px; rounded to three *decimals* that is 0.056, still
    // 0.8% off the 5 m bar. The sheet has to keep the leading zeros.
    assertAgrees(short, 5, 'a 26 m drawing');
    close(short.metresPerPixel, 0.0556, 0.0001, 'a 26 m drawing is 0.0556 m/px');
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
