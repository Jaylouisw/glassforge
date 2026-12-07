"use strict";
// A span's `purpose` is read by exact string, and until this suite nothing said so.
//
// `network.orderSplitterCables` matches `splitter-tail` to know a 1 m tail into a splitter site is
// that splitter's input (gh#303), and `design.runsOf` matches `drop` to report the span that feeds
// one ONT. Both compare the whole string, so `Splitter-Tail`, `splitter tail` or `distrubtion` is
// not a label either reader uses - it is a span with no purpose, and the word only appears on the
// drawing. `add-span` refuses a purpose that is not a *word* (a number, an object, whitespace), but
// a well-formed word outside the vocabulary was stored by every writer, validated clean, and read
// as "not a splitter tail" and "not a drop".
//
// GLOSSARY.md defines the vocabulary (feeder, distribution, drop, splitter-tail, tree, home-run,
// link), and the repo's rule is that where the doc and the code disagree the code is the truth - so
// the code now names the divergence: a warning naming the span, the value and the words it reads,
// riding the same `warnings` a 200 already carries. It is a warning rather than an error because a
// word nobody defined is a question about the drawing, and a project a tool wrote with its own label
// has to keep opening.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;

function plantWithPurpose(purpose) {
  const span = { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 500, strands: [1] };
  if (purpose !== undefined) span.purpose = purpose;
  return {
    name: 'purpose probe',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', lat: 0, lon: 0 },
      { id: 'n2', type: 'closure', model: 'fch32-compact-hub', lat: 0.001, lon: 0 },
      { id: 'h1', type: 'ont', model: 'gpon-ont-1ge', lat: 0.002, lon: 0 },
      { id: 'h2', type: 'ont', model: 'gpon-ont-1ge', lat: 0.0021, lon: 0.001 }
    ],
    spans: [
      span,
      { id: 's2', from: 'n2', to: 'h1', cable: 'g657a2-drop-1', lengthM: 30, strands: [1] },
      { id: 's3', from: 'n2', to: 'h2', cable: 'g657a2-drop-1', lengthM: 30, strands: [1] }
    ]
  };
}

function warningsFor(purpose) {
  const result = network.validate(plantWithPurpose(purpose), registry);
  return { ok: result.ok, errors: result.errors, warnings: result.warnings };
}

test('the base plant is clean, so a warning below is the purpose and nothing else', function () {
  const base = warningsFor(undefined);
  assert.strictEqual(base.ok, true, JSON.stringify(base.errors));
  assert.deepEqual(base.warnings, [], 'the fixture already warns about something else');
});

test('every word GLOSSARY.md defines is read without a warning', function () {
  // One list, one reading: the engine's vocabulary is the doc's, and each word must pass silently.
  assert.deepEqual(network.SPAN_PURPOSES,
    ['feeder', 'distribution', 'drop', 'splitter-tail', 'tree', 'home-run', 'link'],
    'the vocabulary drifted from GLOSSARY.md');
  for (const word of network.SPAN_PURPOSES) {
    const seen = warningsFor(word);
    assert.strictEqual(seen.ok, true, word + ': ' + JSON.stringify(seen.errors));
    assert.deepEqual(seen.warnings, [], word + ' was reported: ' + JSON.stringify(seen.warnings));
  }
});

test('a word one letter out is reported, and names the span, the value and the words it could be', function () {
  const seen = warningsFor('distrubtion');
  assert.strictEqual(seen.ok, true, 'a purpose is a label, not a contradiction in the plant');
  assert.strictEqual(seen.warnings.length, 1, JSON.stringify(seen.warnings));
  const sentence = seen.warnings[0];
  assert.ok(sentence.indexOf('span "s1"') !== -1, 'the warning must name the span: ' + sentence);
  assert.ok(sentence.indexOf('"distrubtion"') !== -1, 'the warning must quote the value: ' + sentence);
  // Both readers are named, because each one is what the typo costs.
  assert.ok(sentence.indexOf('splitter-tail') !== -1, 'the splice sheet reads one word: ' + sentence);
  assert.ok(sentence.indexOf('drop') !== -1, 'the run table reads one word: ' + sentence);
  for (const word of network.SPAN_PURPOSES) {
    assert.ok(sentence.indexOf(word) !== -1, 'the remedy must offer "' + word + '": ' + sentence);
  }
});

test('a padded word is reported, because the readers match the whole string and it would not match', function () {
  // `add-span` trims, so a padded value comes from `PUT` or a hand-edited file; the readers compare
  // `=== 'drop'`, so a padded value is a span with no purpose however obviously it was meant.
  const seen = warningsFor(' drop ');
  assert.strictEqual(seen.warnings.length, 1, 'the padding stops it matching, so it must be reported');
  assert.ok(seen.warnings[0].indexOf('" drop "') !== -1,
    'the spaces have to be visible in the sentence: ' + seen.warnings[0]);
});

test('a purpose that is not a word at all is reported as the shape it is', function () {
  const seen = warningsFor(42);
  assert.strictEqual(seen.warnings.length, 1, JSON.stringify(seen.warnings));
  assert.ok(seen.warnings[0].indexOf('42') !== -1, seen.warnings[0]);
  assert.ok(seen.warnings[0].indexOf('"42"') === -1,
    'a number must not be quoted as text: ' + seen.warnings[0]);
});

test('an absent or null purpose is "not said yet", not a fault', function () {
  assert.deepEqual(warningsFor(undefined).warnings, [], 'an absent purpose warned');
  assert.deepEqual(warningsFor(null).warnings, [], 'a null purpose warned');
});

test('the warning does not stop the project opening: the gate still answers ok', function () {
  // `project.check` adds its own "project has no id yet" warning for a fixture that is not a saved
  // project, so the count is not the assertion - the plant opening, and the purpose sentence being
  // one of the warnings it carries, is.
  const checked = engine.project.check(plantWithPurpose('home_run'), registry);
  assert.strictEqual(checked.ok, true, 'a warning must not become a refusal: ' + JSON.stringify(checked.errors));
  assert.ok(checked.warnings.some(function (w) { return w.indexOf('span "s1"') === 0; }),
    'the purpose warning did not reach the gate: ' + JSON.stringify(checked.warnings));
});

done();
