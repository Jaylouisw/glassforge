'use strict';
// The cable choice reads a span's two figures - or names the one it cannot read.
//
// `design.cableForSpan(fibres, lengthM, ladder, registry)` is the one place the drop rule and the
// 12-fibre floor live, and it is an exported engine entry point: `engine/link.js` prices every leg
// through it, the design builders call it from five places, and six suites drive it directly. It
// read neither of its two numbers before pricing a span, so a caller mistake was answered with a
// cable instead of the field:
//
// Measured on main at 9e62bf7, engine.createRegistry(), design.DEFAULT_LADDER:
//   cableForSpan(2, -100)   -> g657a2-drop-2       a negative span is "inside the 300 m drop rule"
//   cableForSpan(2, null)   -> g657a2-drop-2       null <= 300 is true
//   cableForSpan(2, NaN)    -> g652d-loose-12      NaN takes the long branch, priced on the 12-floor
//   cableForSpan(2, "100")  -> g657a2-drop-2       the string is coerced by <=
//   cableForSpan(0, 100)    -> g657a2-drop-1       a span that carries no strands buys a cable
//   cableForSpan(-2, 100)   -> g657a2-drop-1
//   cableForSpan(2.5, 100)  -> g652d-loose-12      half a strand buys twelve fibres
//   cableFor(NaN)           -> g657a2-drop-1
//
// The same shape as gh#831 (an empty ladder answered with a catalogue miss) and gh#1124 (a bare
// model name answered `ladder is not iterable`): an entry point answering a raw JS coercion instead
// of naming the field and the value. The count is refused before `cableFor`'s "largest rung when
// nothing fits" fallback, which is a real answer for a wide span (auto-design splits it into
// `bundles`) and would otherwise read a nonsense count as "nothing fits" and widen it in silence.
// Zero metres stays accepted: a drop that lands on the centreline measures nothing.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const LADDER = engine.design.DEFAULT_LADDER;

function pick(fibres, lengthM, ladder) {
  return engine.design.cableForSpan(fibres, lengthM, ladder || LADDER, registry).model;
}

test('a length that is not a number of metres is refused by name', function () {
  // value, and the characters the refusal has to quote back so the caller can find the cell.
  // A number prints as itself - `NaN` is not the `null` JSON writes for it - and a string keeps
  // its quotes, which is the fault the caller has to see.
  const cases = [
    [-100, '-100'],
    [NaN, 'NaN'],
    [Infinity, 'Infinity'],
    ['100', '"100"'],
    [null, 'null'],
    [true, 'true']
  ];
  for (const pair of cases) {
    const value = pair[0];
    const label = pair[1];
    const err = throws(function () { pick(2, value); }, 'lengthM', 'a length of ' + label);
    // A caller's mistake is a TypeError, so the API answers 400 rather than "internal error".
    assert.ok(err instanceof TypeError, label + ': a caller-caused refusal is a TypeError');
    assert.ok(err.message.indexOf(label) !== -1,
      label + ': the sentence quotes the value it got: ' + err.message);
    // And it is not a cable: the refusal is the whole answer.
    assert.strictEqual(err.message.indexOf('g657a2'), -1,
      label + ': names no cable, because no cable was chosen: ' + err.message);
  }
});

test('a fibre count that is not a positive whole number is refused by name', function () {
  const cases = [
    [0, '0'],
    [-2, '-2'],
    [2.5, '2.5'],
    [NaN, 'NaN'],
    ['2', '"2"']
  ];
  for (const pair of cases) {
    const value = pair[0];
    const label = pair[1];
    const err = throws(function () { pick(value, 100); }, 'fibre', 'a fibre count of ' + label);
    assert.ok(err instanceof TypeError, label + ': a caller-caused refusal is a TypeError');
    assert.ok(err.message.indexOf('positive whole number') !== -1,
      label + ': says what a count is: ' + err.message);
  }
});

test('cableFor refuses the count too, because it is an entry point of its own', function () {
  // `link.js` and the design builders are one caller; an embedder reaching `cableFor` directly is
  // the other, and it is the function the fallback lives in - so the count is read here as well.
  for (const value of [0, 2.5, NaN]) {
    throws(function () { engine.design.cableFor(value, LADDER, registry); }, 'fibre',
      'cableFor(' + String(value) + ')');
  }
});

test('the valid choices are unchanged, to the model', function () {
  // 50 m one fibre: a drop rung of one. 100 m two fibres: the 2-fibre drop. 300 m is still a drop
  // (the rule is "at most 300"), 301 m is not and takes the 12-fibre floor; 1200 m at 32 fibres takes
  // the smallest distribution rung that carries them, and 200 fibres still answer the largest rung
  // because auto-design splits that span into `bundles` rather than refusing it.
  assert.strictEqual(pick(1, 50), 'g657a2-drop-1', 'one fibre at 50 m');
  assert.strictEqual(pick(2, 100), 'g657a2-drop-2', 'two fibres at 100 m');
  assert.strictEqual(pick(2, 300), 'g657a2-drop-2', '300 m is at the drop limit, inclusively');
  assert.strictEqual(pick(2, 301), 'g652d-loose-12', '301 m takes the 12-fibre floor');
  assert.strictEqual(pick(32, 1200), 'g652d-loose-48', 'the smallest rung carrying 32 fibres');
  assert.strictEqual(pick(200, 1200), 'g652d-loose-144', 'a width no rung carries still answers the largest');
});

test('zero metres is a measured nothing, not a fault', function () {
  // A drop whose property sits on the centreline measures 0 m; the span model refuses it at the BOM
  // (`network.measuredLengthProblem`), and this reader is not the place to make that call.
  assert.strictEqual(pick(2, 0), 'g657a2-drop-2', 'a 0 m span is still a drop');
});

done();
