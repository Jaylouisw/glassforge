'use strict';
// A project budget refuses the design fields the plant supplies - the spans, the OLT and the ONT -
// and a near miss of one names the field it meant.
//
// /api/projects/:id/budget does not read a design off its body: network.designForOnt traces each
// ONT's path and *builds* the spans, the OLT and the ONT from the plant, the way it builds
// splices, connectors and splitters (gh#858) and refuses a leased segment it cannot build at all
// (gh#963). Those four are refused on the body because a caller who reuses a design's shape writes
// them, and the figure they name leaves the answer without a number leaving the request. The other
// three were not refused, and the body was dropped in silence.
//
// Measured on this engine: a plant of gpon-b-plus-8 - 240 m of g652d-loose-12 - plc-1x8-sca - 60 m
// of g657a2-drop-2 - gpon-ont-1ge answers ODN 11.266 dB (240 x 0.22 = 0.0528 plus 60 x 0.22 = 0.0132
// of fibre, 10.50 dB of splitter, one 0.10 dB fusion splice, two 0.30 dB SC/APC connectors), ok.
// POSTing {"spans":[{"cable":"g652d-loose-12","lengthM":20000}]} to that project answered the same
// 11.266 dB and ok - a 20 km feeder (4.40 dB of fibre) priced by nothing, where the same spans
// through POST /api/design/budget answer ODN 15.613 dB. And a body naming an OLT and an ONT model
// answered 200 with the plant's own models echoed back under olt and ont: the request and the answer
// disagreed and neither said so. A near miss was silent too - {"span": [...]} and {"splitter": {...}}
// (the singular the design budget names as the 15 km B+ slip) read as keys this endpoint has never
// heard of.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, done } = require('./harness');

const { createServer } = require('../server/index');
const engine = require('../engine');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-plant-supplied-'));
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

