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

done();
