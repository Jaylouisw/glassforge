'use strict';
// A stored span's `lengthM` is refused in the words the value needs, not in one sentence for four
// different states.
//
// `add-span` has quoted the value that arrived since gh#438 ("got \"300\""), but the three readers
// that run on a *stored* file - network.validate, length.billOfMaterials and the /bom pre-scan in
// server/index.js - all answered "has no measured length" whether the field was absent, null, zero,
// the text "300", -5 or NaN. A caller whose project file held text was told to measure a route they
// had drawn, and never saw that the quotes were the fault. They also disagreed on the wording
// (`span s1` vs `span "s1"`), so the API and the printed plan described one span two ways.
//
// One renderer (`network.showValue`), one sentence per state, shared by all three readers.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// Two nodes and one span of a cable the catalogue has - enough for the validator to reach the
// length check without tripping over an earlier fault.
function plantWith(lengthM) {
  const span = { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12' };
  if (lengthM !== undefined) span.lengthM = lengthM;
  return {
    id: 'p1',
    name: 'Length',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', lat: 0, lon: 0 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-1ge', lat: 0, lon: 0.001 }
    ],
    spans: [span]
  };
}

function validateProblem(lengthM) {
  const result = engine.network.validate(plantWith(lengthM), registry);
  return result.errors.filter(function (e) { return e.indexOf('measured length') !== -1; })[0];
}

function bomProblem(lengthM) {
  try {
    engine.length.billOfMaterials(plantWith(lengthM), registry);
  } catch (err) {
    return err.message;
  }
  return null;
}

// The three states that genuinely mean "not measured": absent, null and 0. One sentence, and it
// says what to do - measure the route, in metres.
[['absent', undefined], ['null', null], ['zero', 0]].forEach(function (pair) {
  test('validate: a ' + pair[0] + ' length is named as a missing measurement, once', function () {
    const problem = validateProblem(pair[1]);
    assert.ok(problem, 'no length problem was reported for ' + pair[0]);
    assert.strictEqual(problem, 'span "s1" has no measured length - measure the route in metres');
  });
  test('billOfMaterials: a ' + pair[0] + ' length is the same sentence, with the span quoted', function () {
    const problem = bomProblem(pair[1]);
    assert.ok(problem, 'no length problem was raised for ' + pair[0]);
    assert.ok(problem.indexOf('span "s1" has no measured length - measure the route in metres') !== -1, problem);
  });
});

test('validate: a length sent as text quotes the text, so the quotes are visible', function () {
  // 300 is a route; "300" is a form that posted its number as text. The second is the fault, and
  // "has no measured length" hides it.
  assert.strictEqual(validateProblem('300'),
    'span "s1" has measured length "300", which is not a number of metres - the quotes are the fault, ' +
    'not a missing route');
});

test('validate: a negative length names the number and why forward-only matters', function () {
  assert.strictEqual(validateProblem(-5),
    'span "s1" has measured length -5 - a route runs forward from where it starts, so a negative is ' +
    'not a distance in metres');
});

test('validate: NaN is refused as not finite, not as not a number', function () {
  assert.strictEqual(validateProblem(NaN),
    'span "s1" has measured length NaN, which is not a finite number of metres - a length the bill ' +
    'of materials cannot price is refused, not rounded');
});

test('validate: an object length renders the shape that arrived, not [object Object]', function () {
  const problem = validateProblem({ m: 300 });
  assert.ok(problem.indexOf('has measured length {"m":300}') !== -1, problem);
});

test('validate and billOfMaterials name the same span the same way', function () {
  // One plant, two readers: the sentence must not change shape between the project page and the
  // printed plan (gh#517 was filed because `span s1` and `span "s1"` disagreed).
  ['300', -5].forEach(function (lengthM) {
    const fromValidate = validateProblem(lengthM);
    const fromBom = bomProblem(lengthM);
    assert.ok(fromValidate, 'validate reported nothing for ' + JSON.stringify(lengthM));
    assert.ok(fromBom, 'billOfMaterials reported nothing for ' + JSON.stringify(lengthM));
    assert.strictEqual(fromBom, fromValidate,
      'the two readers describe ' + JSON.stringify(lengthM) + ' differently: ' +
      fromValidate + ' | ' + fromBom);
  });
});

test('billOfMaterials still refuses - the value is quoted, not accepted', function () {
  // The sentence changed; the refusal did not. A text figure is still no purchase.
  let threw = false;
  try { engine.length.billOfMaterials(plantWith('300'), registry); } catch (err) { threw = true; }
  assert.strictEqual(threw, true, 'a span length of text was priced');
});

done();
