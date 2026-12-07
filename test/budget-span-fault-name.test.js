'use strict';
// A budget row about one span names the span the file holds, not an index into the design the
// engine built from it.
//
// `budget.computeOdn` names its own input - `design.spans[0].lengthM must be a non-negative number`
// - which is correct for `POST /api/design/budget`, where the caller really did send a design. The
// project reader (`network.allOntBudgets` -> `budgetRow` -> `designForOnt`) handed that sentence
// straight into the ONT row's `error`, so one project file was described two ways:
//
//   POST /api/projects/<id>/budget  200  "design.spans[0].lengthM must be a non-negative number"
//   GET  /api/projects/<id>/bom     400  "span \"s1\" has no measured length - measure the route..."
//   GET  /api/projects/<id>              derived.errors: ["span \"s1\" has no measured length"]
//
// gh#517 was still open when #514 wrote this file: the length sentence it quotes above is the one
// gh#517 replaced, and after #518 merged the budget row, the BOM, the printed plan and
// `derived.errors` all carry the value that arrived - `span "s1" has measured length "100", which
// is not a number of metres - the quotes are the fault, not a missing route`. The span *name* rule
// this suite exists for is unchanged; only the length wording moved.
//
// `design.spans[0]` is a field of no file the caller has, and it is not the span's id: the caller is
// sent to look for a `design` object that only exists inside the server. That is the rule gh#506
// settled for the length endpoint (name the thing that arrived, not an internal) and gh#470 for
// this endpoint (a budget names the file's fault, not only the ONT's path).
//
// Measured on main at e81f5cf, through the real server, on a hand-written project file (the shape
// the old write gate let through, and what a hand edit of data/projects/*.json still is):
//
//   {"cable":"g652d-loose-12","lengthM":"100"}   design.spans[0].lengthM must be a non-negative number
//   {"lengthM":100}  (no cable)                  design.spans[0].cable is required
//   {"cable":"g652d-loose-12","lengthM":-5}      design.spans[0].lengthM must be a non-negative number
//
// A refusal that is not about a span (`unknown cable model "nope"`, `ont "n2" is not connected to
// the OLT`) keeps its own words: a row is about one span only when the fault is one span's.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const { createServer } = require('../server/index');

const registry = engine.createRegistry();
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-budget-span-name-'));
const projectsDir = path.join(dataRoot, 'projects');
fs.mkdirSync(projectsDir, { recursive: true });

const CREATED = '2026-12-07T00:00:00.000Z';

/** OLT -> ONT, with exactly one span under test. */
function plant(span) {
  return {
    name: 'Span fault',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 }
    ],
    spans: [span]
  };
}

function project(id, span) {
  return Object.assign({
    id: id,
    createdAt: CREATED,
    updatedAt: CREATED,
    history: [],
    version: 1
  }, plant(span));
}

const textSpan = { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: '100' };
const bareSpan = { id: 's1', from: 'n1', to: 'n2', lengthM: 100 };
const negativeSpan = { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: -5 };
const anonSpan = { from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: '100' };

const fixtures = [
  project('budget-span-text-length', textSpan),
  project('budget-span-no-cable', bareSpan),
  project('budget-span-negative', negativeSpan),
  project('budget-span-no-id', anonSpan)
];
for (const fixture of fixtures) {
  fs.writeFileSync(path.join(projectsDir, fixture.id + '.json'), JSON.stringify(fixture, null, 2));
}

/** The one ONT row's `error`, or the whole answer when there is no row. */
function rowError(rows) {
  assert.strictEqual(rows.length, 1, JSON.stringify(rows).slice(0, 300));
  return rows[0].error;
}

test('a text length on a project span is named by the span, in the validator\'s own words', function () {
  // Both surfaces used to expect `span "s1" has no measured length` for the text `"100"` - the
  // pre-gh#517 wording, which told a caller whose file held a number-as-text to measure a route it
  // had measured. gh#517 changed the sentence on purpose: the span is still named by the file's own
  // id (that is #514's point), and the value that arrived is quoted so the quotes are the fault.
  const sentence = 'span "s1" has measured length "100", which is not a number of metres - ' +
    'the quotes are the fault, not a missing route';
  const answer = engine.network.allOntBudgets(plant(textSpan), registry, {});
  assert.strictEqual(rowError(answer), sentence);
  // The same words network.validate uses for that file - one fault, one name, one sentence.
  assert.deepStrictEqual(engine.network.validate(plant(textSpan), registry).errors, [sentence]);
});

test('a span with no cable is named by the span, not by the design index', function () {
  const answer = engine.network.allOntBudgets(plant(bareSpan), registry, {});
  assert.strictEqual(rowError(answer), 'span "s1" has no cable model');
  assert.deepStrictEqual(engine.network.validate(plant(bareSpan), registry).errors,
    ['span "s1" has no cable model']);
});

test('a negative length is the measured-length fault, the sentence the validator gives it', function () {
  // The validator refuses <= 0 with one sentence (a negative length is not a length); the budget
  // says the same rather than quoting "must be a non-negative number" about a span it cannot name.
  // A negative is a direction fault, not a missing route: gh#517 names the number and the reason,
  // where this used to reuse the missing-length sentence.
  const answer = engine.network.allOntBudgets(plant(negativeSpan), registry, {});
  assert.strictEqual(rowError(answer),
    'span "s1" has measured length -5 - a route runs forward from where it starts, so a negative ' +
    'is not a distance in metres');
});

