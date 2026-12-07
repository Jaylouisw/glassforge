'use strict';
// A budget answers figures, and `null` is not one of them. Every term in an ODN arrives finite, but
// `round()` scales by 10^places before rounding - and `1e308 * 1000` is Infinity, which
// `JSON.stringify` writes as `null`. Measured on main: `{"allowanceDb": 1e308}` answered 200 with
// `totalLossDb: null, rxPowerDbm: null, headroomDb: null` beside `verdict: "fail"`, and two 1e308 m
// spans did the same through the fibre sum. `engine/length.js` already refuses a purchase order built
// on an unrepresentable figure ("...answered routeM: null, designM: null"); this is the budget copy.
//
// The arithmetic the healthy case is checked against, at 1490 nm (g652d-loose-12 = 0.22 dB/km):
//   fibre 1.000 km x 0.22 = 0.22; splices 2 x 0.10 = 0.20; connectors 2 x 0.30 = 0.60;
//   plc-1x8-sca 10.50  ->  ODN 11.52 dB.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

function design(overrides) {
  return Object.assign({
    olt: { model: 'gpon-b-plus-16' },
    ont: { model: 'gpon-ont-1ge' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }],
    splitters: [{ model: 'plc-1x8-sca' }],
    splices: 2,
    connectors: 2
  }, overrides || {});
}

/** The figure keys a verdict is built on, serialised the way the API sends them. */
function figures(result) {
  return JSON.stringify({
    totalLossDb: result.totalLossDb,
    rxPowerDbm: result.rxPowerDbm,
    headroomDb: result.headroomDb,
    classHeadroomDb: result.classHeadroomDb
  });
}

test('the healthy design still prices 11.52 dB, so a change has to disagree with arithmetic', function () {
  const r = budget.opticalBudget(design(), registry);
  close(r.totalLossDb, 11.52, 0.001, 'ODN loss (0.22 + 0.20 + 0.60 + 10.50)');
  assert.strictEqual(r.verdict, 'ok');
});

test('a loss at 1e308 dB is quoted, not written as null', function () {
  // `allowanceDb` is a design allowance the caller states; the ODN plus it is still a finite double.
  // Before the guard this answered `totalLossDb: null` because round() scaled 1e308 by 1000.
  const r = budget.opticalBudget(design({ allowanceDb: 1e308 }), registry);
  assert.ok(Number.isFinite(r.totalLossDb), 'totalLossDb is finite, got ' + r.totalLossDb);
  assert.ok(Number.isFinite(r.rxPowerDbm), 'rxPowerDbm is finite, got ' + r.rxPowerDbm);
  assert.ok(Number.isFinite(r.headroomDb), 'headroomDb is finite, got ' + r.headroomDb);
  assert.strictEqual(figures(r).indexOf('null'), -1, 'no figure is null in the answer: ' + figures(r));
  assert.strictEqual(r.verdict, 'fail', 'a loss 1e308 dB over any receiver fails');
});

test('a path whose span lengths overflow is refused by name, not answered as null', function () {
  // Two 1e308 m spans: each is a finite figure, their metre total is Infinity (the loss total is
  // not - 0.22 dB/km over 1e308 m is 2.2e304 dB), and `fibreLengthM: null` is what the answer used
  // to carry. The refusal says which figure ran away.
  const err = throws(function () {
    budget.opticalBudget(design({ spans: [
      { cable: 'g652d-loose-12', lengthM: 1e308 },
      { cable: 'g652d-loose-12', lengthM: 1e308 }
    ] }), registry);
  }, 'path length', 'an unbounded path length');
  assert.ok(String(err.message).indexOf('Infinity') !== -1, 'the refusal names the figure it computed');
});

test('a leased-segment loss whose sum overflows is refused by name too', function () {
  // The one way a *loss* term reaches Infinity from legal input: two segments that each state
  // 1e308 dB. Third-party loss is charged to the ODN, so the sum is the budget's.
  const err = throws(function () {
    budget.opticalBudget(design({ thirdParty: [
      { provider: 'X', lengthM: 10, lossDb: 1e308 },
      { provider: 'Y', lengthM: 10, lossDb: 1e308 }
    ] }), registry);
  }, 'leased', 'an unbounded leased-segment loss');
  assert.ok(String(err.message).indexOf('Infinity') !== -1, 'the refusal names the figure it computed');
});

