'use strict';
// A span's `feedsOnts` / `feedsSplitters` is a count, and the write gate must hold it to that.
//
// The two fields are the designer's own run-table annotations: `engine/design.js` writes
// `feedsOnts: 1` on a drop, `0` on a splitter tail, `edge.terminals` on a distribution span and
// `null` on a feeder, and `docs/AUTO-DESIGN.md` describes them as counts. They are on
// `network.SPAN_FIELDS` because `PUT` stores a span body whole and `add-span` keeps them, so a
// designed span can be re-added unchanged - but they were the only two span fields with no
// predicate: every other one has a rule (`bundles` -> `bundlesCountProblem`, `strands` ->
// `strandsListProblem`, `dropReserveM` -> `reserveProblem`, `splices`/`closures` -> `isSpanCount`,
// `lengthM`, `route`, `purpose`).
//
// Measured in this worktree on main at cf82e24, through `engine.project.check` and `apply`:
//
//   validate { spans: [{ ..., feedsOnts: "many", feedsSplitters: -3 }] } -> ok, errors []
//   apply    { op: 'add-span', span: { ..., feedsOnts: 'many' } }         -> 200, stored 'many'
//
// and the reader that consumes the field reads it with `||`: `design.js` writes the summary's
// `feedsOnts` as `span.feedsOnts || (span.purpose === 'drop' ? 1 : null)`, so `"many"` is carried
// into a summary as the string it is. A setting the plant cannot hold is the shape `dropReserveM`
// was fixed for (a `-5` was stored with a 200 and every `/bom` answered 500).
//
// Shape only: whether a declared count must agree with the strands/ONTs under the span is a model
// question (SPEC section 5), and gh#1112 keeps it out of scope.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();

/** A plant whose one span carries the given `feedsOnts` / `feedsSplitters`. */
function plantWithFeeds(feedsOnts, feedsSplitters) {
  const span = { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 };
  if (feedsOnts !== undefined) span.feedsOnts = feedsOnts;
  if (feedsSplitters !== undefined) span.feedsSplitters = feedsSplitters;
  return {
    name: 'feeds probe',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8' },
      { id: 'n2', type: 'closure', model: 'nap-8' }
    ],
    spans: [span]
  };
}

test('a feedsOnts that is not a count is refused, naming the span, the field and the value', function () {
  const check = engine.network.validate(plantWithFeeds('many'), registry);
  assert.strictEqual(check.ok, false, 'a text feedsOnts passed the write gate');
  const named = check.errors.filter(function (e) { return e.indexOf('feedsOnts') !== -1; });
  assert.strictEqual(named.length, 1, 'one sentence, once: ' + JSON.stringify(check.errors));
  assert.ok(named[0].indexOf('"s1"') !== -1, 'the span is named: ' + named[0]);
  // `showValue` renders text quoted, as every other span-field refusal here does: "many", not many.
  assert.ok(named[0].indexOf('"many"') !== -1, 'the value that arrived is quoted back: ' + named[0]);
  assert.ok(/null/.test(named[0]), 'the sentence says null is the "not recorded" spelling: ' + named[0]);
});

test('a negative or fractional feedsSplitters is refused, and so is a count sent as text', function () {
  assert.strictEqual(engine.network.validate(plantWithFeeds(undefined, -3), registry).ok, false,
    'a negative feedsSplitters passed the write gate');
  assert.strictEqual(engine.network.validate(plantWithFeeds(undefined, 1.5), registry).ok, false,
    'a fractional feedsSplitters passed the write gate');
  // `"3"` is the count 3 in a body a form stringified; every other count here refuses text rather
  // than coercing it (`bundles`, `splices`, `closures`), so this field reads the same way.
  assert.strictEqual(engine.network.validate(plantWithFeeds('3'), registry).ok, false,
    'a feedsOnts sent as text passed the write gate');
});

test('a whole count, zero, null and an absent field are readable - the field is optional', function () {
  // The designer writes all four shapes itself: 0 on a splitter tail, a positive count on a drop or
  // a distribution span, null on a feeder, and the field at all only on spans it annotated.
  assert.deepStrictEqual(engine.network.validate(plantWithFeeds(1, 0), registry).errors, []);
  assert.deepStrictEqual(engine.network.validate(plantWithFeeds(0, 3), registry).errors, []);
  assert.deepStrictEqual(engine.network.validate(plantWithFeeds(null, null), registry).errors, []);
  assert.deepStrictEqual(engine.network.validate(plantWithFeeds(undefined, undefined), registry).errors, []);
});

