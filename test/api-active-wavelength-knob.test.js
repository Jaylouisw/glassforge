'use strict';
// A budget knob that is present and unusable is the request's mistake, so the project budget
// refuses it once, as a 400 naming the field - not a 200 whose every row repeats the same sentence.
// That guard held for `direction`, `marginDb`, `allowanceDb` and `txDbm` on any plant, and for the
// PON direction/wavelength pair on an OLT root, but the wavelength *value* was only read by
// `assertPonWavelength`, which the server calls for an OLT root alone. An active plant is exempt
// from the PON pair rule (its optic owns the window) - it is not exempt from readability: no optic
// in the catalogue is budgeted at "1550 ", so two ONTs answered two identical `unknown wavelength`
// errors under a 200, and a script that reads the status believed the plant.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');

const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-active-wl-'));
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

async function makeProject(name, plant) {
  const created = await request('POST', '/api/projects', { name: name });
  const id = created.body.id;
  const put = await request('PUT', '/api/projects/' + id, Object.assign({ name: name }, plant));
  assert.strictEqual(put.status, 200, 'fixture did not save: ' + JSON.stringify(put.body));
  return id;
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  // An active plant: one headend, two transceiver customer ends on their own spans.
  const active = {
    nodes: [
      { id: 'h1', type: 'headend', model: 'sfp-1g-lx-10km', lat: 51.5, lon: -0.1 },
      { id: 'c1', type: 'ont', model: 'sfp-1g-lx-10km', lat: 51.51, lon: -0.1 },
      { id: 'c2', type: 'ont', model: 'sfp-1g-lx-10km', lat: 51.52, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'h1', to: 'c1', cable: 'g652d-loose-12', lengthM: 1000 },
      { id: 's2', from: 'h1', to: 'c2', cable: 'g652d-loose-12', lengthM: 1200 }
    ]
  };
  const id = await makeProject('Active estate', active);

  for (const [label, value, shown] of [
    ['an empty cell', '', '""'],
    ['a trailing space', '1550 ', '"1550 "'],
    ['a window the catalogue does not have', '999', '"999"'],
    // A list is not a window. `String([1310])` is "1310", so this used to answer 200 with every row
    // budgeted at the optic's window - the same silent read `marginDb` and `direction` refuse on this
    // very request (gh#750).
    ['a one-element list around the window', [1310], '[1310]'],
    ['an object around the window', { nm: 1310 }, '{"nm":1310}']
  ]) {
    const res = await request('POST', '/api/projects/' + id + '/budget', { wavelength: value });
    test('an unreadable wavelength is a 400 naming the value, once - ' + label, function () {
      assert.strictEqual(res.status, 400, JSON.stringify(res.body));
      assert.ok(res.body && typeof res.body.error === 'string', 'no error sentence');
      assert.ok(res.body.error.indexOf('unknown wavelength ' + shown) !== -1,
        'the refusal must name the value it could not read: ' + res.body.error);
      // The list now carries the O-band pair a BiDi circuit runs on (gh#1041); this line used to
      // read 'expected one of 1310, 1490, 1550' and would have kept passing while the message
      // advertised windows the catalogue had stopped teaching.
      assert.ok(res.body.error.indexOf('expected one of 1270, 1310, 1330, 1490, 1550') !== -1,
        'the refusal must name the windows that exist: ' + res.body.error);
      assert.strictEqual(res.body.budgets, undefined,
        'a refused knob is one sentence, not a row per ONT: ' + JSON.stringify(res.body));
    });
  }

  // The per-optic sentence stays per row: two ONTs may carry different optics, so a legal window
  // that is not this optic's is a fact about that end, not about the request.
  const legalWrongWindow = await request('POST', '/api/projects/' + id + '/budget', { wavelength: '1550' });
  test('a legal window that is not the optic window stays the per-row pointToPoint sentence', function () {
    assert.strictEqual(legalWrongWindow.status, 200, JSON.stringify(legalWrongWindow.body));
    assert.strictEqual(legalWrongWindow.body.budgets.length, 2);
    for (const row of legalWrongWindow.body.budgets) {
      assert.ok(/cannot be budgeted at 1550 nm/.test(row.error || ''), JSON.stringify(row));
    }
  });

  const correct = await request('POST', '/api/projects/' + id + '/budget', { wavelength: '1310' });
  test('the optic window still budgets every ONT', function () {
    assert.strictEqual(correct.status, 200, JSON.stringify(correct.body));
    assert.strictEqual(correct.body.budgets.length, 2);
    for (const row of correct.body.budgets) {
      assert.ok(row.result, 'expected a result: ' + JSON.stringify(row));
      assert.strictEqual(row.result.wavelength, '1310');
    }
  });

  // A project with no root yet is a legitimate work-in-progress. It has no pair rule to break, but
  // an unreadable value is still unreadable.
  const emptyCreated = await request('POST', '/api/projects', { name: 'Not drawn yet' });
  const empty = emptyCreated.body.id;
  const emptyBad = await request('POST', '/api/projects/' + empty + '/budget', { wavelength: '' });
  test('an unreadable wavelength is refused before a root is drawn too', function () {
    assert.strictEqual(emptyBad.status, 400, JSON.stringify(emptyBad.body));
    assert.ok(emptyBad.body.error.indexOf('unknown wavelength ""') !== -1, emptyBad.body.error);
  });

  // The PON pair rule is unchanged: upstream at a downstream wavelength is still one 400.
  const pon = await makeProject('PON estate', {
    olt: 'gpon-b-plus-8',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-1ge', lat: 51.51, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 1000 }]
  });
  const ponPair = await request('POST', '/api/projects/' + pon + '/budget', { direction: 'up', wavelength: '1550' });
  test('the PON direction/wavelength pair is still refused once, on a PON plant', function () {
    assert.strictEqual(ponPair.status, 400, JSON.stringify(ponPair.body));
    assert.ok(ponPair.body.error.indexOf('upstream is budgeted at 1310 nm, not 1550 nm') !== -1,
      ponPair.body.error);
  });

  server.close();
  done();
}

main().catch(function (err) {
  console.error(err && err.stack || err);
  process.exitCode = 1;
  server.close();
});