test('a leased-segment length whose sum overflows is refused by name, not answered as null', function () {
  // The length half of the same story, and the term `computeOdn` forgot: every other sum - the five
  // loss terms, the leased loss and the fibre length - goes through `priceable`, but the leased
  // length did not. Two segments that each state a finite 1e308 m answered `leasedLengthM: Infinity`,
  // which the API writes as null - the silence the guard exists to refuse. Measured on 04ece5c.
  const err = throws(function () {
    budget.opticalBudget(design({ thirdParty: [
      { provider: 'X', lengthM: 1e308, lossDb: 0 },
      { provider: 'Y', lengthM: 1e308, lossDb: 0 }
    ] }), registry);
  }, 'leased length', 'an unbounded leased-segment length');
  assert.ok(String(err.message).indexOf('Infinity') !== -1, 'the refusal names the figure it computed');
});

test('the active budget keeps the same two promises', function () {
  const p2p = {
    headEnd: { model: 'sfp-plus-10g-lr-10km' },
    cpe: { model: 'sfp-plus-10g-lr-10km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }]
  };
  const big = budget.pointToPoint(Object.assign({}, p2p, { allowanceDb: 1e308 }), registry);
  assert.strictEqual(figures(big).indexOf('null'), -1, 'no figure is null in the link answer: ' + figures(big));
  throws(function () {
    budget.pointToPoint(Object.assign({}, p2p, { spans: [
      { cable: 'g652d-loose-12', lengthM: 1e308 },
      { cable: 'g652d-loose-12', lengthM: 1e308 }
    ] }), registry);
  }, 'path length', 'an unbounded link path length');
  // Each figure is finite on its own - the span passes `priceable(fibreLengthM)` and the lease is a
  // legal 1e308 m - but their SUM is Infinity, so the reach check used to say "the route is Infinity
  // m" and `pathLengthM` went out as null. The path total is a figure the answer prints, so it is
  // refused by name like every other one.
  throws(function () {
    budget.pointToPoint(Object.assign({}, p2p, {
      spans: [{ cable: 'g652d-loose-12', lengthM: 1e308 }],
      thirdParty: [{ provider: 'X', lengthM: 1e308, lossDb: 0 }]
    }), registry);
  }, 'path length of this link', 'a link whose glass and lease overflow together');
});

// The endpoint is the surface the UI reads: a 200 whose JSON carries null figures is the bug the
// engine assertions above pin down, and a 500 for the overflowing design would be the other wrong
// answer (caller input dressed up as a server fault).
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-overflow-'));
const server = require('../server/index').createServer({ dataRoot: dataRoot });
let base = null;

function post(payload) {
  return new Promise(function (resolve, reject) {
    const body = Buffer.from(JSON.stringify(payload));
    const req = http.request(base + '/api/design/budget', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': body.length }
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const raw = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(raw); } catch (err) { /* not JSON */ }
        resolve({ status: res.statusCode, body: json, raw: raw });
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const ok = await post({ design: design({ allowanceDb: 1e308 }) });
  test('POST /api/design/budget answers 200 with no null figure for a 1e308 dB allowance', function () {
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.raw.indexOf('"totalLossDb":null'), -1, 'totalLossDb is not null: ' + ok.raw.slice(0, 300));
    assert.ok(Number.isFinite(ok.body.totalLossDb), 'totalLossDb is a number');
    assert.ok(Number.isFinite(ok.body.headroomDb), 'headroomDb is a number');
  });

  const overflow = await post({ design: design({ spans: [
    { cable: 'g652d-loose-12', lengthM: 1e308 },
    { cable: 'g652d-loose-12', lengthM: 1e308 }
  ] }) });
  test('an overflowing path is a 400 naming the length, not a 200 of nulls or a 500', function () {
    assert.strictEqual(overflow.status, 400, 'got ' + overflow.status + ': ' + overflow.raw.slice(0, 200));
    assert.ok(/path length/.test(overflow.body.error), 'the refusal names the term: ' + overflow.body.error);
  });

  const leasedOverflow = await post({ design: design({ thirdParty: [
    { provider: 'X', lengthM: 1e308, lossDb: 0 },
    { provider: 'Y', lengthM: 1e308, lossDb: 0 }
  ] }) });
  test('an overflowing leased length is a 400 naming the term, not a 200 carrying null', function () {
    assert.strictEqual(leasedOverflow.status, 400, 'got ' + leasedOverflow.status + ': ' + leasedOverflow.raw.slice(0, 200));
    assert.ok(/leased length/.test(leasedOverflow.body.error), 'the refusal names the term: ' + leasedOverflow.body.error);
  });

  server.close(function () { fs.rmSync(dataRoot, { recursive: true, force: true }); done(); });
}

main().catch(function (err) { console.error(err); process.exitCode = 1; done(); });
