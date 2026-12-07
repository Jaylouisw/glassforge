'use strict';
// A span field refusal must render the value the caller sent in the form they sent it.
//
// add-span refused a bad count with a quoted String(value), so the number 2.5 and the string
// "2.5" answered the same sentence - a caller whose JSON held a number was told got "2.5", which
// reads as a string they never wrote, and a caller who sent text could not tell that the quotes
// were the fault. span.lengthM named no value at all: 0, null, "300" and a missing key were one
// sentence, and the commonest mistake - a form that sends "300" as text - was told the number
// "must be a positive number of metres", which is true of the text only because it is not a
// number, not because 300 m is wrong. engine/network.js validates the same three fields on a
// stored plant or a PUT body, with the same quoted rendering; the two writers of one rule have to
// agree, or a value refused at the edit changes shape when the same value is read from a file.
//
// showValue already renders a value as the JSON that carried it ("51.5" is text, 51.5 is a
// number, 0 is a number, null is null) and coordinateProblem has used it for lat/lon since the
// placement rule landed. These fields now use the same renderer, and a value that is absent is
// named as required rather than rendered as undefined.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const NOW = '2026-01-01T00:00:00.000Z';

function plant() {
  let project = engine.project.createProject('Span fields', { id: 'pspan', now: NOW });
  project = engine.project.apply(project, { op: 'add-node', node: { type: 'olt', model: 'gpon-b-plus-8' } }, { now: NOW }).project;
  project = engine.project.apply(project, { op: 'add-node', node: { type: 'ont', model: 'gpon-ont-1ge' } }, { now: NOW }).project;
  return project;
}

function addSpan(span) {
  return engine.project.apply(plant(), { op: 'add-span', span: span }, { now: NOW });
}

function refused(applied) {
  assert.ok(applied.error, 'the edit was accepted: ' + JSON.stringify(applied.project && applied.project.spans));
  return applied.error;
}

test('a length sent as text is quoted back as the text it was', function () {
  // "300" is the shape a form posts; 300 is the shape a script posts. They are different
  // mistakes only if the refusal can show which one arrived.
  const error = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: '300' }));
  assert.ok(error.indexOf('got "300"') !== -1, error);
});

test('a length that is a number is shown as a number, not as a quoted string', function () {
  const zero = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 0 }));
  assert.ok(zero.indexOf('got 0') !== -1, zero);
  assert.strictEqual(zero.indexOf('got "0"'), -1, 'the number 0 was rendered as the string "0": ' + zero);
  const negative = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: -5 }));
  assert.ok(negative.indexOf('got -5') !== -1, negative);
  assert.strictEqual(negative.indexOf('got "-5"'), -1, negative);
});

test('a span with no length is told the field is required, not that a non-number is not a length', function () {
  const error = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12' }));
  assert.ok(error.indexOf('span.lengthM is required') !== -1, error);
});

test('a fractional bundle count is shown bare, and a text one in quotes', function () {
  const fraction = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, bundles: 1.5 }));
  assert.ok(fraction.indexOf('got 1.5') !== -1, fraction);
  assert.strictEqual(fraction.indexOf('got "1.5"'), -1, fraction);
  const text = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, bundles: '2' }));
  assert.ok(text.indexOf('got "2"') !== -1, text);
});

test('a splice count is rendered by what arrived, text or number', function () {
  const text = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, splices: 'two' }));
  assert.ok(text.indexOf('got "two"') !== -1, text);
  const negative = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, splices: -1 }));
  assert.ok(negative.indexOf('got -1') !== -1, negative);
  assert.strictEqual(negative.indexOf('got "-1"'), -1, negative);
});

test('an additional reserve that is text is shown as text, and one that is negative as a number', function () {
  const text = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, dropReserveM: '5' }));
  assert.ok(text.indexOf('got "5"') !== -1, text);
  const negative = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, dropReserveM: -5 }));
  assert.ok(negative.indexOf('got -5') !== -1, negative);
  assert.strictEqual(negative.indexOf('got "-5"'), -1, negative);
});

test('a purpose that is not a word shows a number as a number and whitespace as the text it is', function () {
  const number = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, purpose: 12 }));
  assert.ok(number.indexOf('got 12') !== -1, number);
  assert.strictEqual(number.indexOf('got "12"'), -1, number);
  const blank = refused(addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, purpose: '  ' }));
  assert.ok(blank.indexOf('got "  "') !== -1, blank);
});

test('a refused span field leaves the plant with no span', function () {
  const applied = addSpan({ from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: '300' });
  assert.ok(applied.error, 'the text length was stored');
  assert.strictEqual(applied.project, undefined, 'a refused edit returned a project');
});