const SPANS = [{ cable: 'g652d-loose-12', lengthM: 20000 }];

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  // The engine guard, before any socket: each field is named, and the sentence says where the value
  // the caller wrote is read, because a caller who wrote one has somewhere to send it.
  test('the project budget refuses the spans, the OLT and the ONT on its body, by name', function () {
    const bodies = {
      spans: SPANS,
      olt: { model: 'gpon-c-plus-8' },
      ont: { model: 'gpon-ont-4ge' }
    };
    for (const field of Object.keys(bodies)) {
      const body = {};
      body[field] = bodies[field];
      const err = throws(function () {
        engine.budget.assertProjectBudgetFields(body);
      }, '"' + field + '"', field + ' is refused on a project budget body');
      assert.ok(err.message.indexOf('/api/design/budget') !== -1,
        'the refusal names the endpoint that takes it: ' + err.message);
    }
  });

  test('a near miss of one of them names the field it meant', function () {
    // The singular of spans is the reuse slip, and splitter is the one the design budget names in
    // docs/API.md: a 1:8 sent singular read as no splitter at all. Both are near misses of a field
    // this endpoint refuses, so both are named rather than dropped.
    const cases = { span: 'spans', olts: 'olt', onts: 'ont', splitter: 'splitters', thirdparty: 'thirdParty' };
    for (const key of Object.keys(cases)) {
      const body = {};
      body[key] = key === 'splitter' ? { model: 'plc-1x8-sca' } : [{ model: 'x' }];
      const err = throws(function () {
        engine.budget.assertProjectBudgetFields(body);
      }, '"' + key + '"', key + ' is named rather than dropped');
      assert.ok(err.message.indexOf('"' + cases[key] + '"') !== -1,
        key + ' should be named as ' + cases[key] + ': ' + err.message);
    }
  });

  test('the empty state and a caller metadata key still pass', function () {
    let error = null;
    try {
      // A form that always sends the key in its empty state is not wrong - the rule the active
      // budget's splitters: [] and the four plant-supplied fields above already keep.
      engine.budget.assertProjectBudgetFields({ spans: [] });
      engine.budget.assertProjectBudgetFields({ spans: null });
      engine.budget.assertProjectBudgetFields({ olt: null, ont: null });
      engine.budget.assertProjectBudgetFields({ marginDb: 4, ontId: 't1', note: 'phase 1' });
    } catch (err) { error = err; }
    assert.strictEqual(error, null, error ? error.message : 'an allowed body was refused');
  });

  // Over the real socket. The plant's path is 300 m of fibre, a 1:8 splitter, one splice and two
  // connectors: ODN 11.266 dB, ok, headroom 17.23 dB.
  const created = await request('POST', '/api/projects', { name: 'plant-supplied', olt: 'gpon-b-plus-8' });
  const id = created.body.id;
  const plant = {
    name: 'plant-supplied',
    nodes: [
      { id: 'o1', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'p1', type: 'splitter', model: 'plc-1x8-sca', lat: 51.5005, lon: -0.1 },
      { id: 't1', type: 'ont', model: 'gpon-ont-1ge', lat: 51.501, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'o1', to: 'p1', cable: 'g652d-loose-12', lengthM: 240 },
      { id: 's2', from: 'p1', to: 't1', cable: 'g657a2-drop-2', lengthM: 60 }
    ]
  };
  const saved = await request('PUT', '/api/projects/' + id, plant);
  test('the plant saves', function () {
    assert.strictEqual(saved.status, 200, 'status ' + saved.status + ': ' + JSON.stringify(saved.body));
  });

  const honest = await request('POST', '/api/projects/' + id + '/budget', {});
  test('the honest project budget is ODN 11.266 dB and ok', function () {
    assert.strictEqual(honest.status, 200, JSON.stringify(honest.body));
    const result = honest.body.budgets[0].result;
    assert.strictEqual(result.odnLossDb, 11.266,
      '0.0528 + 0.0132 dB of fibre, 10.50 dB of splitter, 0.10 dB of splice, 0.60 dB of connectors');
    assert.strictEqual(result.verdict, 'ok', 'headroom 17.23 dB against the 3 dB margin');
  });

  // Where the engine does read the spans: the design built from the plant's own path is the same
  // glass, and the 20 km feeder the caller stated moves the ODN to 11.266 - 0.0528 + 4.40 = 15.613.
  const asDesign = await request('POST', '/api/design/budget', {
    design: {
      olt: { model: 'gpon-b-plus-8' },
      ont: { model: 'gpon-ont-1ge' },
      spans: [{ cable: 'g652d-loose-12', lengthM: 240 }, { cable: 'g657a2-drop-2', lengthM: 60 }],
      splitters: [{ model: 'plc-1x8-sca' }],
      splices: 1,
      connectors: 2
    }
  });
  test('the same path as a design answers the same 11.266 dB', function () {
    assert.strictEqual(asDesign.status, 200, JSON.stringify(asDesign.body));
    assert.strictEqual(asDesign.body.odnLossDb, 11.266, 'one glass, two doors, one figure');
  });

  const dropped = await request('POST', '/api/design/budget', {
    design: {
      olt: { model: 'gpon-b-plus-8' },
      ont: { model: 'gpon-ont-1ge' },
      spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }, { cable: 'g657a2-drop-2', lengthM: 60 }],
      splitters: [{ model: 'plc-1x8-sca' }],
      splices: 1,
      connectors: 2
    }
  });
  test('a 20 km feeder as a design is ODN 15.613 dB - the figure the project door dropped', function () {
    assert.strictEqual(dropped.status, 200, JSON.stringify(dropped.body));
    assert.strictEqual(dropped.body.odnLossDb, 15.613, '20 x 0.22 = 4.40 dB against the 0.0528 it replaces');
  });

  // The body's spans used to be read by nothing: the answer was the plant's own, byte for byte.
  const withSpans = await request('POST', '/api/projects/' + id + '/budget', { spans: SPANS });
  test('a span list on the body is a 400 naming the field, not a plant without it', function () {
    assert.strictEqual(withSpans.status, 400,
      'status ' + withSpans.status + ': ' + JSON.stringify(withSpans.body));
    assert.ok(withSpans.body.error.indexOf('"spans"') !== -1, withSpans.body.error);
    assert.ok(withSpans.body.error.indexOf('/api/design/budget') !== -1, withSpans.body.error);
  });

  const withEnds = await request('POST', '/api/projects/' + id + '/budget',
    { olt: { model: 'gpon-c-plus-8' }, ont: { model: 'gpon-ont-4ge' } });
  test('an OLT or an ONT model on the body is a 400, not the plant models answered back', function () {
    assert.strictEqual(withEnds.status, 400,
      'status ' + withEnds.status + ': ' + JSON.stringify(withEnds.body));
    assert.ok(withEnds.body.error.indexOf('"olt"') !== -1, withEnds.body.error);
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
