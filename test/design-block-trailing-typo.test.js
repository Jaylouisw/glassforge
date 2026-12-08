'use strict';
// A design block whose key is one trailing character off is refused by name, not ignored.
//
// `suggestField` refuses a near miss of a field the design reads - case, singular/plural, a prefix, one
// edit - but every rule started from a four-character floor, so the fields **shorter** than four
// characters could not catch a one-letter error at all. `pon` is one of them, and it is the block that
// pins the whole PON search (ratio, OLT, drop limit). Measured on this engine on a 24-house 6 x 4 grid,
// `technology: "pon"`:
//
//   pon:  { ratios: [16] }          ok, PON 1:16, 2 sites, designM 4023.1 (1 candidate)
//   pont: { ratios: [16] }          ok, PON 1:8, 4 sites, designM 4437.8 (3 candidates) - the default
//   pon:  { maxDropM: 50 }          ok: false - no splitter site within 50 m of 24 properties
//   pont: { maxDropM: 50 }          ok: TRUE at the 500 m default - a plant the caller's own limit
//                                   rules out, reported feasible and costed
//
// The last row is the defect: an answer that should be a refusal. `ponn` behaves identically, and the
// same hole leaves the budget's `olt`/`ont` unable to name a `otl`-style slip.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** 24 properties on a 6 x 4 grid, ~100 m pitch, head-end at the first corner. */
function estate() {
  const points = [];
  for (let i = 0; i < 24; i++) {
    points.push({
      name: 'H' + (i + 1),
      lat: 51.5 + (i % 6) * 0.0015,
      lon: -0.1 + Math.floor(i / 6) * 0.0015
    });
  }
  return points;
}
const HEAD_END = { lat: 51.5, lon: -0.1 };

function design(extra) {
  return engine.design.synthesise(estate(), Object.assign({ headEnd: HEAD_END, technology: 'pon' }, extra), registry);
}

test('a "pont" block is refused, naming "pon"', function () {
  const err = throws(function () { design({ pont: { ratios: [16] } }); }, 'pon', 'a "pont" block');
  assert.ok(err instanceof TypeError, 'a client-caused refusal is a TypeError, so the endpoint answers 400');
  assert.ok(err.message.indexOf('"pont"') !== -1, 'names the key the caller sent: ' + err.message);
});

test('a "ponn" block is refused by the same rule', function () {
  const err = throws(function () { design({ ponn: { ratios: [16] } }); }, 'ponn', 'a "ponn" block');
  assert.ok(err.message.indexOf('"pon"') !== -1, 'names the field that was meant: ' + err.message);
});

test('the drop limit it would have replaced is the difference between a refusal and a design', function () {
  // `pon: { maxDropM: 50 }` is infeasible on this estate: every candidate puts splitter sites further
  // than 50 m from some property. Pinned so the typo cannot come back as a clean `ok: true`.
  const refused = design({ pon: { maxDropM: 50 } });
  assert.strictEqual(refused.ok, false, 'a 50 m drop limit over 24 spread properties leaves no candidate');
  const err = throws(function () { design({ pont: { maxDropM: 50 } }); }, 'pont', 'the same limit, misspelled');
  assert.ok(err instanceof TypeError, 'the misspelled block is refused, not answered at the 500 m default');
});

test('a correctly spelled block still runs, and an unrelated key is still ignored', function () {
  // The guard is narrow on purpose: a caller's own bookkeeping is not a typo of anything the design
  // reads, and refusing it would make the endpoint unusable for a caller who is not wrong.
  const oneSixteenth = design({ pon: { ratios: [16] }, notes: 'surveyed 2026-12-08', label: 'north grid' });
  assert.strictEqual(oneSixteenth.ok, true, 'the correct block designs');
  close(oneSixteenth.best.settings.ratio, 16, 0, 'the named ratio, not the default ladder of ratios');
  assert.strictEqual(oneSixteenth.candidates.length, 1, 'one ratio asked for, one candidate');
});

done();
