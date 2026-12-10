'use strict';
// A design option that lives in a block, sent at the top level, is refused by name instead of ignored.
//
// The near-miss guard refuses a key one edit from a field the design reads (`pont` for `pon`, gh#623).
// A key spelled exactly right and sitting one level too high is the mistake no distance can see: it
// is not a typo, it is not a top-level key, so the default ran and the answer looked complete.
// Measured on this engine, 24 houses on a 6 x 4 grid at 100 m pitch, head end at 51.4995,-0.1005,
// `technology: "pon"`:
//
//   { pon: { ratios: [8], maxDropM: 50 } }   ok: false - 24 sites, "the plant needs 24 PON
//                                            port(s) ... but gpon-c-plus-8 has 8": the caller's
//                                            own limit is what tells them that OLT cannot serve it
//   { ratios: [8], maxDropM: 50 }            ok: true, PON 1:8, 3 sites, settings.maxDropM 500
//
//   { pon: { ratios: [16] } }                one candidate, "PON 1:16 with 2 splitter site(s)"
//   { ratios: [16] }                         three candidates - 1:8, 1:16 and 1:32 all searched
//
// The first pair is the caller's own refusal turned into a feasible, costed plant; the second is a
// search the caller narrowed and the engine widened back. Both answered a body with nothing in it to
// say so. The guard reads the block's fields off `DEFAULTS.pon`/`DEFAULTS.active`, so a field added
// to a block is covered the day it is added.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();

/** 24 properties on a 6 x 4 grid, ~100 m pitch, head end at the first corner (the gh#623 estate). */
function estate() {
  const points = [];
  for (let i = 0; i < 24; i++) {
    points.push({
      name: 'H' + (i + 1),
      lat: 51.5 + (i % 6) * 0.0009,
      lon: -0.1 + Math.floor(i / 6) * 0.0014
    });
  }
  return points;
}
const HEAD_END = { lat: 51.4995, lon: -0.1005 };

/** The same estate as the CSV the endpoint takes, so both paths design one demand list. */
function csv() {
  const newline = String.fromCharCode(10);
  const rows = estate().map(function (p) {
    return p.name + ',' + p.lat.toFixed(6) + ',' + p.lon.toFixed(6);
  });
  return ['label,lat,lon'].concat(rows).join(newline);
}

function design(extra) {
  return engine.design.synthesise(estate(), Object.assign({ headEnd: HEAD_END, technology: 'pon' }, extra), registry);
}

test('a top-level maxDropM is refused, naming the pon block it belongs to', function () {
  const err = throws(function () { design({ maxDropM: 50 }); }, 'maxDropM', 'a top-level drop limit');
  assert.ok(err instanceof TypeError, 'a client-caused refusal is a TypeError, so the endpoint answers 400');
  assert.ok(err.message.indexOf('"pon"') !== -1, 'names the block it belongs to: ' + err.message);
  assert.ok(err.message.indexOf('"pon": { "maxDropM"') !== -1,
    'says the shape to send instead: ' + err.message);
});

test('the same limit inside pon.maxDropM still refuses the estate it cannot serve', function () {
  // The value is not inert, and the guard did not grow into the block: this is the row the top-level
  // form used to answer `ok: true` for, at the 500 m default.
  const result = design({ pon: { ratios: [8], maxDropM: 50 } });
  assert.strictEqual(result.ok, false, 'a 50 m drop limit refuses the 100 m-pitch estate');
  assert.strictEqual(result.best, null, 'and there is no winner to apply');
  // The refusal is the limit's own consequence: one site per house is 24 ports on an 8-port OLT. The
  // top-level form reports the same estate feasible because the limit never reached the search.
  assert.ok((result.candidates[0].reasons || []).join('; ').indexOf('24 PON port(s)') !== -1,
    'the refusal is the port count the tight limit produces: ' + (result.candidates[0].reasons || []).join('; '));
});

