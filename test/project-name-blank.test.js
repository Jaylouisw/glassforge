'use strict';
// A project name of spaces is a name to two doors and no name to the third.
//
// `createProject` defaults an *absent* name and `nameProblem` keeps that (a design candidate has
// no name, a node added from the palette is unnamed until somebody names it). A present name made
// only of whitespace is neither absent nor readable: it is truthy, so it lands in the file, and
// every surface that shows it shows nothing. Measured on main at 9656d92, driving the real server:
//
//   POST /api/projects {"name":"   ","olt":"gpon-b-plus-8"}   201, stored "   "
//   GET  /api/projects                    one row, `"name":"   "` (the picker draws no text)
//   GET  /print/project/<id>              <title>    - plan</title> (a blank title)
//   PUT  /api/projects/<id> {"name":"  "} 200, stored "  "
//   POST /api/projects/<id>/ops {"op":"rename","name":"   "}  "rename needs a name"
//
// The last line is the same value refused - as a field the caller did not send. `rename` has kept
// that rule since #129 ("A name is a string or it is absent"); the create and `PUT` did not apply
// it, and `createProject` falls back to "Untitled project" only for a falsy name, which a run of
// spaces is not.
//
// One rule at the three doors that write the name: a present string has to carry at least one
// non-space character, and the refusal quotes the value. The empty string keeps its readings - a
// create treats it as an untouched field and defaults it, and `rename` calls it no name at all -
// because neither stores a name nobody can see. A *node's* name is a label on a drawing and stays
// outside the rule: a demand list's label column may be a run of spaces, and a blank label on one
// node is not a project the picker cannot identify.
//
// Two values are not "spaces", and they were the same defect one step further in: `null` reads as
// absent to `network.nameProblem` (a create defaults it) and `""` as an untouched field to
// `blankProjectNameProblem`, but a PUT *merge* stores the value it is sent - so `{"name":null}` and
// `{"name":""}` were written as the project's name and the picker drew a row with no text
// (`web/app.js` draws `project.name`, no id fallback). `engine/project.js`'s `mergeNameProblem`
// refuses both at that door; the create still defaults them and `rename` still calls both no name.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, done } = require('./harness');
const { createServer } = require('../server/index');
const engine = require('../engine');

const registry = engine.createRegistry();

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-blank-name-'));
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

