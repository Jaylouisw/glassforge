'use strict';
// An end of a budget design is an object with a model - and a model string is a different shape that
// the engine already reads somewhere else.
//
// `POST /api/design/budget` reads `design.olt` as `{ model }`; auto-design reads the same word as a
// bare model string (`pon: { olt: 'gpon-c-plus-8' }`). A caller who moves from one to the other wrote
// a real catalogue model and was answered `design.olt.model is required` - a field they never wrote,
// for a value that is right there, and the same sentence a body with no OLT at all gets. The budget's
// other entry fields have named the shape since the splitter guard; the two PON ends and the two
// active ends still blamed the missing subfield, so the four are named the same way here.
//
// Absent stays absent: a design with no `olt`, or an `olt` object with no model, still answers the
// sentence docs/API.md quotes verbatim (`design.olt.model is required`), because there the missing
// piece really is the model.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();
const budget = engine.budget;

const PON_MODEL = 'gpon-b-plus-8';
const ONT_MODEL = 'gpon-ont-1ge';
const OPTIC = 'sfp-plus-10g-lr-10km';

function messageOf(fn) {
  try { fn(); } catch (err) { return err.message; }
  return '';
}

test('a bare OLT model string is refused by its shape, naming the value and the field it needs', function () {
  const message = messageOf(function () {
    budget.opticalBudget({ olt: PON_MODEL, ont: { model: ONT_MODEL }, spans: [] }, registry);
  });
  assert.ok(message.indexOf('design.olt') !== -1, 'the refusal names the end: ' + message);
  assert.ok(message.indexOf('"' + PON_MODEL + '"') !== -1, 'it names the model that arrived: ' + message);
  assert.ok(message.indexOf('{ "model": "' + PON_MODEL + '" }') !== -1,
    'and the shape that carries it: ' + message);
  assert.strictEqual(message.indexOf('model is required'), -1,
    'a model that arrived is not a missing model: ' + message);
});

test('a bare ONT model string is refused the same way, at its own end', function () {
  const message = messageOf(function () {
    budget.opticalBudget({ olt: { model: PON_MODEL }, ont: ONT_MODEL, spans: [] }, registry);
  });
  assert.ok(message.indexOf('design.ont') !== -1, message);
  assert.ok(message.indexOf('"' + ONT_MODEL + '"') !== -1, message);
  assert.ok(message.indexOf('{ "model": "' + ONT_MODEL + '" }') !== -1, message);
});

test('a value that is no kind of model is named as it arrived, not as a missing field', function () {
  const message = messageOf(function () {
    budget.opticalBudget({ olt: 42, ont: { model: ONT_MODEL }, spans: [] }, registry);
  });
  assert.ok(message.indexOf('got 42') !== -1, message);
  assert.strictEqual(message.indexOf('model is required'), -1,
    'nothing is missing - the value is the wrong shape: ' + message);
});

// docs/API.md quotes this sentence for a design with no OLT model, and it stays true: the model is
// the missing piece when the object is there without one.
test('an absent OLT still answers the sentence the docs quote', function () {
  const message = messageOf(function () {
    budget.opticalBudget({ ont: { model: ONT_MODEL }, spans: [] }, registry);
  });
  assert.strictEqual(message, 'design.olt.model is required');
});

test('an OLT object with no model still says the model is required', function () {
  const message = messageOf(function () {
    budget.opticalBudget({ olt: {}, ont: { model: ONT_MODEL }, spans: [] }, registry);
  });
  assert.strictEqual(message, 'design.olt.model is required');
});

test('a bare head-end optic string is refused by shape, keeping the end it belongs to', function () {
  const message = messageOf(function () {
    budget.pointToPoint({ headEnd: OPTIC, cpe: { model: OPTIC } }, registry);
  });
  assert.ok(message.indexOf('design.headEnd') !== -1, message);
  assert.ok(message.indexOf('"' + OPTIC + '"') !== -1, message);
  assert.ok(message.indexOf('aggregation end') !== -1,
    'the sentence still says which end it is: ' + message);
  assert.strictEqual(message.indexOf('model is required'), -1, message);
});

test('a bare CPE optic string is refused by shape at the customer end', function () {
  const message = messageOf(function () {
    budget.pointToPoint({ headEnd: { model: OPTIC }, cpe: OPTIC }, registry);
  });
  assert.ok(message.indexOf('design.cpe') !== -1, message);
  assert.ok(message.indexOf('"' + OPTIC + '"') !== -1, message);
  assert.ok(message.indexOf('customer end') !== -1, message);
});

test('a valid pair of objects budgets unchanged', function () {
  const result = budget.pointToPoint({
    headEnd: { model: OPTIC }, cpe: { model: OPTIC }, spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }]
  }, registry);
  assert.strictEqual(result.verdict, 'ok', 'the shape the docs use still budgets');
});

