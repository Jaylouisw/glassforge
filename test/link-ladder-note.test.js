'use strict';
// A link's cable ladder is a purchase-order knob, and the link resolved it with
// `Array.isArray(o.ladder) && o.ladder.length ? o.ladder : DEFAULT_LADDER` without saying so.
// `design.synthesise` has noted the substitution since the ladder option existed - "A design that
// picked the cable ladder says which one, or the BOM's models cannot be checked against what the
// caller asked for" (engine/design.js) - and the same sentence is owed by a circuit, whose reply is
// also a purchase order. Measured before the fix, on the two-leg grid: a body with no `ladder` bought
// every leg on `g652d-loose-12` and the notes said only that no network was supplied, so nothing in the
// answer told the caller whether that cable came from the ladder they sent or from the engine's.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;
const DEFAULT_LADDER = engine.design.DEFAULT_LADDER;

function p(lat, lon) { return { lat: lat, lon: lon }; }

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

// The block from test/link-design.test.js: 526.52 m and 637.70 m of leg, both long enough for the
// 12-fibre floor, so the cable choice is the ladder's and not the drop rule's.
function grid() {
  return { edges: [
    { id: 'north', coords: [p(51.5010, -0.1020), p(51.5010, -0.0960)] },
    { id: 'south', coords: [p(51.4995, -0.1020), p(51.4995, -0.0960)] },
    { id: 'a-north', coords: [p(51.5000, -0.1020), p(51.5010, -0.1020)] },
    { id: 'a-south', coords: [p(51.5000, -0.1020), p(51.4995, -0.1020)] },
    { id: 'b-north', coords: [p(51.5000, -0.0960), p(51.5010, -0.0960)] },
    { id: 'b-south', coords: [p(51.5000, -0.0960), p(51.4995, -0.0960)] }
  ] };
}

function gridLink(extra) {
  return link.design(Object.assign({ sites: { a: A, b: B }, network: grid(), optics: ER }, extra || {}),
    registry);
}

function ladderNotes(result) {
  return result.notes.filter(function (note) { return /cable ladder/.test(note); });
}

test('a circuit bought from the default ladder says so, and names it', function () {
  const r = gridLink();
  assert.strictEqual(r.bom.cable[0].model, 'g652d-loose-12', 'both legs on the 12-fibre rung');
  const notes = ladderNotes(r);
  assert.strictEqual(notes.length, 1, 'one sentence, got: ' + JSON.stringify(r.notes));
  DEFAULT_LADDER.forEach(function (model) {
    assert.ok(notes[0].indexOf(model) !== -1, 'the sentence must name ' + model + ': ' + notes[0]);
  });
});

test('an empty ladder is the documented "give me the default", and is answered the same way', function () {
  // assertCableLadder's own message: "Pass a list, or omit it (or pass []) for the default."
  const r = gridLink({ ladder: [] });
  assert.strictEqual(r.bom.cable[0].model, 'g652d-loose-12', 'the default ladder was used');
  assert.strictEqual(ladderNotes(r).length, 1, 'an empty ladder is still a default, so it is still said');
});

test('a supplied ladder is not described as the default', function () {
  const r = gridLink({ ladder: ['g657a2-indoor-48', 'g657a2-indoor-12'] });
  assert.strictEqual(r.bom.cable[0].model, 'g657a2-indoor-12', 'the smallest named rung that fits');
  assert.deepStrictEqual(ladderNotes(r), [], 'the caller named the ladder, so there is nothing to say');
});

test('a named cable buys every leg, so the default ladder is not claimed', function () {
  // gh#392. `design()` substituted DEFAULT_LADDER even when `cable` named the model, but the leg is
  // bought by `cableForFibres(opts.cable ? registry.get(...) : cableForSpan(...))` - the ladder is
  // never consulted, so the sentence named a ladder nothing was bought from. Measured on main at
  // 09cbe25: this body's BOM was g652d-loose-24 and the notes still said "each leg is bought from
  // the default cable ladder ...". The note's subject is which ladder priced the BOM; with a named
  // cable, none did.
  const r = gridLink({ cable: 'g652d-loose-24' });
  assert.strictEqual(r.bom.cable[0].model, 'g652d-loose-24', 'the named cable, not the ladder');
  assert.deepStrictEqual(ladderNotes(r), [],
    'the ladder priced no leg, so there is nothing to say about it: ' + JSON.stringify(r.notes));
});

test('a named cable and a named ladder both leave the note out', function () {
  const r = gridLink({ cable: 'g652d-loose-24', ladder: ['g652d-loose-48'] });
  assert.strictEqual(r.bom.cable[0].model, 'g652d-loose-24', 'the cable wins, and is what was bought');
  assert.deepStrictEqual(ladderNotes(r), [], 'neither ladder priced the BOM');
});

done();