// ------------------------------------------------------------------ the validator's own sentences
// The same three counts, read from a stored project or a PUT body, where the file may hold either
// a number or text. The validator used String(value) in a quoted template, so splices: 1.5 and
// splices: "1.5" were the same sentence and a stored 2 was reported as "2".

function validateSpan(patch) {
  const project = plant();
  project.spans = [Object.assign({
    id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100
  }, patch)];
  return engine.network.validate(project, registry).errors;
}

function named(errors, needle) {
  const hit = errors.filter(function (e) { return e.indexOf(needle) !== -1; })[0];
  assert.ok(hit, 'no error named "' + needle + '": ' + JSON.stringify(errors));
  return hit;
}

test('the validator shows a stored text count in quotes and a stored number bare', function () {
  const text = named(validateSpan({ splices: '2' }), 'invalid splices count');
  assert.ok(text.indexOf('"2"') !== -1, text);
  const number = named(validateSpan({ splices: 1.5 }), 'invalid splices count');
  assert.ok(number.indexOf('1.5') !== -1, number);
  assert.strictEqual(number.indexOf('"1.5"'), -1, number);
});

test('the validator renders bundles and an additional reserve by what the file holds', function () {
  const bundles = named(validateSpan({ bundles: 1.5 }), 'invalid bundles count');
  assert.ok(bundles.indexOf('1.5') !== -1 && bundles.indexOf('"1.5"') === -1, bundles);
  const reserve = named(validateSpan({ dropReserveM: -5 }), 'invalid additional reserve');
  assert.ok(reserve.indexOf('-5') !== -1 && reserve.indexOf('"-5"') === -1, reserve);
  const reserveText = named(validateSpan({ dropReserveM: 'five' }), 'invalid additional reserve');
  assert.ok(reserveText.indexOf('"five"') !== -1, reserveText);
});


// ------------------------------------------------------------------ a stored length, on the readers that see it
// `add-span` quoted `lengthM` above, but the three readers that run on a *stored* file - `validate`,
// `length.billOfMaterials` and `/bom`'s pre-scan - called every bad length "no measured length"
// (gh#517). A form that saved "300" was then told to measure a route it had drawn, and -5 was told
// the field was missing. One helper, one sentence, for all three.

test('the validator quotes a stored text length instead of calling the route missing', function () {
  const text = named(validateSpan({ lengthM: '300' }), 'has measured length');
  assert.ok(text.indexOf('"300"') !== -1, text);
  assert.strictEqual(text.indexOf('has no measured length'), -1, text);
});

test('the validator shows a stored negative length bare, and does not quote a number', function () {
  const negative = named(validateSpan({ lengthM: -5 }), 'has measured length');
  assert.ok(negative.indexOf('-5') !== -1, negative);
  assert.strictEqual(negative.indexOf('"-5"'), -1, negative);
});

test('the validator still calls an absent, null or zero length missing, with no value rendered', function () {
  // 300 m x 0.22 = 66 m is not the point here; the point is that these three states ARE the
  // missing field, so the sentence names the remedy rather than a value nobody sent.
  [undefined, null, 0].forEach(function (value) {
    const error = named(validateSpan({ lengthM: value }), 'has no measured length');
    assert.strictEqual(error.indexOf('has measured length'), -1, error);
    assert.ok(error.indexOf('measure the route in metres') !== -1, error);
  });
});

function bomError(patch) {
  const project = plant();
  project.spans = [Object.assign({
    id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100
  }, patch)];
  let error = null;
  try { engine.length.billOfMaterials(project, registry, {}); } catch (err) { error = err; }
  assert.ok(error, 'the BOM priced a span it should have refused: ' + JSON.stringify(patch));
  return error.message;
}

test('the BOM quotes a text length as text - the quotes are the fault, not a missing route', function () {
  const error = bomError({ lengthM: '300' });
  assert.ok(error.indexOf('"300"') !== -1, error);
  assert.strictEqual(error.indexOf('has no measured length'), -1, error);
});

test('the BOM shows a negative length bare, and a non-finite one as the number it is', function () {
  const negative = bomError({ lengthM: -5 });
  assert.ok(negative.indexOf('-5') !== -1 && negative.indexOf('"-5"') === -1, negative);
  const infinite = bomError({ lengthM: Infinity });
  assert.ok(infinite.indexOf('Infinity') !== -1, infinite);
});

test('a span with no id is named by its index in the BOM sentence', function () {
  const error = bomError({ id: undefined, lengthM: '300' });
  assert.ok(error.indexOf('span "#0"') !== -1, error);
});

done();
