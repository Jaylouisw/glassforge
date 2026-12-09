'use strict';
// A plant drawn on the canvas has no strand assignment: `add-span` stores { from, to, cable, lengthM }
// and the canvas has no editor for `strands`. The printed plan must not invent a splice plan for it -
// the sheet is a wiring plan, and a row for every fibre of every cable would tell a crew to splice
// strands the design never assigned (gh#70 is the same over-claim on the auto-design side).
//
// docs/API.md says the sheet prints no row for a span that carries no `strands`, and that the page
// answers `No closure or splitter carries assigned strands yet.` where the sheet would be. This
// drives the real `/print/project/:id` page, so that sentence is a fact about the page rather than a
// claim about the engine table underneath it.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-print-unassigned-'));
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
        const buf = Buffer.concat(chunks);
        let json = null;
        try { json = JSON.parse(buf.toString('utf8')); } catch (err) { /* HTML page */ }
        resolve({ status: res.statusCode, body: json, raw: buf });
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

  const project = await request('POST', '/api/projects', { name: 'Unassigned print' });
  const id = project.body.id;
  let state = await request('POST', '/api/projects/' + id + '/ops', {
    op: 'add-node', node: { type: 'olt', model: 'gpon-b-plus-8', name: 'OLT' }
  });
  const olt = state.body.nodes.find(function (n) { return n.type === 'olt'; }).id;
  state = await request('POST', '/api/projects/' + id + '/ops', {
    op: 'add-node', node: { type: 'splitter', model: 'plc-1x8-sca', name: 'SPL-1' }
  });
  const splitter = state.body.nodes.find(function (n) { return n.type === 'splitter'; }).id;
  state = await request('POST', '/api/projects/' + id + '/ops', {
    op: 'add-node', node: { type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 1' }
  });
  const ont = state.body.nodes.find(function (n) { return n.type === 'ont'; }).id;
  // Exactly what the canvas sends: no `strands` key at all.
  await request('POST', '/api/projects/' + id + '/ops', {
    op: 'add-span', span: { from: olt, to: splitter, cable: 'g652d-loose-12', lengthM: 200 }
  });
  await request('POST', '/api/projects/' + id + '/ops', {
    op: 'add-span', span: { from: splitter, to: ont, cable: 'g657a2-drop-1', lengthM: 30 }
  });

  const page = await request('GET', '/print/project/' + id);
  test('a plant with no assigned strands prints the empty schedule, not an invented one', function () {
    assert.strictEqual(page.status, 200);
    const html = page.raw.toString('utf8');
    assert.ok(html.indexOf('Splice schedule') !== -1, 'the section is still on the page');
    // The splitter is on the path and its cables carry 12 and 1 fibre: an invented sheet would
    // print thirteen rows here, ports included.
    assert.ok(html.indexOf('No closure or splitter carries assigned strands yet.') !== -1,
      'the section does not say why it is empty');
    assert.ok(html.indexOf('splitter port P') === -1, 'the sheet invented a splitter port');
    assert.ok(html.indexOf('splitter input') === -1, 'the sheet invented a splitter input splice');
  });

  // The assignment is what puts rows on the sheet: send strand 1 on both spans and the page grows a
  // splitter with an input row and one port, so the empty state above is the absence of a fact, not
  // a page that cannot print one.
  const saved = await request('GET', '/api/projects/' + id);
  const spans = saved.body.spans.map(function (span) {
    return Object.assign({}, span, { strands: [1] });
  });
  const assigned = await request('PUT', '/api/projects/' + id, { spans: spans });
  assert.strictEqual(assigned.status, 200, 'the assigned plant must save: ' +
    JSON.stringify(assigned.body && assigned.body.error));
  const assignedPage = await request('GET', '/print/project/' + id);
  test('the same plant with one strand assigned prints its one input row and one port', function () {
    const html = assignedPage.raw.toString('utf8');
    assert.ok(html.indexOf('No closure or splitter carries assigned strands yet.') === -1);
    assert.ok(html.indexOf('splitter input') !== -1, 'no input row for the assigned strand');
    assert.ok(html.indexOf('splitter port P1') !== -1, 'no P1 for the assigned strand');
    assert.ok(html.indexOf('splitter port P2') === -1, 'a port was invented for an unassigned fibre');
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
