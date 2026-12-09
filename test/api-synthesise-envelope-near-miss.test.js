'use strict';
// A synthesise body whose envelope key is one keystroke from the field the endpoint reads answers
// 200 and does nothing.
//
// POST /api/design/synthesise reads two keys of its own before the design runs: `demand` (its first
// argument) and `applyToProject` (the step after the design). The design's own near-miss guard
// (`engine/design.js` DESIGN_OPTION_FIELDS) covers the design options, and both of these keys are
// deliberately outside it - `demand` is not read as an option and `applyToProject` is the endpoint's
// envelope - so neither was matched by anything. Measured on main at 851d86a, against the real
// server, with a four-house demand and a project id that exists:
//
//   {"applyToproject":"<id>"}   -> 200, ok: true, no `applied`, the project untouched while the
//                                  caller is told the design ran - the write they asked for is the
//                                  one thing the answer does not mention
//   {"demnd":"A,51.5,-0.1\n..."} -> 400 `demand is required: a CSV string or an array of { lat, lon }
//                                  rows` - "required" for a demand the caller did send, one letter
//                                  out, which sends them looking for a missing field instead of a
//                                  misspelt one
//
// That is the defect POST /api/projects was fixed for in gh#755 (`nmae` dropped, the project saved
// under the default name) and PUT in gh#773, at the one door that writes a plant: an applied design
// replaces every span, so a typo'd envelope key that answers 200 is a design the caller believes is
// in their project and is not.
//
// The guard is the same narrow matcher (`engine/design-fields.js` suggestField) and stays narrow: a
// caller's own `notes` still passes, and the correct spellings still design and still apply.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');

const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-synth-envelope-'));
const server = createServer({ dataRoot: dataRoot });
let base = null;

const DEMAND = 'A,51.5,-0.1\nB,51.501,-0.1\nC,51.502,-0.1\nD,51.503,-0.1';
const HEAD_END = { lat: 51.5, lon: -0.101 };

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

  const created = await request('POST', '/api/projects', { name: 'apply here', olt: 'dzs-v5816-cplus-16' });
  const id = created.body && created.body.id;
  const filePath = path.join(dataRoot, 'projects', id + '.json');
  const spansBefore = JSON.parse(fs.readFileSync(filePath, 'utf8')).spans.length;

  // The typo the endpoint could not see: a 200, a design, and no write.
  const typoApply = await request('POST', '/api/design/synthesise', {
    demand: DEMAND, headEnd: HEAD_END, applyToproject: id
  });
  const spansAfterTypo = JSON.parse(fs.readFileSync(filePath, 'utf8')).spans.length;

  // A typo'd `demand` with no correctly spelled key: the cause is the spelling, not a missing field.
  const typoDemand = await request('POST', '/api/design/synthesise', {
    demnd: DEMAND, headEnd: HEAD_END
  });

  // The guard has to stay narrow, and the correct spellings have to keep working.
  const bookkeeping = await request('POST', '/api/design/synthesise', {
    demand: DEMAND, headEnd: HEAD_END, notes: 'pole 14 needs a stay'
  });
  const correct = await request('POST', '/api/design/synthesise', {
    demand: DEMAND, headEnd: HEAD_END, applyToProject: id
  });
  const spansAfterApply = JSON.parse(fs.readFileSync(filePath, 'utf8')).spans.length;

  test('a typo of "applyToProject" is a 400 naming the field and the spelling it meant', function () {
    assert.strictEqual(typoApply.status, 400,
      'a design that was not applied may not answer 200: ' + JSON.stringify(typoApply.body).slice(0, 200));
    const error = typoApply.body && typoApply.body.error ? typoApply.body.error : '';
    assert.ok(error.indexOf('"applyToproject"') !== -1, 'the refusal names the key that arrived: ' + error);
    assert.ok(error.indexOf('did you mean "applyToProject"') !== -1,
      'the refusal names the field that was meant: ' + error);
  });

  test('the refused typo wrote nothing - the project still holds what it held', function () {
    assert.strictEqual(spansAfterTypo, spansBefore,
      'the typo applied a plant anyway: ' + spansAfterTypo + ' spans');
  });

  test('a typo of "demand" is refused by its spelling, not as a missing field', function () {
    assert.strictEqual(typoDemand.status, 400, JSON.stringify(typoDemand.body));
    const error = typoDemand.body && typoDemand.body.error ? typoDemand.body.error : '';
    assert.ok(error.indexOf('"demnd"') !== -1, 'the refusal names the key that arrived: ' + error);
    assert.ok(error.indexOf('did you mean "demand"') !== -1,
      'the refusal names the field that was meant: ' + error);
  });

  test('a caller own key is still ignored, not refused', function () {
    assert.strictEqual(bookkeeping.status, 200,
      'notes is not a typo of anything the endpoint reads: ' + JSON.stringify(bookkeeping.body).slice(0, 200));
  });

  test('the correct spelling still applies the plant', function () {
    assert.strictEqual(correct.status, 200, JSON.stringify(correct.body).slice(0, 200));
    assert.ok(correct.body && correct.body.applied && correct.body.applied.projectId === id,
      'applyToProject replaces the plant and says so: ' + JSON.stringify(correct.body && correct.body.applied));
    assert.ok(spansAfterApply > 0, 'the applied design has spans: ' + spansAfterApply);
  });
}

main().then(function () { server.close(); done(); }).catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  try { server.close(); } catch (e) { /* already closed */ }
  process.exitCode = 1;
  done();
});