test('add-span refuses the same values at the door, and stores the readable ones unchanged', function () {
  const project = engine.project.createProject('feeds ops', { id: 'p-feeds' });
  const olt = engine.project.apply(project, { op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-b-plus-8' } });
  assert.ok(!olt.error, olt.error);
  const closure = engine.project.apply(olt.project, { op: 'add-node', node: { id: 'n2', type: 'closure', model: 'nap-8' } });
  assert.ok(!closure.error, closure.error);

  const text = engine.project.apply(closure.project, {
    op: 'add-span',
    span: { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, feedsOnts: 'many' }
  });
  assert.ok(text.error, 'add-span stored a text feedsOnts');
  assert.ok(text.error.indexOf('feedsOnts') !== -1, 'the door names the field: ' + text.error);

  const negative = engine.project.apply(closure.project, {
    op: 'add-span',
    span: { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, feedsSplitters: -3 }
  });
  assert.ok(negative.error, 'add-span stored a negative feedsSplitters');
  assert.ok(negative.error.indexOf('feedsSplitters') !== -1, negative.error);

  const ok = engine.project.apply(closure.project, {
    op: 'add-span',
    span: { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, feedsOnts: 0, feedsSplitters: null }
  });
  assert.ok(!ok.error, 'add-span refused a count the designer writes: ' + ok.error);
  assert.strictEqual(ok.project.spans[0].feedsOnts, 0, 'a stated 0 was dropped or changed');
  assert.strictEqual(ok.project.spans[0].feedsSplitters, null, 'a stated null was dropped or changed');
});

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-span-feeds-'));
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
  const created = await request('POST', '/api/projects', { name: 'span feeds' });
  assert.strictEqual(created.status, 201, created.text);

  const bad = plantWithFeeds('many', -3);
  const put = await request('PUT', '/api/projects/' + created.body.id, bad);
  test('PUT refuses the spans with the gate sentences, so the write and the page agree', function () {
    assert.strictEqual(put.status, 400, 'a plant with a text feedsOnts was saved: ' + put.text);
    const errors = (put.body && put.body.errors) || [];
    assert.ok(errors.some(function (e) { return e.indexOf('feedsOnts') !== -1; }),
      'the 400 names feedsOnts: ' + put.text);
    assert.ok(errors.some(function (e) { return e.indexOf('feedsSplitters') !== -1; }),
      'the 400 names feedsSplitters: ' + put.text);
  });

  // Seed the two nodes the span joins: the refused PUT above left the project as the create made
  // it, and the op checks the ends before it reads the counts, so an unseeded project would be
  // refused for an unknown node and prove nothing about the field under test.
  await request('POST', '/api/projects/' + created.body.id + '/ops',
    { op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-b-plus-8' } });
  await request('POST', '/api/projects/' + created.body.id + '/ops',
    { op: 'add-node', node: { id: 'n2', type: 'closure', model: 'nap-8' } });

  const ops = await request('POST', '/api/projects/' + created.body.id + '/ops', {
    op: 'add-span',
    span: { from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, feedsOnts: 'many' }
  });
  test('/ops refuses the span by the field the caller set, not as an unknown node or a bad length', function () {
    assert.strictEqual(ops.status, 400, ops.text);
    const message = (ops.body && ops.body.error) || '';
    assert.ok(message.indexOf('feedsOnts') !== -1, 'the refusal names feedsOnts: ' + ops.text);
  });

  const good = plantWithFeeds(0, 3);
  const putGood = await request('PUT', '/api/projects/' + created.body.id, good);
  test('a plant the designer writes validates and saves', function () {
    assert.strictEqual(putGood.status, 200, putGood.text);
    const stored = (putGood.body && putGood.body.spans) || [];
    const span = stored.filter(function (s) { return s.id === 's1'; })[0] || {};
    assert.strictEqual(span.feedsOnts, 0, 'a stated 0 was not stored: ' + putGood.text);
    assert.strictEqual(span.feedsSplitters, 3, 'a stated 3 was not stored: ' + putGood.text);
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
