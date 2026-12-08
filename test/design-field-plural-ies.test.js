'use strict';
// A plural written `-ies` is a near miss of a field that ends in `y`, and it was ignored.
//
// `suggestField` refuses a near miss of a field the engine reads - case, singular/plural, a prefix, one
// edit - and its own comment says so. The plural rule was `key + 's'`, so the one English plural that is
// not formed that way was the one it could not see: `technology` -> `technologies`, `thirdParty` ->
// `thirdParties`. On this engine, measured on a three-house estate with the head end at the first house:
//
//   technology: 'pon'          ok, 3 candidates, best "PON 1:8 with 1 splitter site(s)",
//                              2731.2 fibre-metres, 529 m of cable, 1 splitter
//   technologies: ['pon']      ok, 9 candidates, best "Active Ethernet, one cable per customer",
//                              874 fibre-metres, 437 m of cable, 0 splitters - the active search
//                              the caller had excluded, picked as the winner
//
// and on a 4.2 km PON through a 1:8:
//
//   thirdParty:   [{ lengthM: 1200, lossDb: 2.5 }]   ODN 14.824 dB  (12.324 + 2.5)
//   thirdParties: [{ lengthM: 1200, lossDb: 2.5 }]   ODN 12.324 dB  - 2.5 dB of leased loss gone
//
// The second is the shape the guard exists for (see `design-fields.ts`: a singular `splitter` read as
// 4.3 dB instead of 14.8 dB), and the first is worse than a wrong number: it answers a technology
// question with a different technology and calls it the caller's choice.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** Three houses on an L, head end at the first - small enough that every candidate is reviewable. */
const ESTATE = [
  { name: 'H1', lat: 51.5, lon: -0.1 },
  { name: 'H2', lat: 51.5015, lon: -0.1 },
  { name: 'H3', lat: 51.5015, lon: -0.1015 }
];
const HEAD_END = { lat: 51.5, lon: -0.1 };

function design(extra) {
  return engine.design.synthesise(ESTATE, Object.assign({ headEnd: HEAD_END }, extra), registry);
}

/** A 4.2 km PON through one 1:8 at 1490 nm: 4.2 x 0.22 = 0.924, splices 3 x 0.10 = 0.30,
 *  connectors 2 x 0.30 = 0.60, plc-1x8 10.50 -> ODN 12.324 dB. */
function pon(extra) {
  return Object.assign({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    direction: 'down',
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 4200 }],
    splitters: [{ model: 'plc-1x8-sca' }],
    splices: 3,
    connectors: 2
  }, extra || {});
}

test('"technologies" is refused, naming "technology"', function () {
  const err = throws(function () { design({ technologies: ['pon'] }); }, 'technology', 'a "technologies" key');
  assert.ok(err instanceof TypeError, 'a client-caused refusal is a TypeError, so the endpoint answers 400');
  assert.ok(err.message.indexOf('"technologies"') !== -1, 'names the key the caller sent: ' + err.message);
});

test('the answer it used to replace is pinned: the PON search, three candidates', function () {
  // Before the fix this key was ignored and `{ technologies: 'pon' }` answered the `auto` search -
  // 9 candidates, and "Active Ethernet, one cable per customer" (874 fibre-metres, 0 splitters) beat
  // the PON the caller had asked for. Pinned through the key the design reads, and the typo must not
  // reach it in either shape: an array (`['pon']`, how a form posts a multi-select) or a bare string.
  const pon = design({ technology: 'pon' });
  assert.strictEqual(pon.ok, true, 'the correct technology designs');
  assert.strictEqual(pon.candidates.length, 3, 'three split ratios, three PON candidates');
  assert.ok(pon.best.label.indexOf('PON 1:8') === 0, 'the winner is a PON: ' + pon.best.label);
  assert.strictEqual(pon.best.metrics.splitters, 1, 'a PON has a splitter');
  throws(function () { design({ technologies: 'pon' }); }, 'technology', 'the bare-string shape');
});

test('"thirdParties" is refused, naming "thirdParty"', function () {
  const err = throws(function () {
    engine.budget.opticalBudget(pon({ thirdParties: [{ provider: 'OpenReach', lengthM: 1200, lossDb: 2.5 }] }), registry);
  }, 'thirdParty', 'a "thirdParties" key');
  assert.ok(err.message.indexOf('"thirdParties"') !== -1, 'names the key the caller sent: ' + err.message);
});

test('the leased loss it would have dropped is 2.5 dB of ODN', function () {
  // Pin the figure: the same design with the field spelled correctly pays for the lease.
  const without = engine.budget.opticalBudget(pon(), registry);
  const withIt = engine.budget.opticalBudget(pon({ thirdParty: [{ provider: 'OpenReach', lengthM: 1200, lossDb: 2.5 }] }), registry);
  close(without.odnLossDb, 12.324, 0.001, 'ODN without the lease');
  close(withIt.odnLossDb, 14.824, 0.001, '12.324 + 2.5 dB of leased loss');
});

test('a caller key that is not a near miss is still ignored, and the correct spelling still runs', function () {
  // The guard is narrow: refusing an unrelated `-ies` word would make the endpoint unusable for a
  // caller who is not wrong. `deliveries` is nobody's field.
  const kept = design({ technology: 'pon', deliveries: 3, notes: 'surveyed 2026-12-08' });
  assert.strictEqual(kept.ok, true, 'an unrelated -ies key passes');
  assert.strictEqual(kept.candidates.length, 3, 'and the named technology still narrows the search');
});

done();
