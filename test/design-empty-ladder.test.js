'use strict';
// An empty ladder is empty, not a list of cable names the catalogue does not have.
//
// `engine/design.js: cableFor` throws when no rung of the caller's ladder is a cable the catalogue
// holds: "the cable ladder names no cable this catalogue has: g652d-nope". That sentence is right for
// a ladder of names the catalogue lacks - it names them, so the caller can see the typo.
//
// It is wrong for a ladder with nothing in it. A caller who computed a ladder from a stock list and got
// `[]` back - or a builder handed an empty array - is answered
//
//   the cable ladder names no cable this catalogue has:
//
// with nothing after the colon: the sentence says the ladder *names* cables, so the caller goes looking
// for a misspelt model in a list that has no entries at all, and the actual fault (no rung to buy from)
// is hidden. The design endpoint cannot reach this - `assertCableLadder` reads `[]` as "take the
// default" - but `cableFor`/`cableForSpan` are the cable choice the engine exports, and the tests drive
// them with an explicit ladder, so the engine caller is the one who reads this sentence.
//
// Measured on main at 94fb93ac71:
//   cableForSpan(2, 100, [], registry)    -> "the cable ladder names no cable this catalogue has: "
//   cableForSpan(2, 1000, [], registry)   -> the same sentence, with a trailing space and no names
//
// The two faults stay distinct: an empty ladder says it is empty and points at DEFAULT_LADDER; a ladder
// of unknown names keeps the sentence that names them.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

test('an empty ladder says it is empty, and points at the default ladder', function () {
  const err = throws(function () {
    engine.design.cableForSpan(2, 100, [], registry);
  }, 'ladder', 'cableForSpan over an empty ladder');
  // The cause, not a model name: the caller sent no names at all.
  assert.ok(err.message.indexOf('empty') !== -1, 'says the ladder is empty: ' + err.message);
  // And it is not the catalogue-miss sentence, which blames a name the caller never wrote.
  assert.strictEqual(err.message.indexOf('names no cable this catalogue has'), -1,
    'an empty ladder is not a list of names the catalogue lacks: ' + err.message);
  // The remedy a caller can act on is the default ladder the module exports.
  assert.ok(err.message.indexOf('DEFAULT_LADDER') !== -1, 'names DEFAULT_LADDER as the remedy: ' + err.message);
});

test('cableFor answers an empty ladder the same way, at either span length', function () {
  // The short span takes `cableForDistribution` and the long one the 12-fibre floor path; both end in
  // `cableFor`, so both must answer the one sentence. 100 m is inside the 300 m drop rule, 1000 m is
  // not, and each reaches `cableFor` from a different branch.
  for (const lengthM of [100, 1000]) {
    const err = throws(function () {
      engine.design.cableForSpan(2, lengthM, [], registry);
    }, 'empty', 'a ' + lengthM + ' m span over an empty ladder');
    assert.strictEqual(err.message.indexOf('names no cable this catalogue has'), -1, err.message);
  }
});

test('a ladder of names the catalogue lacks still names them', function () {
  // The distinction the fix must keep: this ladder names a cable, and it is not in the catalogue, so
  // the caller has a typo to find and the sentence has to carry the name.
  const err = throws(function () {
    engine.design.cableForSpan(2, 1000, ['g652d-nope'], registry);
  }, 'g652d-nope', 'a ladder naming only an unknown cable');
  assert.ok(err.message.indexOf('names no cable this catalogue has') !== -1, err.message);
});

test('a real ladder still chooses the smallest rung that fits', function () {
  // No behaviour change to the choice: 2 fibres over 100 m is a drop, bought on g657a2-drop-2, not on
  // the 144-fibre head of the default ladder (the richest-first bug `cableFor` exists to avoid).
  assert.strictEqual(engine.design.cableForSpan(2, 100, engine.design.DEFAULT_LADDER, registry).model,
    'g657a2-drop-2');
  // And 2 fibres over 1200 m is a distribution run: the 12-fibre floor, never drop cable.
  assert.strictEqual(engine.design.cableForSpan(2, 1200, engine.design.DEFAULT_LADDER, registry).model,
    'g652d-loose-12');
});

done();
