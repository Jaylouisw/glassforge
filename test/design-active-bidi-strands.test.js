'use strict';
// An active design buys cable on the strands its optic pair crosses: a duplex pair is two strands
// (one each way), a single-fibre (BiDi) pair is ONE. `engine/design.js` hard-coded the duplex pair in
// both active builders - `terminalFibres`/`fibresPerTerminal`/`minFibres` 2 on the tree, `cableForSpan(2, ...)`
// and `strands: [1, 2]` on the home-run - so a BX10-U/-D estate (1310 nm one way, 1490 nm back down the
// same strand) was auto-designed onto 2-fibre drop cable, listed two strands per customer and counted
// two fibre-metres per metre in the objective that ranks the candidates. `engine/link.js` had the same
// defect fixed in gh#1020; this is the design half, and both now read `engine/optic-strands.ts`.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const strandsFor = require('../engine/optic-strands').strandsFor;

const HEAD = { lat: 51.49995, lon: -0.10005, type: 'headend' };

// Four houses 30-45 m apart: a 2 x 2 block just off the head end, so every cable is well inside the
// 300 m drop ceiling and the cable is chosen by fibre count, not by length.
function fourHouses() {
  const pts = [];
  for (let i = 0; i < 4; i++) {
    pts.push({ label: 'h' + i, lat: 51.5000 + (i % 2) * 0.0003, lon: -0.1000 + Math.floor(i / 2) * 0.0003 });
  }
  return pts;
}

// 1000BASE-BX10-U and -D: the cross-handed pair, so both directions ride one strand.
const BIDI = { headEndOptic: 'sfp-1g-bx10-u', cpeOptic: 'sfp-1g-bx10-d' };
const DUPLEX = { headEndOptic: 'sfp-plus-10g-lr-10km', cpeOptic: 'sfp-plus-10g-lr-10km' };

function design(pair) {
  const opts = {
    headEnd: HEAD, technology: 'active', includeAllPlants: true,
    active: { headEndOptic: pair.headEndOptic, cpeOptic: pair.cpeOptic,
      optics: [{ headEndOptic: pair.headEndOptic, cpeOptic: pair.cpeOptic }] }
  };
  const r = engine.design.synthesise(fourHouses(), opts, registry);
  assert.strictEqual(r.ok, true, 'the design is feasible: ' + JSON.stringify(r.candidates.map(c => c.reasons)));
  return {
    tree: r.candidates.find(c => /shared cable tree/.test(c.label)),
    home: r.candidates.find(c => /one cable per customer/.test(c.label))
  };
}

test('a single-fibre pair auto-designs one-fibre drop cable on every home-run span', function () {
  const run = design(BIDI).home;
  assert.ok(run, 'the home-run candidate exists');
  run.plant.spans.forEach(function (span) {
    // One strand each way on the same fibre, so the span is one strand and the cable carries one.
    assert.deepStrictEqual(span.strands, [1], span.id + ' lists one strand');
    assert.strictEqual(span.cable, 'g657a2-drop-1', span.id + ' buys 1-fibre drop cable');
  });
  // fibre-metres is cable fibres x metres, and every cable here is one fibre, so it equals cable m.
  // Four runs of 1 + 1 + 24.9 + 24.9 m... summed by `metrics`; the two objectives agree exactly.
  close(run.metrics.fibreMetres, run.metrics.cableM, 0.11, 'one fibre per metre');
});

test('a duplex pair is unchanged: two-fibre drops and two fibre-metres per metre', function () {
  const run = design(DUPLEX).home;
  run.plant.spans.forEach(function (span) {
    assert.deepStrictEqual(span.strands, [1, 2], span.id + ' lists two strands');
    assert.strictEqual(span.cable, 'g657a2-drop-2', span.id + ' buys 2-fibre drop cable');
  });
  close(run.metrics.fibreMetres, run.metrics.cableM * 2, 0.22, 'two fibre per metre');
});

test('a single-fibre tree carries one strand a house, not two, and still on one-fibre drops', function () {
  const run = design(BIDI).tree;
  run.plant.spans.forEach(function (span) {
    if (span.purpose === 'drop') {
      assert.strictEqual(span.cable, 'g657a2-drop-1', span.id + ' is a one-fibre drop');
      assert.deepStrictEqual(span.strands, [1], span.id + ' uses one strand');
    }
  });
  // The trunk out of the head end feeds all four houses: four lit strands on a BiDi tree, where the
  // duplex tree lists eight. The cable may still be the ladder's 12-fibre floor; the *strands* are
  // what the crew splices and the ledger counts, and four is the number the pair asks for.
  const trunk = run.plant.spans.reduce(function (best, s) {
    return (s.feedsOnts || 0) > (best.feedsOnts || 0) ? s : best;
  }, { feedsOnts: 0 });
  assert.strictEqual(trunk.feedsOnts, 4, 'the trunk feeds four houses');
  assert.deepStrictEqual(trunk.strands, [1, 2, 3, 4], 'four lit strands, not eight');
});

test('the strand count is read from the pair, and an unreadable pair falls back to duplex', function () {
  assert.strictEqual(strandsFor('sfp-1g-bx10-u', 'sfp-1g-bx10-d', registry), 1, 'a BiDi pair is one strand');
  assert.strictEqual(strandsFor('sfp-plus-10g-lr-10km', 'sfp-plus-10g-lr-10km', registry), 2, 'duplex is two');
  // A mixed pair cannot light at all (`optic-pair` refuses it), so the fibre count is not the reader
  // that should report it: the duplex default stands and the budget raises the pair by name.
  assert.strictEqual(strandsFor('sfp-1g-bx10-u', 'sfp-plus-10g-lr-10km', registry), 2, 'a mixed pair is two');
  // An unknown model is `network`/`budget`'s error, not this reader's: two, never a throw.
  assert.strictEqual(strandsFor('nope', 'sfp-1g-bx10-d', registry), 2, 'an unknown optic is the duplex default');
});

done();