test('a span with no id is named #index, the bill of materials own fallback', function () {
  // The name is the file's own position (#0), never `design.spans[0]`. The quoting around the
  // fallback label now matches the bill of materials, which renders it with `showValue` (gh#517).
  const answer = engine.network.allOntBudgets(plant(anonSpan), registry, {});
  assert.strictEqual(rowError(answer),
    'span "#0" has measured length "100", which is not a number of metres - the quotes are the ' +
    'fault, not a missing route');
});

test('a fault that is not one span\'s keeps its own words', function () {
  const unknown = engine.network.allOntBudgets(
    plant({ id: 's1', from: 'n1', to: 'n2', cable: 'no-such-cable', lengthM: 100 }), registry, {});
  assert.ok(rowError(unknown).indexOf('unknown cable model "no-such-cable"') === 0, rowError(unknown));
  // A path fault is the ONT's, not a span's: an unconnected spare customer still says so.
  const split = plant({ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 });
  split.nodes = split.nodes.concat([{ id: 'n3', type: 'ont', model: 'gpon-ont-4ge', name: 'Spare' }]);
  const spare = engine.network.allOntBudgets(split, registry, {})
    .filter(function (row) { return row.ont === 'n3'; })[0];
  assert.strictEqual(spare.error, 'ont "n3" is not connected to the OLT');
});

// The one sentence the three HTTP surfaces must all carry for the text-length file.
const TEXT_SENTENCE = 'span "s1" has measured length "100", which is not a number of metres - ' +
  'the quotes are the fault, not a missing route';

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
        try { json = JSON.parse(text); } catch (err) { /* the print page is HTML */ }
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

  const budget = await request('POST', '/api/projects/budget-span-text-length/budget', {});
  test('the endpoint still answers the row on a 200, and the row names the span', function () {
    assert.strictEqual(budget.status, 200, budget.status + ': ' + budget.text.slice(0, 200));
    assert.strictEqual(budget.body.budgets[0].error, TEXT_SENTENCE);
  });

  const bom = await request('GET', '/api/projects/budget-span-text-length/bom');
  test('the BOM on the same file names the same span, so the two surfaces agree', function () {
    assert.strictEqual(bom.status, 400, bom.status + ': ' + bom.text.slice(0, 200));
    assert.strictEqual(bom.body.error, TEXT_SENTENCE);
  });

  const print = await request('GET', '/print/project/budget-span-text-length');
  test('the printed plan carries the same span, in the Signal section a crew signs off', function () {
    assert.strictEqual(print.status, 200, print.status + ': ' + print.text.slice(0, 200));
    // escapeHtml renders the quote, and the sentence has to name the span, not design.spans[0].
    // It names the value too: a text `"100"` is quoted, not called a missing route (gh#517).
    assert.ok(print.text.indexOf('span &quot;s1&quot; has measured length &quot;100&quot;') !== -1,
      'the plan does not name the span: ' + print.text.slice(print.text.indexOf('could not be run'), print.text.indexOf('could not be run') + 200));
    assert.ok(print.text.indexOf('design.spans[') === -1, 'the plan still quotes the design index');
  });

  const design = await request('POST', '/api/design/budget',
    { olt: { model: 'gpon-c-plus-8' }, ont: { model: 'gpon-ont-4ge' },
      spans: [{ cable: 'g652d-loose-12', lengthM: '100' }] });
  test('a design body still names its own design.spans[0] - that input really is a design', function () {
    assert.strictEqual(design.status, 400, design.status + ': ' + design.text.slice(0, 200));
    // This sentence used to stop at the field name, so `lengthM: "100"` here and `lengthM: -5` below
    // answered the same words with no figure in them - a caller could not tell a unit slip from a
    // sign slip. Every other reader of the field (the validator, the BOM, the printed plan) quotes
    // the value since gh#517; this endpoint now does too, in its own `design.spans[0]` words.
    assert.strictEqual(design.body.error,
      'design.spans[0].lengthM must be a non-negative number of metres and got "100" - a length sent ' +
      'as text is not a route nobody measured, and a negative length is not a short one');
  });

  const negative = await request('POST', '/api/design/budget',
    { olt: { model: 'gpon-c-plus-8' }, ont: { model: 'gpon-ont-4ge' },
      spans: [{ cable: 'g652d-loose-12', lengthM: -5 }] });
  test('a negative design length answers with its sign, not with the text sentence', function () {
    assert.strictEqual(negative.status, 400, negative.status + ': ' + negative.text.slice(0, 200));
    assert.ok(negative.body.error.indexOf('and got -5') !== -1, negative.body.error);
    assert.ok(negative.body.error.indexOf('as text') !== -1, 'the sign fault still names the reading it replaced');
  });

  const notASpan = await request('POST', '/api/design/budget',
    { olt: { model: 'gpon-c-plus-8' }, ont: { model: 'gpon-ont-4ge' }, spans: [null] });
  test('a list entry that is not a span is named as the entry, not as a cable it never had', function () {
    assert.strictEqual(notASpan.status, 400, notASpan.status + ': ' + notASpan.text.slice(0, 200));
    assert.ok(notASpan.body.error.indexOf('design.spans[0] must be a span object') !== -1, notASpan.body.error);
    assert.ok(notASpan.body.error.indexOf('and got null') !== -1, notASpan.body.error);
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
