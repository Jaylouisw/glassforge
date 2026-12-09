'use strict';
// A demand import whose key is one keystroke from a field the endpoint reads is refused as a missing
// field, not as a misspelling.
//
// POST /api/import/demand reads three keys of its own: `demand`, and the two aliases it also accepts,
// `csv` and `text`. Measured on main at 70648f2 against the real server:
//
//   {"demnd":"label,lat,lon\nCasa 1,51.5,-0.1"}  -> 400 `demand is required: a CSV string or an array
//                                                   of rows` - "required" for a demand the caller did
//                                                   send, one letter out, which sends them looking
//                                                   for a field that is already in the body
//   {"CSV":"label,lat,lon\n..."}                 -> the same 400, for the alias it also reads
//
// That is the sentence POST /api/design/synthesise was fixed for (see
// test/api-synthesise-envelope-near-miss.test.js): a misspelt key and a missing one are different
// mistakes, and the refusal has to name the key that arrived and the one it meant. Nothing is
// written by either endpoint, so the cost is a caller chasing a field they did send - still the
// refusal hiding its cause, which is what this lane fixes.
//
// The guard is the same narrow matcher (`engine/design-fields.js` suggestField) and stays narrow: a
// caller's own `notes` still passes, and all three correct spellings still import.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');

const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-demand-near-miss-'));
const server = createServer({ dataRoot: dataRoot });
let base = null;

const CSV = 'label,lat,lon\nCasa 1,51.5000,-0.1000\nCasa 2,51.5005,-0.0998';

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

  // The typo the endpoint could not see: a 400 blaming a missing field for a demand that arrived.
  const typoDemand = await request('POST', '/api/import/demand', { demnd: CSV });
  const typoAlias = await request('POST', '/api/import/demand', { CSV: CSV });

  // The guard has to stay narrow, and every correct spelling has to keep importing.
  const bookkeeping = await request('POST', '/api/import/demand', { demand: CSV, notes: 'pole 14 needs a stay' });
  const byDemand = await request('POST', '/api/import/demand', { demand: CSV });
  const byCsv = await request('POST', '/api/import/demand', { csv: CSV });
  const byText = await request('POST', '/api/import/demand', { text: CSV });

  test('a typo of "demand" is refused by its spelling, not as a missing field', function () {
    assert.strictEqual(typoDemand.status, 400, JSON.stringify(typoDemand.body));
    const error = typoDemand.body && typoDemand.body.error ? typoDemand.body.error : '';
    assert.ok(error.indexOf('"demnd"') !== -1, 'the refusal names the key that arrived: ' + error);
    assert.ok(error.indexOf('did you mean "demand"') !== -1,
      'the refusal names the field that was meant: ' + error);
    assert.ok(error.indexOf('Fields it reads: demand, csv, text') !== -1,
      'the refusal names every key it reads, so the remedy is visible: ' + error);
  });

  test('a typo of the "csv" alias names the alias', function () {
    assert.strictEqual(typoAlias.status, 400, JSON.stringify(typoAlias.body));
    const error = typoAlias.body && typoAlias.body.error ? typoAlias.body.error : '';
    assert.ok(error.indexOf('"CSV"') !== -1, 'the refusal names the key that arrived: ' + error);
    assert.ok(error.indexOf('did you mean "csv"') !== -1,
      'the refusal names the field that was meant: ' + error);
  });

  test('a caller own key is still ignored, not refused', function () {
    assert.strictEqual(bookkeeping.status, 200,
      'notes is not a typo of anything the endpoint reads: ' + JSON.stringify(bookkeeping.body).slice(0, 200));
    assert.strictEqual(bookkeeping.body.points.length, 2);
  });

  test('all three spellings the endpoint reads still import', function () {
    assert.strictEqual(byDemand.status, 200, JSON.stringify(byDemand.body).slice(0, 200));
    assert.strictEqual(byCsv.status, 200, JSON.stringify(byCsv.body).slice(0, 200));
    assert.strictEqual(byText.status, 200, JSON.stringify(byText.body).slice(0, 200));
    assert.strictEqual(byDemand.body.points.length, 2, 'two rows imported by demand');
    assert.strictEqual(byCsv.body.points.length, 2, 'two rows imported by csv');
    assert.strictEqual(byText.body.points.length, 2, 'two rows imported by text');
  });
}

main().then(function () { server.close(); done(); }).catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  try { server.close(); } catch (e) { /* already closed */ }
  process.exitCode = 1;
  done();
});