// The endpoint is where the caller meets the sentence, so drive it: the body a reader copies out of
// auto-design's `pon` block answers a 400 that names the model, not a 500 and not a missing field.
test('POST /api/design/budget answers 400 naming the model, not the server', function () {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-end-shape-'));
  const server = createServer({ dataRoot: dataRoot });
  return new Promise(function (resolve, reject) {
    server.listen(0, '127.0.0.1', function () {
      const payload = Buffer.from(JSON.stringify({
        design: { olt: PON_MODEL, ont: { model: ONT_MODEL }, spans: [] }
      }));
      const req = http.request({
        host: '127.0.0.1', port: server.address().port, path: '/api/design/budget', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length }
      }, function (res) {
        const chunks = [];
        res.on('data', function (c) { chunks.push(c); });
        res.on('end', function () {
          let body = null;
          try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (err) { /* not JSON */ }
          server.close();
          try {
            assert.strictEqual(res.statusCode, 400, 'a caller body is a 400');
            assert.ok(body && typeof body.error === 'string', 'the refusal is a sentence');
            assert.ok(body.error.indexOf('"' + PON_MODEL + '"') !== -1,
              'the 400 names the model it was sent: ' + body.error);
            resolve();
          } catch (err) { reject(err); }
        });
      });
      req.on('error', function (err) { server.close(); reject(err); });
      req.write(payload);
      req.end();
    });
  });
});

// ---------------------------------------------------------------------------------------------
// The envelope *around* the design is a shape too.
//
// The endpoint reads the design as `body.design || body`, so a `design` that is present and is not
// an object was handed straight to `opticalBudget`, which reads `design.olt` off a string and
// answers `design.olt.model is required` - a field the caller never wrote, pointing them at an OLT
// inside a design that is not an object at all. Measured on main at 764d1be: `"text"`, `""`, `[]`,
// `0` and `true` under `design` all answered that sentence, the same one a body with no OLT gets.
//
// A design is an object, so anything else is refused by the shape that arrived and says how to
// send it. `null` keeps its meaning - "no design named" - and the body itself is read, exactly as
// `overlengthPct: null` is "not set".

