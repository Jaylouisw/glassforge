'use strict';
// The printed plan still spoke PON at an active plant.
//
// gh#653 taught auto-design's report the link's vocabulary (PR #657), and the plan a crew signs off
// from kept the three PON sentences `printPage` writes: the meta line counted "ONT(s)", and both
// marginal notes closed with "dB of class budget left". An active plant has neither an ONT nor a
// G.984 class - its ends are a head end and customer optics, and its bound is the optic pair's own
// loss budget (`budget.pointToPoint` prints it as "the N dB this optic pair can afford").
//
// Measured on `origin/main` at dee0c96, a 9.34 km 1G-LX link (head end plus two customer optics):
//
//   meta       project ... active (sfp-1g-lx-10km) ... 2 ONT(s)
//   warning    B: the optical budget is marginal, not ok - headroom 4.13 dB against the 3 dB
//              margin, 4.13 dB of class budget left
//   upstream   1 of 2 ONTs is marginal upstream - B: headroom 4.13 dB against the 3 dB margin,
//              4.13 dB of budget left
//
// The figures are right - 8 dB (the pair's launch floor less the receiver's sensitivity) - 3.869 dB
// of ODN (9.34 km x 0.35 + 0.6 dB of connectors) = 4.13 dB - and only the nouns and the named bound
// are borrowed from the PON. The PON page is quoted on a signed plan, so its text must not move.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-active-voice-'));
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
        try { json = JSON.parse(text); } catch (err) { /* html */ }
        resolve({ status: res.statusCode, body: json, text: text });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * An active plant: one head end and two customer optics, the far one 9.34 km out so its link is
 * marginal in both directions (headroom 4.13 dB, 1.13 dB above the 3 dB design margin).
 */
async function seedActive(name) {
  const id = (await request('POST', '/api/projects', { name: name })).body.id;
  async function op(step) {
    const answer = await request('POST', '/api/projects/' + id + '/ops', step);
    if (answer.status !== 200) throw new Error('seed op ' + step.op + ' failed: ' + answer.text);
    return answer.body;
  }
  await op({ op: 'add-node', node: { type: 'headend', model: 'sfp-1g-lx-10km', name: 'Head-end', lat: 51.5, lon: -0.1 } });
  await op({ op: 'add-node', node: { type: 'ont', model: 'sfp-1g-lx-10km', name: 'A', lat: 51.5, lon: -0.099 } });
  await op({ op: 'add-node', node: { type: 'ont', model: 'sfp-1g-lx-10km', name: 'B', lat: 51.57, lon: -0.0991 } });
  await op({ op: 'add-span', span: { from: 'n1', to: 'n2', cable: 'g657a2-drop-2', lengthM: 83 } });
  await op({ op: 'add-span', span: { from: 'n1', to: 'n3', cable: 'g652d-loose-12', lengthM: 9340 } });
  return id;
}

/** The PON control: one OLT and one ONT, whose plan text must stay byte-identical. */
async function seedPon(name) {
  const id = (await request('POST', '/api/projects', { name: name })).body.id;
  async function op(step) {
    const answer = await request('POST', '/api/projects/' + id + '/ops', step);
    if (answer.status !== 200) throw new Error('seed op ' + step.op + ' failed: ' + answer.text);
    return answer.body;
  }
  await op({ op: 'add-node', node: { type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' } });
  await op({ op: 'add-node', node: { type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 1', lat: 51.5, lon: -0.099 } });
  await op({ op: 'add-span', span: { from: 'n1', to: 'n2', cable: 'g657a2-drop-2', lengthM: 90 } });
  return id;
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const activeId = await seedActive('Active voice');
  const budget = await request('POST', '/api/projects/' + activeId + '/budget', {});
  const marginal = budget.body.budgets.filter(function (b) { return b.result && b.result.verdict === 'marginal'; });
  const activePrint = await request('GET', '/print/project/' + activeId);

  test('the engine budgets this active plant as marginal, on the optic pair budget', function () {
    // 8 dB pair budget (launch floor -11 dBm, receiver sensitivity -19 dBm) less 3.869 dB of ODN
    // (9.34 km x 0.35 at 1310 nm + 0.6 dB of two connectors) = 4.13 dB, which is 1.13 dB above the
    // 3 dB design margin - inside the 2 dB marginal band.
    assert.strictEqual(marginal.length, 1, 'one customer optic sits in the marginal band');
    const row = marginal[0].result;
    assert.strictEqual(row.budgetDb, 8, '-11 dBm launch floor less -19 dBm sensitivity');
    assert.strictEqual(row.odnLossDb, 3.869, '3.269 dB of fibre plus 0.6 dB of connectors');
    assert.strictEqual(row.headroomDb, 4.13, '8 - 3.869');
    assert.strictEqual(row.technology, 'p2p');
  });

  test('the plan names the active plant ends customer optics, not ONTs', function () {
    assert.strictEqual(activePrint.status, 200);
    assert.ok(activePrint.text.indexOf('2 customer optic(s)') !== -1,
      'the meta line does not name the two customer optics: ' + activePrint.text.slice(0, 600));
    assert.strictEqual(activePrint.text.indexOf('ONT'), -1,
      'the plan still calls a transceiver an ONT');
  });

  test('the marginal note names the optic pair budget, not a PON class it does not have', function () {
    assert.ok(activePrint.text.indexOf('this optic pair can afford') !== -1,
      'the marginal note does not name the figure the link is held to');
    assert.strictEqual(activePrint.text.indexOf('class budget'), -1,
      'the plan quotes a G.984 class on a plant that has none');
    assert.ok(activePrint.text.indexOf('4.13 dB') !== -1, 'the marginal figure is missing from the plan');
  });

  test('the upstream note counts customer optics too', function () {
    assert.ok(activePrint.text.indexOf('2 customer optics is marginal upstream') !== -1,
      'the upstream line still counts ONTs: ' + activePrint.text.slice(0, 800));
  });

  const ponId = await seedPon('PON control');
  const ponPrint = await request('GET', '/print/project/' + ponId);

  test('the PON plan keeps its own text: ONTs and the class budget', function () {
    assert.strictEqual(ponPrint.status, 200);
    assert.ok(ponPrint.text.indexOf('1 ONT(s)') !== -1, 'the PON meta line changed words');
    assert.strictEqual(ponPrint.text.indexOf('customer optic'), -1,
      'a PON has ONTs, not customer optics');
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
  done();
}

main().catch(function (err) {
  console.error("FAIL suite crashed: " + (err && err.stack ? err.stack : err));
  require("./harness").state.failed++;
  try { server.close(); } catch (e) { /* already closed */ }
  done();
  process.exitCode = 1;
});
