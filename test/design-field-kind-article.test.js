'use strict';
// A refusal names the value it got *by its shape*, twice over: `showValue` renders the value and
// `kindOf` names the kind in a bracket. Measured on main at f2a38e0, a body carrying an object said
// both - `got an object (a object)` - because `kindOf` built its article as `'a ' + typeof value` and
// never looked at the vowel, while its own docstring promised `a string`, `a number`, `an object`.
//
// The four sentences below are the public surfaces that reach it (the budget knobs, the cable ladder,
// a ladder entry and a head-end axis), and each one contradicted itself in the same sentence. The
// article is grammar, not optics, but a refusal is read by the caller who is already wrong about one
// thing; "a object" invites them to doubt the rest of the paragraph too.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

/** The bracket clause a refusal ends a value with, or '' when it carries none. */
function bracket(message) {
  const m = /\((a|an) [a-z]+\)/.exec(message);
  return m ? m[0] : '';
}

function refusal(fn) {
  return throws(fn, null, 'the refusal').message;
}

test('an object knob is called an object, not "a object"', function () {
  // `/api/design/budget` hands the body straight to this assertion, so a caller who sent
  // `{"marginDb": {}}` reads the sentence below in the 400.
  const message = refusal(function () { budget.assertDesignKnobs({ marginDb: {} }, 'the PON budget'); });
  assert.strictEqual(bracket(message), '(an object)', message);
  assert.ok(message.indexOf('(a object)') === -1, message);
});

test('an object in a choice field is called an object too', function () {
  // `direction` is read through `assertChoiceField`, the other caller of `kindOf` in this file.
  const message = refusal(function () { budget.assertDesignKnobs({ direction: { up: true } }, 'the PON budget'); });
  assert.strictEqual(bracket(message), '(an object)', message);
});

test('a ladder that is an object is called an object, and the design still says which list it wanted', function () {
  const message = refusal(function () {
    engine.design.synthesise([{ lat: 51.5, lon: -0.1 }],
      { headEnd: { lat: 51.5, lon: -0.1 }, ladder: {} }, registry);
  });
  assert.strictEqual(bracket(message), '(an object)', message);
  assert.ok(message.indexOf('reads "ladder" as a list of cable model names') !== -1, message);
});

test('an object inside the ladder is called an object at its position', function () {
  const message = refusal(function () {
    engine.design.synthesise([{ lat: 51.5, lon: -0.1 }],
      { headEnd: { lat: 51.5, lon: -0.1 }, ladder: [{}] }, registry);
  });
  assert.strictEqual(bracket(message), '(an object)', message);
  assert.ok(message.indexOf('at position 0') !== -1, message);
});

test('a head-end axis that is an object is called an object', function () {
  const message = refusal(function () {
    engine.design.synthesise([{ lat: 51.5, lon: -0.1 }],
      { headEnd: { lat: {}, lon: -0.1 } }, registry);
  });
  assert.strictEqual(bracket(message), '(an object)', message);
});

test('the other shapes keep the article they already had', function () {
  // A fix that swapped every article for "an" would be as wrong as the bug: these three are the
  // shapes whose article was already right, and the suite that pins the refusals reads them.
  assert.strictEqual(bracket(refusal(function () {
    budget.assertDesignKnobs({ marginDb: [] }, 'the PON budget');
  })), '(an array)');
  assert.strictEqual(bracket(refusal(function () {
    budget.assertDesignKnobs({ marginDb: '3' }, 'the PON budget');
  })), '(a string)');
  assert.strictEqual(bracket(refusal(function () {
    budget.assertDesignKnobs({ marginDb: true }, 'the PON budget');
  })), '(a boolean)');
  assert.strictEqual(bracket(refusal(function () {
    budget.assertDesignKnobs({ direction: 1 }, 'the PON budget');
  })), '(a number)');
});

done();