function budgetAnswer(port, body) {
  return new Promise(function (resolve, reject) {
    const payload = Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: port, path: '/api/design/budget', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': payload.length }
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (err) { /* not JSON */ }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

/** Run `fn(port)` against one server on a scratch data root, then close it. */
function withBudgetServer(fn) {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-design-shape-'));
  const server = createServer({ dataRoot: dataRoot });
  return new Promise(function (resolve, reject) {
    server.listen(0, '127.0.0.1', function () {
      const port = server.address().port;
      Promise.resolve().then(function () { return fn(port); }).then(function (value) {
        server.close();
        resolve(value);
      }, function (err) {
        server.close();
        reject(err);
      });
    });
  });
}

test('POST /api/design/budget refuses a design that is a string, naming the shape', function () {
  return withBudgetServer(function (port) {
    return budgetAnswer(port, { design: '{"olt":{"model":"gpon-b-plus-8"}}' }).then(function (res) {
      assert.strictEqual(res.status, 400, 'a caller body is a 400');
      const message = res.body && res.body.error;
      assert.strictEqual(typeof message, 'string', 'the refusal is a sentence');
      assert.ok(message.indexOf('a string') !== -1, 'it names what arrived: ' + message);
      assert.strictEqual(message.indexOf('design.olt.model is required'), -1,
        'a design that is not an object has no olt to be missing: ' + message);
    });
  });
});

// Every non-object is the same mistake, and each is named as the JSON that carried it: an empty
// string is not "a string" in the sentence that tells the caller what they sent, an array is not
// an object with no `olt`, and `0` is not a missing field either.
test('POST /api/design/budget names the shape that arrived for a list, a number, a boolean and an empty string', function () {
  const cases = [
    { design: [], shape: 'an array' },
    { design: 0, shape: 'a number' },
    { design: true, shape: 'a boolean' },
    { design: '', shape: 'an empty string' }
  ];
  return withBudgetServer(function (port) {
    return cases.reduce(function (chain, c) {
      return chain.then(function () {
        return budgetAnswer(port, { design: c.design }).then(function (res) {
          assert.strictEqual(res.status, 400, JSON.stringify(c.design) + ' is a 400');
          const message = res.body && res.body.error;
          assert.ok(typeof message === 'string' && message.indexOf(c.shape) !== -1,
            JSON.stringify(c.design) + ' is refused as ' + c.shape + ': ' + message);
          assert.strictEqual(message.indexOf('design.olt.model is required'), -1,
            'the refusal is about the envelope, not a missing OLT: ' + message);
        });
      });
    }, Promise.resolve());
  });
});

// The engine's two entry points say the same sentence, because a direct caller meets it without
// the endpoint in between - and the sentence a caller can act on names the field, not the function
// it was thrown from (`opticalBudget needs a design object` named code the caller never calls).
test('a design that is a list is refused by its shape at the active entry point too', function () {
  const message = messageOf(function () { budget.pointToPoint([], registry); });
  assert.ok(message.indexOf('must be a JSON object') !== -1, message);
  assert.ok(message.indexOf('an array') !== -1, message);
  assert.ok(message.indexOf('headEnd') !== -1, 'the remedy is the active design: ' + message);
  assert.strictEqual(message.indexOf('needs a design object'), -1,
    'the refusal does not name the engine\'s own function: ' + message);
});

test('a stringified design is shown back elided, so the refusal stays a sentence', function () {
  const design = JSON.stringify({ olt: { model: PON_MODEL }, ont: { model: ONT_MODEL }, spans: [] });
  const message = messageOf(function () { budget.opticalBudget(design, registry); });
  assert.ok(message.indexOf('a string (') !== -1, message);
  assert.ok(message.indexOf('...') !== -1, 'a long design is elided: ' + message);
  assert.ok(message.length < 400, 'the refusal is not the whole design again (' + message.length + ' chars)');
});

// Narrow on purpose: with no `design` key at all the body *is* the design, and a body with no OLT
// still answers the sentence docs/API.md quotes - the missing piece really is the model there.
test('a body with no design key still answers the sentence the docs quote', function () {
  return withBudgetServer(function (port) {
    return budgetAnswer(port, {}).then(function (res) {
      assert.strictEqual(res.status, 400);
      assert.strictEqual(res.body && res.body.error, 'design.olt.model is required');
    });
  });
});

test('design: null still means no design named, so the body is read', function () {
  return withBudgetServer(function (port) {
    return budgetAnswer(port, { design: null }).then(function (res) {
      assert.strictEqual(res.status, 400);
      assert.strictEqual(res.body && res.body.error, 'design.olt.model is required',
        'null is "not set", not a shape); the same reading overlengthPct: null gets');
    });
  });
});

// A knob beside `design` is not a knob the budget reads. The endpoint takes the design under
// `design` or the body itself, and when both are present it reads the design - so a `marginDb` on
// the envelope was silently dropped: measured on this engine, `{ "design": <15 km B+ plant>,
// "marginDb": 40 }` answered `200` with `marginDb: 3` echoed, a reserve of 3 dB where the caller
// asked for 40. That is the near-miss defect one level up: the key is spelled right, so the engine
// never sees it, and the answer looks complete. `margindb` beside the design was dropped the same
// way. The design's own field list is the list the envelope is checked against, because those are
// the keys the caller meant to move one level in.
const ENVELOPE_DESIGN = {
  olt: { model: PON_MODEL }, ont: { model: ONT_MODEL },
  spans: [{ cable: 'g652d-loose-12', lengthM: 15000 }], splitters: [{ model: 'plc-1x8-sca' }]
};

test('a knob beside the design is refused by name, not dropped for the default', function () {
  return withBudgetServer(function (port) {
    return budgetAnswer(port, { design: ENVELOPE_DESIGN, marginDb: 40 }).then(function (res) {
      assert.strictEqual(res.status, 400, 'a dropped reserve is a 400, not a 200: ' +
        JSON.stringify(res.body).slice(0, 200));
      const message = res.body && res.body.error;
      assert.ok(typeof message === 'string' && message.indexOf('"marginDb"') !== -1,
        'the refusal names the field the caller sent: ' + message);
      assert.ok(message.indexOf('inside "design"') !== -1,
        'and says where the budget reads it: ' + message);
      assert.strictEqual(res.body.marginDb, undefined, 'the answer is not a budget on the default');
    });
  });
});

test('a near miss of a design field beside the design is refused with the field it meant', function () {
  return withBudgetServer(function (port) {
    return budgetAnswer(port, { design: ENVELOPE_DESIGN, margindb: 40 }).then(function (res) {
      assert.strictEqual(res.status, 400, JSON.stringify(res.body).slice(0, 200));
      const message = res.body && res.body.error;
      assert.ok(message.indexOf('"margindb"') !== -1, 'the typo is quoted: ' + message);
      assert.ok(message.indexOf('did you mean "marginDb"') !== -1, message);
    });
  });
});

test('the same field inside the design is read, so the refusal names a real move', function () {
  return withBudgetServer(function (port) {
    const design = Object.assign({}, ENVELOPE_DESIGN, { marginDb: 40 });
    return budgetAnswer(port, { design: design }).then(function (res) {
      assert.strictEqual(res.status, 200, JSON.stringify(res.body).slice(0, 200));
      assert.strictEqual(res.body.marginDb, 40, 'the reserve the caller spelled is the one budgeted');
    });
  });
});

test('a near miss of "design" itself is refused as a typo, not as a missing OLT', function () {
  return withBudgetServer(function (port) {
    return budgetAnswer(port, { Design: ENVELOPE_DESIGN }).then(function (res) {
      assert.strictEqual(res.status, 400, JSON.stringify(res.body).slice(0, 200));
      const message = res.body && res.body.error;
      assert.ok(message.indexOf('"Design"') !== -1, 'the key that arrived is quoted: ' + message);
      assert.ok(message.indexOf('"design"') !== -1, 'and the key the budget reads: ' + message);
      assert.strictEqual(message.indexOf('design.olt.model is required'), -1,
        'the OLT is right there, one level up: ' + message);
    });
  });
});

done();
