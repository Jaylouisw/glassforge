'use strict';
// A ladder that is absent, or that is a bare model name, is refused by name - at every span length.
//
// gh#831 gave an empty ladder its own sentence, but put the guard *inside `cableFor`*, which the short
// branch (`cableForDistribution`, at or below `DROP_CABLE_MAX_M`) reaches and the long branch does
// not: the long branch iterates the caller's ladder itself, before any guard. So one absent ladder was
// a named sentence at 300 m and a raw JavaScript error at 301 m, and a bare model name - the shape
// `design-fields.assertCableLadder` documents as a real caller mistake on the HTTP surface ("`ladder:
// 'g652d-loose-12'` read as DEFAULT_LADDER") - died inside `join` at any length.
//
// Measured on main at 7751214, `engine.createRegistry()`:
//   cableForSpan(2,  100, undefined, registry)     -> Error: the cable ladder is empty or absent - ...
//   cableForSpan(2,  301, undefined, registry)     -> TypeError: ladder is not iterable
//   cableForSpan(2,  301, null, registry)          -> TypeError: ladder is not iterable
//   cableForSpan(2,  100, 'g652d-loose-12', registry) -> TypeError: ladder.join is not a function
//   cableForSpan(2,  301, 'g652d-loose-12', registry) -> TypeError: ladder.join is not a function
//
// `cableForSpan` is an exported engine entry point (the design tests and `link.js` drive it), so the
// same request must not be a named refusal at one length and an internal error one metre longer.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

test('an absent ladder is the empty-ladder sentence at every span length', function () {
  for (const lengthM of [100, 301, 1000]) {
    for (const ladder of [undefined, null]) {
      const err = throws(function () {
        engine.design.cableForSpan(2, lengthM, ladder, registry);
      }, 'empty', 'a ' + lengthM + ' m span over ' + String(ladder) + ' ladder');
      // The gh#831 sentence, unchanged - the short span already answered this way.
      assert.ok(err.message.indexOf('the cable ladder is empty or absent') !== -1,
        'names the absent ladder: ' + err.message);
      assert.strictEqual(err.message.indexOf('is not iterable'), -1,
        'a raw JavaScript message is not a refusal: ' + err.message);
      assert.ok(err.message.indexOf('DEFAULT_LADDER') !== -1,
        'names DEFAULT_LADDER as the remedy: ' + err.message);
    }
  }
});

test('a bare model name is refused as a shape, not answered by join', function () {
  for (const lengthM of [100, 301, 1000]) {
    const err = throws(function () {
      engine.design.cableForSpan(2, lengthM, 'g652d-loose-12', registry);
    }, 'ladder', 'a ' + lengthM + ' m span over a bare model name');
    assert.ok(err.message.indexOf('"g652d-loose-12"') !== -1,
      'names the value it got: ' + err.message);
    assert.ok(err.message.indexOf('list') !== -1 || err.message.indexOf('name') !== -1,
      'says what a ladder is: ' + err.message);
    assert.strictEqual(err.message.indexOf('join'), -1, 'no internal call in the sentence: ' + err.message);
    assert.strictEqual(err.message.indexOf('is not iterable'), -1, err.message);
  }
});

test('cableFor answers a bare model name the same way', function () {
  const err = throws(function () {
    engine.design.cableFor(2, 'g652d-loose-12', registry);
  }, 'ladder', 'cableFor over a bare model name');
  assert.ok(err.message.indexOf('"g652d-loose-12"') !== -1, 'names the value: ' + err.message);
  assert.strictEqual(err.message.indexOf('join'), -1, err.message);
});

test('a ladder entry that is not a model name is named at its position', function () {
  const err = throws(function () {
    engine.design.cableForSpan(2, 301, ['g652d-loose-12', 12], registry);
  }, 'ladder', 'a ladder with a number in it');
  assert.ok(err.message.indexOf('position 1') !== -1, 'names the position: ' + err.message);
});

test('a valid ladder is unchanged, on both branches', function () {
  // Short: two fibres over 100 m is still drop cable off the default ladder.
  assert.strictEqual(engine.design.cableForSpan(2, 100, engine.design.DEFAULT_LADDER, registry).model,
    'g657a2-drop-2');
  // Long: two fibres over 1200 m is a distribution run on the 12-fibre floor, smallest rung first.
  assert.strictEqual(engine.design.cableForSpan(2, 1200, engine.design.DEFAULT_LADDER, registry).model,
    'g652d-loose-12');
  assert.strictEqual(
    engine.design.cableForSpan(2, 301, ['g652d-loose-24', 'g652d-loose-12'], registry).model,
    'g652d-loose-12', 'the smallest fitting rung wins, not the head of the list');
  // A ladder of names the catalogue lacks keeps the sentence that names them (gh#831's distinction).
  const err = throws(function () {
    engine.design.cableForSpan(2, 1000, ['g652d-nope'], registry);
  }, 'g652d-nope', 'a ladder naming only an unknown cable');
  assert.ok(err.message.indexOf('names no cable this catalogue has') !== -1, err.message);
});

done();