// A plant the write gate accepts, so a refusal below is the name and not the plant.
function plantWithName(name) {
  return {
    name: name,
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'H1', lat: 51.504, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g657a2-drop-2', lengthM: 120 }
    ]
  };
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  // Every answer is fetched before a case is registered: the harness scores a case when it is
  // registered, so an `async` body would assert after the summary had already been printed.
  const before = await request('GET', '/api/projects');
  const blank = await request('POST', '/api/projects', { name: '   ', olt: 'gpon-b-plus-8' });
  const afterBlank = await request('GET', '/api/projects');
  const empty = await request('POST', '/api/projects', { name: '', olt: 'gpon-b-plus-8' });
  const named = await request('POST', '/api/projects', { name: 'Barrio Norte', olt: 'gpon-b-plus-8' });
  const putBlank = await request('PUT', '/api/projects/' + named.body.id, { name: '  ' });
  const putAfter = await request('GET', '/api/projects/' + named.body.id);
  const putEmpty = await request('PUT', '/api/projects/' + named.body.id, { name: '' });
  const putAfterEmpty = await request('GET', '/api/projects/' + named.body.id);
  const putNull = await request('PUT', '/api/projects/' + named.body.id, { name: null });
  const putAfterNull = await request('GET', '/api/projects/' + named.body.id);

  test('the validator refuses a project name that has no non-space character', function () {
    // 3 spaces, 0 letters: nothing on the picker row and nothing in the printed plan's title.
    const verdict = engine.network.validate(plantWithName('   '), registry);
    assert.strictEqual(verdict.ok, false, 'a plant named "   " validated clean');
    const namedErrors = verdict.errors.filter(function (e) {
      return e.indexOf('has no non-space character') !== -1;
    });
    assert.strictEqual(namedErrors.length, 1,
      'the refusal does not say what is wrong with the name: ' + JSON.stringify(verdict.errors));
    assert.ok(namedErrors[0].indexOf('"   "') !== -1, 'the refusal quotes the value it read: ' + namedErrors[0]);
  });

  test('a named plant still validates, and a node label of spaces is out of scope', function () {
    const plant = plantWithName('Barrio Norte');
    plant.nodes[1].name = '   ';   // a demand list's label column, not the project's identity
    const verdict = engine.network.validate(plant, registry);
    assert.strictEqual(verdict.ok, true, 'a named plant with a blank node label was refused: ' +
      JSON.stringify(verdict.errors));
  });

  test('POST /api/projects refuses a blank name instead of storing it', function () {
    assert.strictEqual(blank.status, 400,
      'POST with "   " answered ' + blank.status + ' - it stored a project the picker draws with no text');
    const message = blank.body && blank.body.error;
    assert.ok(message, 'the refusal must carry an error sentence');
    assert.ok(message.indexOf('"   "') !== -1, 'the refusal quotes the name it read: ' + message);
    assert.ok(message.indexOf('has no non-space character') !== -1, 'the refusal says what is wrong: ' + message);
    assert.strictEqual(afterBlank.body.projects.length, before.body.projects.length,
      'a create refused for its name wrote a project anyway');
  });

  test('a create from an empty name still defaults, as an untouched field', function () {
    assert.strictEqual(empty.status, 201,
      'POST with an empty name answered ' + empty.status + ' - an empty string reads as no name, ' +
      'which createProject defaults to "Untitled project"');
    assert.strictEqual(empty.body.name, 'Untitled project', 'the default did not reach the project');
  });

  test('PUT refuses a blank name and leaves the stored one alone', function () {
    assert.strictEqual(putBlank.status, 400,
      'PUT { name: "  " } answered ' + putBlank.status + ' - it stored a name nobody can read');
    // PUT answers the validator's envelope (`the design does not validate`) with the sentence in
    // `errors`, the shape docs/API.md gives it; the whole project is what was refused.
    const putErrors = ((putBlank.body || {}).errors || []).join(' ');
    assert.ok(putErrors.indexOf('has no non-space character') !== -1,
      'the refusal names the fault: ' + JSON.stringify(putBlank.body));
    assert.strictEqual(putAfter.body.name, 'Barrio Norte', 'a refused PUT renamed the project anyway');
  });

  // These two used to be out of scope, and the suite pinned them: "PUT still takes the empty string
  // as no name" asserted 200 and the comment claimed "the picker draws the id beside it". The picker
  // draws `project.name` with no id fallback (web/app.js:101), so the empty string - and a `null`,
  // which `network.nameProblem` reads as absent for the create's sake - were stored as a project
  // whose row in the picker has no text. Measured on main at a5d4195 through the real server:
  //
  //   PUT /api/projects/<id> {"name":null}  -> 200, stored `"name":null`, GET /api/projects row `"name":null`
  //   PUT /api/projects/<id> {"name":""}    -> 200, stored `"name":""`,   GET /api/projects row `"name":""`
  //
  // A create may still default both (an untouched form field), and `/ops rename` still refuses both;
  // a merge is the third reading and it stores the value it was sent, so it refuses a name no surface
  // can show, by name, instead of writing it.
  test('PUT refuses the empty string, which it would store as a nameless row', function () {
    assert.strictEqual(putEmpty.status, 400,
      'PUT { name: "" } answered ' + putEmpty.status + ' - a merge stores it and the picker draws ' +
      'project.name with no fallback, so the row has no text');
    const message = (putEmpty.body || {}).error || '';
    assert.ok(message.indexOf('\"\"') !== -1, 'the refusal quotes the value it read: ' + message);
    assert.ok(message.indexOf('has no non-space character') !== -1,
      'the refusal says what is wrong: ' + message);
    assert.strictEqual(putAfterEmpty.body.name, 'Barrio Norte',
      'a PUT refused for an empty name renamed the project anyway');
  });

  test('PUT refuses a null name, which the merge would store as-is', function () {
    assert.strictEqual(putNull.status, 400,
      'PUT { name: null } answered ' + putNull.status + ' - null is "absent" to the validator, and ' +
      'a merge stores it: GET /api/projects drew a row with "name":null and no error');
    const message = (putNull.body || {}).error || '';
    assert.ok(message.indexOf('null') !== -1, 'the refusal quotes the value it read: ' + message);
    assert.ok(message.indexOf('must be a string') !== -1,
      'the refusal says what shape it needs: ' + message);
    assert.strictEqual(putAfterNull.body.name, 'Barrio Norte',
      'a PUT refused for a null name renamed the project anyway');
  });

  test('the engine refuses both values at the merge door, and the create still defaults them', function () {
    // The rule lives beside mergeFieldProblem so the PUT door calls it, not a server-only copy.
    assert.ok(engine.project.mergeNameProblem({ name: null }),
      'the merge accepted a null name');
    assert.ok(engine.project.mergeNameProblem({ name: '' }),
      'the merge accepted an empty name');
    assert.strictEqual(engine.project.mergeNameProblem({ name: 'Barrio Norte' }), null,
      'a real name is refused at the merge');
    assert.strictEqual(engine.project.mergeNameProblem({}), null,
      'a body that omits the name is refused at the merge');
    assert.strictEqual(engine.project.mergeNameProblem({ name: '  ' }), null,
      'the merge door repeats the whitespace rule the validator already runs');
    // A create reads absent, null and "" as an untouched field and defaults it - unchanged.
    assert.strictEqual(engine.project.createProject('', { id: 'p-null-name' }).name, 'Untitled project',
      'a create from an empty name stopped defaulting it');
    assert.strictEqual(engine.project.createProject(null, { id: 'p-null-name-2' }).name, 'Untitled project',
      'a create from a null name stopped defaulting it');
  });

  test('rename names the value it refused, instead of calling a present field missing', function () {
    const project = engine.project.createProject('Site', { id: 'p-blank' });
    const renamed = engine.project.apply(project, { op: 'rename', name: '   ' });
    assert.ok(renamed.error, 'rename to "   " was accepted');
    assert.ok(renamed.error.indexOf('"   "') !== -1,
      'the refusal does not show the caller what they sent: ' + renamed.error);
    assert.ok(renamed.error.indexOf('has no non-space character') !== -1,
      'the refusal does not say what is wrong: ' + renamed.error);
  });

  test('rename still says a name is needed when none was sent', function () {
    const project = engine.project.createProject('Site', { id: 'p-blank-2' });
    const missing = engine.project.apply(project, { op: 'rename' });
    assert.ok(missing.error && missing.error.indexOf('rename needs a name') !== -1,
      'an absent name no longer reads as absent: ' + missing.error);
    const emptyName = engine.project.apply(project, { op: 'rename', name: '' });
    assert.ok(emptyName.error && emptyName.error.indexOf('rename needs a name') !== -1,
      'an empty name no longer reads as absent: ' + emptyName.error);
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
  done();
}

main().catch(function (err) {
  console.error(err && err.stack ? err.stack : err);
  process.exitCode = 1;
  done();
});
