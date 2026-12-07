'use strict';
// The design's clustering pass count is an option, and it was the one entry in
// `DESIGN_OPTION_FIELDS` the design never read: `kmeansIterations: 1` passed the key guard and every
// call still ran the 8-pass default, so the knob narrowed nothing. The guard beside it says in so
// many words that "a design option the engine ignores does not narrow or widen anything" - this one
// did exactly that while being spelled correctly, which no near-miss check can see.
//
// It moves real numbers. Measured on thirteen houses on an L (eight down the north-south street,
// five along the east-west one, the head end at the corner): one pass leaves the 1:8 candidate on
// 15,204 fibre-metres, the 8-pass default on 13,555. It no longer moves the *count*: the merge-down
// behind gh#486 decides how many splitter sites there are, and these passes settle where each site
// sits inside its cluster.
//
// And a value the loop cannot use is refused rather than run: with `maxIterations: 0` the assignment
// pass never runs, `clusterPoints` answers no clusters, and the candidate comes back with 0 ONT,
// 0 spans and `feasible: true` - a design that reaches nobody, ranked first on 0 fibre-metres.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** Thirteen houses on an L, with the head end at the corner. */
const L_SHAPE = (function () {
  const points = [];
  for (let i = 1; i <= 8; i++) points.push({ id: 'v' + i, label: 'V' + i, lat: 52 + i * 0.0009, lon: 4 });
  for (let i = 1; i <= 5; i++) points.push({ id: 'h' + i, label: 'H' + i, lat: 52, lon: 4 + i * 0.0009 });
  return points;
})();
const HEAD_END = { lat: 52, lon: 4, name: 'HE' };

function design(extra) {
  return engine.design.synthesise(L_SHAPE, Object.assign({ headEnd: HEAD_END, technology: 'pon' }, extra), registry);
}

/** The 1:8 candidate, whichever ratio the ranking prefers. */
function eight(out) {
  return out.candidates.filter(function (c) { return c.label.indexOf('PON 1:8') === 0; })[0];
}

test('one pass is one pass: the caller\'s count clusters the estate, it is not a constant', function () {
  // A single pass already meets the ratio and the radius on this fixture (its clusters are capped by
  // the splitter ratio, gh#486), but it has not moved its medoids: 15,204 fibre-metres against the
  // 8-pass default's 13,555. Both figures are this geometry, not a snapshot of a default.
  const one = eight(design({ kmeansIterations: 1 }));
  const eightPasses = eight(design({ kmeansIterations: 8 }));
  assert.strictEqual(one.metrics.splitters, 2, 'one pass meets the ratio and the radius');
  close(one.metrics.fibreMetres, 15204, 0.5, 'one pass of fibre-metres');
  assert.strictEqual(eightPasses.metrics.splitters, 2, 'eight passes: the medoids move');
  close(eightPasses.metrics.fibreMetres, 13555, 0.5, 'eight passes of fibre-metres');
  assert.ok(one.metrics.fibreMetres > eightPasses.metrics.fibreMetres,
    "an unconverged pass leaves the drops longer: the pass count is the caller's");
});

test('the site count is the one the merge decides, and extra passes do not buy a smaller plant', function () {
  // This used to assert the opposite: one pass split twenty-four houses in two rows into six 1:8 sites
  // and a second pass merged one pair to five, so the count followed the pass count. Under the
  // merge-down the count is the number of legal clusters the merge builds - four here - and a Lloyd
  // pass moves each site within its cluster without changing that. What the option still buys is the
  // tree's length (13,555 against 15,204 on the L above).
  const demand = [];
  for (let i = 0; i < 24; i++) {
    demand.push({ id: 'r' + (i + 1), lat: 51.5 + (i < 12 ? 0 : 0.004), lon: -0.1 + (i % 12) * 0.0020 });
  }
  function sitesAt(iterations) {
    const out = engine.design.synthesise(demand, {
      headEnd: { lat: 51.497, lon: -0.103, name: 'HE' }, technology: 'pon', kmeansIterations: iterations
    }, registry);
    return out.candidates.filter(function (c) { return c.label.indexOf('PON 1:8') === 0; })[0].metrics.splitters;
  }
  assert.strictEqual(sitesAt(1), 4, 'one pass: the four clusters the merge built');
  assert.strictEqual(sitesAt(2), 4, 'two passes: same four');
  assert.strictEqual(sitesAt(8), 4, 'eight passes: same four');
});

test('zero passes is refused: it builds a plant with no ONT and ranks it feasible', function () {
  // Measured before the guard, on this fixture: every candidate came back
  // `{ onts: 0, spans: 0, fibreMetres: 0, feasible: true }` and the 1:8 one won the ranking.
  [0, -1].forEach(function (bad) {
    const err = throws(function () { design({ kmeansIterations: bad }); }, 'kmeansIterations',
      'a pass count of ' + bad);
    assert.ok(err instanceof TypeError, 'a client-caused refusal is a TypeError, so the endpoint answers 400');
    assert.ok(err.message.indexOf('no ONT') !== -1, 'names the plant it would have ranked: ' + err.message);
  });
});

test('a pass count that is not a whole number is refused, naming the field', function () {
  // The loop runs `iteration < maxIterations`, so 1.5 silently means two passes - a count nobody
  // chose. A string is what a form field arrives as, and 1.5 is a half-remembered number.
  ['3', 1.5, null, true].forEach(function (bad) {
    const err = throws(function () { design({ kmeansIterations: bad }); }, 'kmeansIterations',
      'a pass count of ' + String(bad));
    assert.ok(err instanceof TypeError, 'a client-caused refusal is a TypeError, so the endpoint answers 400');
  });
});

test('an absent pass count keeps the documented default, and the answer still ranks', function () {
  // Omitting the option is not a mistake, and it is the same 8 passes as before the option was read.
  const out = design({});
  assert.strictEqual(eight(out).metrics.splitters, 2, 'the default is still the converged clustering');
  assert.ok(out.best && out.best.feasible, 'the default design still ranks a winner');
});

done();
