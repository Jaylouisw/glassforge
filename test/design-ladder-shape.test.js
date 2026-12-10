'use strict';
// A ladder of the wrong shape is refused by name, at every span length, in one voice.
//
// `cableFor` grew the "empty or absent" sentence in gh#831, but the guard lives below the branch that
// chooses it: `cableForSpan` sends a span of 300 m or less through `cableForDistribution` to
// `cableFor`, and iterates the ladder itself above 300 m. So the same two bad ladders were answered
// three different ways, measured on main at 7751214:
//
//   cableForSpan(2, 100, undefined, reg)        "the cable ladder is empty or absent - ..."
//   cableForSpan(2, 301, undefined, reg)        TypeError: ladder is not iterable
//   cableForSpan(2, 301, null, reg)             TypeError: ladder is not iterable
//   cableForSpan(2, 100, 'g652d-loose-12', reg) TypeError: ladder.join is not a function
//   cableForSpan(2, 301, 'g652d-loose-12', reg) TypeError: ladder.join is not a function
//
// The string is the shape `design-fields.assertCableLadder` already refuses on the HTTP surface as a
// real caller mistake ("ladder: 'g652d-loose-12' read as DEFAULT_LADDER"), and `cableForSpan` is a
// public engine entry point (`engine.design.cableForSpan`, used by `engine/link.js`), so a bare model
// name must be refused where the money is spent, not crash inside `join` with no field named. And an
// absent ladder must not become a different answer because the span is one metre longer than the
// drop limit.
//
// The two faults stay distinct, as in `cableFor`: no rung at all is "empty or absent" and points at
// DEFAULT_LADDER; a ladder of another shape is a TypeError naming `ladder`, the value and the shape
// that is read. Valid ladders keep the smallest-rung choice, the 12-fibre floor and the tie-break.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

test('an absent or null ladder is "empty or absent" at every span length, not an internal error', function () {
  // 100 m is inside the drop rule (via cableForDistribution), 301 m is one metre past it (the long
  // branch that used to iterate the ladder with no guard), and 5 km is a feeder run.
  for (const lengthM of [100, 301, 5000]) {
    for (const ladder of [undefined, null]) {
      const err = throws(function () {
        engine.design.cableForSpan(2, lengthM, ladder, registry);
      }, 'empty or absent', 'a ' + lengthM + ' m span, ladder ' + String(ladder));
      // It is a refusal about the ladder, not a TypeError from reading it as a list.
      assert.strictEqual(err instanceof TypeError, false,
        'no ladder is absent, not a shape mistake: ' + err.message);
      assert.ok(err.message.indexOf('DEFAULT_LADDER') !== -1,
        'names DEFAULT_LADDER as the remedy: ' + err.message);
      // And it is not the catalogue-miss sentence, which would name cables that were never sent.
      assert.strictEqual(err.message.indexOf('names no cable this catalogue has'), -1, err.message);
    }
  }
});

test('a bare model name is refused by name as a ladder of the wrong shape, at either length', function () {
  // Both lengths: the short branch reached `join` inside `cableFor`, the long one `join` at the end of
  // `cableForSpan`. One sentence, whichever branch was taken.
  for (const lengthM of [100, 301]) {
    const err = throws(function () {
      engine.design.cableForSpan(2, lengthM, 'g652d-loose-12', registry);
    }, 'ladder', 'a ' + lengthM + ' m span over a bare model name');
    assert.ok(err instanceof TypeError, 'a shape mistake is a caller error: ' + err.constructor.name);
    // The field, the value it got, and what a ladder is - the voice assertCableLadder uses.
    assert.ok(err.message.indexOf('"ladder"') !== -1, 'names the field in quotes: ' + err.message);
    assert.ok(err.message.indexOf('g652d-loose-12') !== -1, 'shows the value it got: ' + err.message);
    assert.ok(err.message.indexOf('list of cable model names') !== -1,
      'says what a ladder is read as: ' + err.message);
    // It must not describe the string as a list of characters, which is what it was iterated as.
    assert.strictEqual(err.message.indexOf('names no cable this catalogue has'), -1, err.message);
  }
});

test('cableFor refuses the same bare name, because it is exported too', function () {
  // `cableFor` is public (`engine.design.cableFor`) and code calls it directly, so the guard cannot
  // live only in cableForSpan.
  const err = throws(function () {
    engine.design.cableFor(2, 'g652d-loose-12', registry);
  }, 'ladder', 'cableFor over a bare model name');
  assert.ok(err instanceof TypeError, err.constructor.name);
  assert.ok(err.message.indexOf('list of cable model names') !== -1, err.message);
});

test('other non-list ladders are refused rather than iterated', function () {
  // An object with numeric keys is one JSON shape away from an array, and a number is what a caller
  // writes when they meant one model's fibre count. Both used to reach `ladder.join`.
  const ladders = [{ 0: 'g652d-loose-12', length: 1 }, 12, true];
  for (const ladder of ladders) {
    const err = throws(function () {
      engine.design.cableForSpan(2, 301, ladder, registry);
    }, 'ladder', 'ladder ' + JSON.stringify(ladder));
    assert.ok(err instanceof TypeError, 'a shape mistake is a caller error: ' + err.constructor.name);
    assert.ok(err.message.indexOf('list of cable model names') !== -1, err.message);
  }
});

test('a valid ladder keeps the smallest rung, the 12-fibre floor and the tie-break', function () {
  // No behaviour change to the choice: the drop rung inside the limit, the 12-fibre floor past it,
  // and, in a mixed ladder, the distribution rung over the 12-fibre drop (the tie-break on model id
  // that `cableFor` documents).
  assert.strictEqual(engine.design.cableForSpan(2, 100, engine.design.DEFAULT_LADDER, registry).model,
    'g657a2-drop-2');
  assert.strictEqual(engine.design.cableForSpan(2, 1200, engine.design.DEFAULT_LADDER, registry).model,
    'g652d-loose-12');
  assert.strictEqual(
    engine.design.cableForSpan(2, 301, ['g652d-loose-144', 'g652d-loose-12', 'g657a2-drop-12'], registry).model,
    'g652d-loose-12');
});

done();
