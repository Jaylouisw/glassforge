'use strict';
// A budget list is walked once along one ODN path, so "there are two of these" is two entries.
//
// A `count` (or `qty`/`quantity`) on one entry is not a near miss of a field the budget reads -
// `count` is two edits from a leased segment's `cost`, and nothing at all beside `model`/`lossDb` -
// so `assertKnownFields` had no suggestion to make and nothing else refused it. Measured on main at
// ead9e5a, GPON C+ at 1490 nm, 20 km of G.652.D 96F (4.40 dB) and 10 fusion splices (1.00 dB):
//
//   [{ model: 'plc-1x64-sca' }]              ODN 25.90 dB, cascade 1:64
//   [{ model: 'plc-1x64-sca', count: 2 }]    ODN 25.90 dB, cascade 1:64 - the bug
//   two entries                              ODN 46.40 dB, cascade 1:4096, fail
//
// The second 20.50 dB and the second x64 were nowhere in the answer, and the verdict signed off a
// link that cannot close. The same silence priced a span count as one run, a splice count as one
// joint and a lease count as one lease.
//
// Every number is derived in the comment above it, so a change has to disagree with arithmetic.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();
const budget = engine.budget;

/** GPON C+ at 1490 nm over 20 km of G.652.D 96F (4.40 dB) and 10 fusion splices (1.00 dB). */
function pon(extra) {
  return Object.assign({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-96', lengthM: 20000 }],
    splices: 10
  }, extra || {});
}