test('a top-level ratios list is refused, and the nested list is the one that narrows the search', function () {
  const err = throws(function () { design({ ratios: [16] }); }, 'ratios', 'a top-level ratio list');
  assert.ok(err.message.indexOf('"pon"') !== -1, 'names the block it belongs to: ' + err.message);
  const narrowed = design({ pon: { ratios: [16] } });
  assert.strictEqual(narrowed.candidates.length, 1, 'one ratio named designs one candidate, not three');
  assert.ok(narrowed.candidates[0].label.indexOf('1:16') !== -1,
    'and the candidate is the ratio that was named: ' + narrowed.candidates[0].label);
});

test('a top-level optics list is refused, naming the active block', function () {
  const err = throws(function () {
    design({ optics: [{ headEndOptic: 'sfp-1g-lx-10km', cpeOptic: 'sfp-1g-lx-10km' }] });
  }, 'optics', 'a top-level optic list');
  assert.ok(err.message.indexOf('"active"') !== -1, 'names the block it belongs to: ' + err.message);
  const nested = design({
    technology: 'active',
    active: { optics: [{ headEndOptic: 'sfp-1g-lx-10km', cpeOptic: 'sfp-1g-lx-10km' }] }
  });
  assert.ok(nested.candidates.length > 0, 'the nested pair still designs');
  assert.ok(nested.candidates.every(function (c) { return c.technology.indexOf('active') === 0; }),
    'and every candidate it builds is active: ' + nested.candidates.map(function (c) { return c.technology; }).join(', '));
});

test('a case slip names the field the block reads, not the key that arrived', function () {
  const err = throws(function () { design({ MaxDropM: 50 }); }, 'MaxDropM', 'a case slip of a block field');
  assert.ok(err.message.indexOf('MaxDropM') !== -1, 'quotes the key the caller sent: ' + err.message);
  assert.ok(err.message.indexOf('"pon": { "maxDropM"') !== -1,
    'and the corrected spelling inside the block: ' + err.message);
});

test('a bookkeeping key outside both blocks still passes', function () {
  // The guard is exact and scoped to block fields: `myLabel` is not a setting, an ordinary run still
  // designs, and a name outside both blocks is not a near miss of one inside them.
  const result = design({ myLabel: 'estate 7' });
  assert.strictEqual(result.ok, true, 'a bookkeeping key does not refuse the design');
});

async function main() {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-wrong-block-'));
  const server = createServer({ dataRoot: dataRoot });
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  const base = 'http://127.0.0.1:' + server.address().port;

  function post(body) {
    return new Promise(function (resolve, reject) {
      const payload = Buffer.from(JSON.stringify(body));
      const req = http.request(base + '/api/design/synthesise', {
        method: 'POST',
        agent: false,
        headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length }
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
      req.write(payload);
      req.end();
    });
  }

  try {
    const refused = await post({
      demand: csv(),
      headEnd: { lat: 51.4995, lon: -0.1005 },
      technology: 'pon',
      maxDropM: 50
    });
    test('the endpoint answers 400 with the sentence, not a designed plant', function () {
      assert.strictEqual(refused.status, 400, 'a refused option answered ' + refused.status + ', not 400');
      const message = refused.body && refused.body.error;
      assert.ok(message, 'the 400 carries an error sentence');
      assert.ok(message.indexOf('"pon"') !== -1, 'and it names the block: ' + message);
      assert.ok(message.indexOf('maxDropM') !== -1, 'and the field: ' + message);
    });

    const accepted = await post({
      demand: csv(),
      headEnd: { lat: 51.4995, lon: -0.1005 },
      technology: 'pon',
      pon: { maxDropM: 50 }
    });
    test('the nested form still reaches the search', function () {
      assert.strictEqual(accepted.status, 200, 'the documented shape answered ' + accepted.status);
      assert.ok(accepted.body && accepted.body.ok === false,
        'the 50 m limit refuses the 100 m estate rather than designing it');
    });
  } finally {
    await new Promise(function (resolve) { server.close(resolve); });
    fs.rmSync(dataRoot, { recursive: true, force: true });
  }
  done();
}

main().catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
  done();
});
