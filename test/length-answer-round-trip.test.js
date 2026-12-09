'use strict';
// A cable calculation's answer is a valid input (gh#313).
//
// `cableToBuy` answers `{ routeM, overlengthPct, overlengthM, ..., designM, drumM, drums, purchaseM,
// spareM, lines }` and the module promises that answer can be sent back: the rate keys are echoed as
// rates precisely so a re-sent response does not re-price. But the near-miss guard (#24, #25, #27)
// reads every key against the nine options, and `drums` is one edit from `drumM` - so the
// calculation's own figure was refused with a sentence blaming a typo the caller never made, on a
// client re-posting a body the same endpoint had just answered `200` to.
//
// The guard must keep doing its job: an answer is not a typo (it is skipped by the near-miss search)
// and not an option either (a re-sent answer whose figures disagree with what the input prices is
// refused by name, carrying both numbers), while `drumm`, `overlengthpct` and `closure` stay typos.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');
const length = engine.length;
const { createServer } = require('../server/index');

// 1000 m route, 2 splices, 1 closure: 1000 + 3% (30) + 2 x 30 (60) + 20 = 1110 m design,
// bought as one 2000 m drum, 890 m spare.
const OPTS = { routeM: 1000, splices: 2, closures: 1 };
const ANSWER = length.cableToBuy(OPTS);

test('a re-sent answer prices the same cable, figure for figure', function () {
  const again = length.cableToBuy(ANSWER);
  assert.strictEqual(again.designM, 1110);
  assert.strictEqual(again.drums, 1);
  assert.strictEqual(again.purchaseM, 2000);
  assert.strictEqual(again.spareM, 890);
  assert.deepStrictEqual(again, ANSWER, 'the round trip answers the same object, not a re-priced one');
});

test('the drawn-route form echoes its answer the same way', function () {
  // A route is measured, not sent, so the form re-reads `routeM` from the points and takes the rest
  // of the re-sent answer as options - it must not refuse `drums` either.
  const points = [{ lat: 51.5, lon: -0.1 }, { lat: 51.51, lon: -0.1 }];
  const first = length.cableToBuyForRoute(points, { drumM: 0, overlengthPct: 0, splices: 0, closures: 0 });
  const again = length.cableToBuyForRoute(points, first);
  assert.deepStrictEqual(again, first, 'a re-sent route answer prices the same metres');
});

test('a re-sent answer that disagrees is refused, naming the field and both figures', function () {
  // `drums: 5` is one keystroke from `drumM: 5` and the input prices one drum. Skipping it would be
  // the silent drop the guard exists to prevent, so it is refused with both numbers in the sentence.
  const stale = throws(function () { length.cableToBuy(Object.assign({}, OPTS, { drums: 5 })); }, 'drums');
  assert.ok(stale.message.indexOf('5') !== -1, 'the refusal says what the request carried: ' + stale.message);
  assert.ok(/prices 1 drum/.test(stale.message), 'and what the input prices: ' + stale.message);
  // The same answer beside a changed option: `overlengthPct: 10` prices 100 m of overlength, not the
  // 30 m the answer was computed from.
  const moved = throws(function () {
    length.cableToBuy(Object.assign({}, ANSWER, { overlengthPct: 10 }));
  }, 'overlengthM');
  assert.ok(/prices 100 m/.test(moved.message), 'the refused figure is the one this input prices: ' + moved.message);
  assert.ok(/30 m/.test(moved.message), 'and the one the request carried: ' + moved.message);
});

test('an answer key is not a near miss, so the typo guard still reads only the options it reads', function () {
  // The refusal's own tail stays the nine priced options, in order - an answer key is not something
  // the calculation reads, so listing one would be a second lie. The route form's own key follows
  // them (gh#998): 'points' is read, by 'cableToBuyForRoute', and naming it is what makes a
  // singular 'point' a near miss rather than a key the guard has never heard of.
  const refusal = throws(function () { length.cableToBuy({ routeM: 1000, drumm: 500 }); },
    'did you mean "drumM"');
  assert.ok(refusal.message.indexOf('Fields it reads: routeM, overlengthPct, splices, spliceReserveM, ' +
    'closures, closureReserveM, dropReserveM, drumM, minimumPurchaseM') !== -1,
  'the nine priced options lead the list: ' + refusal.message);
  assert.ok(refusal.message.indexOf('drums') === -1,
    'and the list carries no answer key: ' + refusal.message);
  throws(function () { length.cableToBuy({ routeM: 1000, overlengthpct: 10 }); },
    'did you mean "overlengthPct"');
  throws(function () { length.cableToBuy({ routeM: 1000, overlenghtPct: 10 }); },
    'did you mean "overlengthPct"');
  throws(function () { length.cableToBuy({ routeM: 1000, closure: 2 }); },
    'did you mean "closures"');
});

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-roundtrip-'));
const server = createServer({ dataRoot: dataRoot });
let base = null;

function request(method, pathname, body) {
  return new Promise(function (resolve, reject) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request(base + pathname, {
      method: method,
      agent: false,
      headers: Object.assign({}, payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {})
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
  try {
    const first = await request('POST', '/api/design/length', OPTS);
    test('the endpoint answers a body it can be handed back', function () {
      assert.strictEqual(first.status, 200, first.text);
      assert.strictEqual(first.body.designM, 1110);
    });

    const again = await request('POST', '/api/design/length', first.body);
    test('POST /api/design/length accepts its own answer', function () {
      assert.strictEqual(again.status, 200, 'a re-posted answer is refused: ' + again.text);
      assert.strictEqual(again.body.purchaseM, 2000);
      assert.strictEqual(again.body.drums, 1);
    });

    const stale = await request('POST', '/api/design/length', Object.assign({}, first.body, { drums: 5 }));
    test('POST /api/design/length refuses a drums its input does not price', function () {
      assert.strictEqual(stale.status, 400, stale.text);
      assert.ok(/drums/.test(stale.body.error), stale.body.error);
      assert.ok(/prices 1 drum/.test(stale.body.error), stale.body.error);
    });
  } finally {
    // The server is the handle that would keep this process alive after a failed assertion.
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