/** Two 10G-LR optics at 1310 nm; 9 km of G.652.D 12F is 9 x 0.35 = 3.15 dB. */
function active(extra) {
  return Object.assign({
    headEnd: { model: 'sfp-plus-10g-lr-10km' },
    cpe: { model: 'sfp-plus-10g-lr-10km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 9000 }]
  }, extra || {});
}

function says(err, needle, label) {
  assert.ok(String(err.message).indexOf(needle) !== -1,
    (label || 'the refusal') + ' should mention ' + JSON.stringify(needle) + ': ' + err.message);
}

test('a count on a splitter entry is refused, and the two figures it would have dropped', function () {
  // fibre 20 x 0.22 = 4.40; splices 10 x 0.10 = 1.00; plc-1x64-sca 20.50 -> ODN 25.90, cascade 64.
  const one = budget.opticalBudget(pon({ splitters: [{ model: 'plc-1x64-sca' }] }), registry);
  close(one.odnLossDb, 25.90, 0.001, 'one 1:64 chip (4.40 + 1.00 + 20.50)');
  assert.strictEqual(one.cascadeRatio, 64, 'one chip is 1:64');

  // A second chip is 25.90 + 20.50 = 46.40 dB and 64 x 64 = 4096, and 46.40 dB is outside C+ (35 dB).
  const two = budget.opticalBudget(pon({ splitters: [
    { model: 'plc-1x64-sca' }, { model: 'plc-1x64-sca' }
  ] }), registry);
  close(two.odnLossDb, 46.40, 0.001, 'two 1:64 chips (25.90 + 20.50)');
  assert.strictEqual(two.cascadeRatio, 4096, 'two chips are 1:4096');
  assert.strictEqual(two.verdict, 'fail', '46.40 dB does not fit a 35 dB class');

  const err = throws(function () {
    budget.opticalBudget(pon({ splitters: [{ model: 'plc-1x64-sca', count: 2 }] }), registry);
  }, 'one element of the path', 'a splitter entry carrying count 2');
  assert.ok(err instanceof TypeError, 'a caller-caused refusal is a TypeError, got ' + err.name);
  says(err, 'design.splitters[0]', 'the entry');
  says(err, '"count"', 'the key');
  says(err, ' 2 ', 'the value');
  says(err, 'Two of them are two entries', 'what to send instead');
});

test('a count of 1 agrees with the shape and is accepted, the rule an agreeing ratio keeps', function () {
  // The same 25.90 dB / 1:64 as the bare entry: 1 is one element, so reading it changes nothing.
  const agreed = budget.opticalBudget(pon({ splitters: [{ model: 'plc-1x64-sca', count: 1 }] }), registry);
  close(agreed.odnLossDb, 25.90, 0.001, 'count: 1 on one chip');
  assert.strictEqual(agreed.cascadeRatio, 64, 'count: 1 is not a second chip');
});

test('a count on a span entry is refused, and two runs still cost 0.22 dB', function () {
  // 500 m of G.652.D 12F at 1490 nm: 0.5 x 0.22 = 0.11 dB; two entries are 0.22 dB.
  const one = budget.opticalBudget(pon({ spans: [{ cable: 'g652d-loose-12', lengthM: 500 }], splices: 0 }), registry);
  close(one.odnLossDb, 0.11, 0.001, 'one 500 m run');
  const two = budget.opticalBudget(pon({ spans: [
    { cable: 'g652d-loose-12', lengthM: 500 }, { cable: 'g652d-loose-12', lengthM: 500 }
  ], splices: 0 }), registry);
  close(two.odnLossDb, 0.22, 0.001, 'two 500 m runs');

  const err = throws(function () {
    budget.opticalBudget(pon({ spans: [{ cable: 'g652d-loose-12', lengthM: 500, count: 2 }], splices: 0 }), registry);
  }, 'one element of the path', 'a span carrying count 2');
  says(err, 'design.spans[0]', 'the entry');
  says(err, '"count"', 'the key');
  says(err, ' 2 ', 'the value');
});

test('a count on a splice entry is refused, and two joints still cost 0.60 dB', function () {
  // Base fibre 4.40 dB; a mechanical joint is 0.30 dB, so one entry is 4.70 and two are 5.00.
  const one = budget.opticalBudget(pon({ splices: [{ model: 'mechanical' }] }), registry);
  close(one.odnLossDb, 4.70, 0.001, 'one mechanical joint (4.40 + 0.30)');
  const two = budget.opticalBudget(pon({ splices: [{ model: 'mechanical' }, { model: 'mechanical' }] }), registry);
  close(two.odnLossDb, 5.00, 0.001, 'two mechanical joints (4.40 + 0.60)');

  const err = throws(function () {
    budget.opticalBudget(pon({ splices: [{ model: 'mechanical', count: 2 }] }), registry);
  }, 'one element of the path', 'a splice carrying count 2');
  says(err, 'design.splices[0]', 'the entry');
  says(err, '"count"', 'the key');
});

test('a count on a leased segment is refused, and two leases still cost 6.00 dB', function () {
  // Base fibre 4.40 dB + 10 fusion splices 1.00 dB; a 3 dB lease prices 8.40 dB, two price 11.40 dB.
  const one = budget.opticalBudget(pon({ thirdParty: [{ provider: 'Zayo', lengthM: 2000, lossDb: 3 }] }), registry);
  close(one.odnLossDb, 8.40, 0.001, 'one 3 dB lease (4.40 + 1.00 + 3.00)');
  close(one.leasedLengthM, 2000, 0.001, 'and its 2 km');
  const two = budget.opticalBudget(pon({ thirdParty: [
    { provider: 'Zayo', lengthM: 2000, lossDb: 3 }, { provider: 'Zayo', lengthM: 2000, lossDb: 3 }
  ] }), registry);
  close(two.odnLossDb, 11.40, 0.001, 'two 3 dB leases (4.40 + 1.00 + 6.00)');
  const leased = two.breakdown.filter(function (row) { return row.kind === 'third-party'; });
  assert.strictEqual(leased.length, 2, 'two leases are two breakdown rows');
  close(leased[0].db + leased[1].db, 6.00, 0.001, 'the leased loss two leases buy');

  const err = throws(function () {
    budget.opticalBudget(pon({ thirdParty: [{ provider: 'Zayo', lengthM: 2000, lossDb: 3, count: 2 }] }), registry);
  }, 'one element of the path', 'a leased segment carrying count 2');
  says(err, 'design.thirdParty[0]', 'the entry');
  says(err, '"count"', 'the key');
});

test('qty and quantity are the same word, whatever their case', function () {
  for (const key of ['qty', 'quantity', 'Count', 'QTY']) {
    const err = throws(function () {
      const entry = { model: 'mechanical' };
      entry[key] = 2;
      budget.opticalBudget(pon({ splices: [entry] }), registry);
    }, 'one element of the path', 'a splice carrying ' + key + ' 2');
    says(err, '"' + key + '"', 'the key as it arrived');
  }
});

test('the bookkeeping a caller carries - vendor, note, a copied bundles - is still ignored', function () {
  // None of these names a number of elements, so they price nothing and refuse nothing: the span
  // budgets exactly as the bare one does (0.11 dB) and the splitter as the bare one does (25.90 dB).
  const span = budget.opticalBudget(pon({
    spans: [{ cable: 'g652d-loose-12', lengthM: 500, vendor: 'ACME', note: 'east side', bundles: 2 }],
    splices: 0
  }), registry);
  close(span.odnLossDb, 0.11, 0.001, 'the span with bookkeeping on it');
  const splitter = budget.opticalBudget(pon({
    splitters: [{ model: 'plc-1x64-sca', vendor: 'ACME', note: 'site 1' }]
  }), registry);
  close(splitter.odnLossDb, 25.90, 0.001, 'the splitter with bookkeeping on it');
});

test('the active budget refuses a span count too, because it walks the same list', function () {
  // 9 km x 0.35 = 3.15 dB of fibre; two entries would be 6.30 dB, one priced as one is 3.15 dB.
  const one = budget.pointToPoint(active({}), registry);
  close(one.odnLossDb, 3.15, 0.001, 'one 9 km run at 1310 nm');
  const err = throws(function () {
    budget.pointToPoint(active({ spans: [{ cable: 'g652d-loose-12', lengthM: 9000, count: 2 }] }), registry);
  }, 'one element of the path', 'an active span carrying count 2');
  says(err, 'design.spans[0]', 'the entry');
});

test('the link refuses a count on a leased segment before it maps the list', function () {
  // The link maps thirdParty to fresh segments, so a count had to be refused there or it vanished
  // one layer above the budget that walks the list.
  const sites = { a: { name: 'A', lat: 51.5, lon: -0.102 }, b: { name: 'B', lat: 51.5, lon: -0.096 } };
  const optics = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };
  const err = throws(function () {
    engine.link.design({ sites: sites, optics: optics,
      thirdParty: [{ provider: 'Zayo', lengthM: 2000, lossDb: 3, count: 2 }] }, registry);
  }, 'one element of the path', 'a link lease carrying count 2');
  says(err, 'thirdParty[0]', 'the entry');
  const ok = engine.link.design({ sites: sites, optics: optics,
    thirdParty: [{ provider: 'Zayo', lengthM: 2000, lossDb: 3, count: 1 }] }, registry);
  assert.strictEqual(ok.thirdParty.totalM, 2000, 'count: 1 is one 2 km lease');
});

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-entry-count-'));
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
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (err) { /* not JSON */ }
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

  const body = {
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-1ge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-96', lengthM: 20000 }],
    splices: 10,
    splitters: [{ model: 'plc-1x64-sca', count: 2 }]
  };
  const refused = await request('POST', '/api/design/budget', body);
  test('the budget API answers a count on an entry with a 400 that names it', function () {
    assert.strictEqual(refused.status, 400, refused.status + ': ' + refused.text.slice(0, 300));
    says({ message: refused.body.error }, 'design.splitters[0]', 'the API refusal');
    says({ message: refused.body.error }, 'one element of the path', 'the API refusal');
  });

  const agreed = await request('POST', '/api/design/budget', Object.assign({}, body, {
    splitters: [{ model: 'plc-1x64-sca', count: 1 }]
  }));
  test('the same API still answers 200 for count: 1', function () {
    assert.strictEqual(agreed.status, 200, agreed.status + ': ' + agreed.text.slice(0, 300));
    close(agreed.body.odnLossDb, 25.90, 0.001, 'count: 1 on one chip');
  });

  const link = await request('POST', '/api/design/link', {
    sites: { a: { name: 'A', lat: 51.5, lon: -0.102 }, b: { name: 'B', lat: 51.5, lon: -0.096 } },
    optics: { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' },
    thirdParty: [{ provider: 'Zayo', lengthM: 2000, lossDb: 3, count: 2 }]
  });
  test('the link API answers a count on a lease with a 400 that names it', function () {
    assert.strictEqual(link.status, 400, link.status + ': ' + link.text.slice(0, 300));
    says({ message: link.body.error }, 'thirdParty[0]', 'the link refusal');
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
