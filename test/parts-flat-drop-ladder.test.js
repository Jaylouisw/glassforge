'use strict';
// The flat-drop family on the real catalogue: 1, 2, 4, 6 and 12 fibres on one Prysmian ResiLink ADF
// sheet (TLS-DS-A-602-0825). Before this family was built the three rows carried ITU-T G.657 as their
// source - a fibre recommendation that publishes no cable, no drum and no jacket - and stopped at
// four fibres, so a five- or six-strand short span had no drop rung to name.
//
// Measured on this engine, active tree over six houses 26.7 m apart, two strands per ONT:
//   ladder [g652d-loose-12, g657a2-drop-4, drop-2, drop-1]   six-strand branch -> g652d-loose-12
//   ladder [... , drop-6, drop-12]                           six-strand branch -> g657a2-drop-6
// and on a drop-only ladder of 4F-or-less rows the plant is REFUSED: "the cable ladder names no cable
// that carries 6 fibres ... a span is not built by bundling drop cable". The 12F row does not win a
// tie against g652d-loose-12 - both are 12-fibre, and cableFor's smallest-that-fits breaks a tie on
// model id - so its reach on a mixed ladder is by naming it on the span. That limit is asserted
// below rather than glossed over.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const FAMILY = ['g657a2-drop-1', 'g657a2-drop-2', 'g657a2-drop-4', 'g657a2-drop-6', 'g657a2-drop-12'];
const DROP_ONLY = FAMILY.slice().reverse(); // richest first, as a ladder is written
const MIXED = ['g652d-loose-12'].concat(DROP_ONLY);
const OLD_MIXED = ['g652d-loose-12', 'g657a2-drop-4', 'g657a2-drop-2', 'g657a2-drop-1'];

test('the flat-drop family is the ResiLink ADF sheet, five counts in one 12-position tube', function () {
  const counts = [];
  for (const model of FAMILY) {
    const part = registry.get('cable', model);
    assert.ok(part, model + ' is in the catalogue');
    counts.push(part.fiberCount);
    assert.deepStrictEqual(part.use, ['drop'], model + ' is a drop: ' + JSON.stringify(part.use));
    assert.strictEqual(part.vendor, 'prysmian', model + ' names its vendor');
    assert.ok(part.sourceUrl.indexOf('TLS-DS-A-602-0825') !== -1, model + ' cites the cable sheet: ' + part.sourceUrl);
    // One 3.0 mm gel-filled tube with a grouping-12 build: a 6F cable addresses T01-F06 in one tube,
    // not six tubes, and fiber.js numbers it from this field.
    assert.strictEqual(part.fibersPerTube, 12, model + ' tube size');
    // The sheet's 18 in reel is 800 m (the other package is 2,450 m); the row used to declare a
    // round 1,000 m no sheet printed.
    assert.strictEqual(part.drumM, 800, model + ' drum');
    assert.deepStrictEqual(part.attenuationDbPerKm, { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 },
      model + ' carries the catalogue typical row');
    assert.ok(/E3/.test(part.notes) && /0\.25/.test(part.notes), model + ' quotes the sheet E3 ceiling');
    assert.ok(/replace/i.test(part.notes) && /bought/i.test(part.notes),
      model + ' says the figures must be replaced with the cable actually bought');
  }
  assert.deepStrictEqual(counts, [1, 2, 4, 6, 12], 'counts: ' + counts.join(','));
});

test('a short span takes the smallest flat-drop rung that fits', function () {
  const table = [[1, 'g657a2-drop-1'], [2, 'g657a2-drop-2'], [3, 'g657a2-drop-4'],
    [4, 'g657a2-drop-4'], [5, 'g657a2-drop-6'], [6, 'g657a2-drop-6'],
    [7, 'g657a2-drop-12'], [9, 'g657a2-drop-12'], [12, 'g657a2-drop-12']];
  for (const pair of table) {
    const got = engine.design.cableForSpan(pair[0], 100, DROP_ONLY, registry).model;
    assert.strictEqual(got, pair[1], pair[0] + ' fibres over 100 m bought ' + got);
  }
  // Six strands is the rung this run adds: before the row, cableFor's largest drop was four fibres,
  // so the answer here was the four-fibre drop with bundles 2 - the shape the builder refuses.
  assert.strictEqual(engine.design.cableForSpan(6, 100, ['g657a2-drop-4', 'g657a2-drop-2', 'g657a2-drop-1'], registry).model,
    'g657a2-drop-4', 'without the row a six-fibre span still lands on the four-fibre drop (bundles 2)');
});

test('the 300 m rule still decides drop versus cable run, at every new count', function () {
  assert.strictEqual(engine.design.cableForSpan(6, 300, MIXED, registry).model, 'g657a2-drop-6',
    '300 m is a drop');
  assert.strictEqual(engine.design.cableForSpan(6, 301, MIXED, registry).model, 'g652d-loose-12',
    '301 m is a cable run: 12-fibre floor, drop cable stays out of the BOM');
  assert.strictEqual(engine.design.cableForSpan(12, 301, MIXED, registry).model, 'g652d-loose-12');
});

test('a 12-fibre drop loses a tie to a 12-fibre feeder, and that is written down here', function () {
  // Both rungs carry 12 fibres, so cableFor's smallest-that-fits has nothing to separate them but the
  // model id, and g652d-loose-12 sorts first. The row is still reached: on a drop-only ladder, or by
  // naming it on the span. Whether a 26 m span should prefer the drop is an engine question.
  assert.strictEqual(engine.design.cableForSpan(7, 100, MIXED, registry).model, 'g652d-loose-12');
  assert.strictEqual(engine.design.cableForSpan(7, 100, DROP_ONLY, registry).model, 'g657a2-drop-12');
});

function estate(ladder) {
  const points = [];
  for (let i = 0; i < 6; i++) points.push({ label: 'H' + (i + 1), lat: 51.5 + i * 0.0002, lon: -0.1 });
  const out = engine.design.synthesise(points, {
    headEnd: { lat: 51.49, lon: -0.1 }, technology: 'active', ladder: ladder, includeAllPlants: true
  }, registry);
  assert.ok(out.ok, 'the six-house estate is feasible');
  const tree = out.candidates.filter(function (c) { return c.technology === 'active-tree' && c.feasible; })[0];
  assert.ok(tree, 'an active-tree candidate: ' + JSON.stringify(out.candidates.map(function (c) {
    return [c.technology, c.feasible, c.reasons.slice(0, 1)];
  })));
  const byStrands = {};
  for (const span of tree.plant.spans) {
    if (span.lengthM <= engine.design.DROP_CABLE_MAX_M) byStrands[span.strands.length] = span.cable;
  }
  return { tree: tree, byStrands: byStrands };
}

test('six houses on an active tree: the six-strand branch stops buying 12F gel-filled loose tube', function () {
  const before = estate(OLD_MIXED);
  const after = estate(MIXED);
  // A line of six houses makes 2, 4, 6, 8 and 10 strand branches over 26.7 m each; the 6 is the one
  // the new rung changes.
  assert.strictEqual(before.byStrands[6], 'g652d-loose-12',
    'before: a six-strand 26.7 m branch bought ' + before.byStrands[6]);
  assert.strictEqual(after.byStrands[6], 'g657a2-drop-6',
    'with the rung: the same branch buys ' + after.byStrands[6]);
  // 26.7 m x (12 - 6) = 160.2 design fibre-metres, and the span length does not move.
  const saved = before.tree.metrics.fibreMetres - after.tree.metrics.fibreMetres;
  assert.strictEqual(Math.round(saved * 10) / 10, 160.2, 'design fibre-metres saved: ' + saved);
  assert.strictEqual(after.tree.metrics.cableM, before.tree.metrics.cableM, 'the route is unchanged');
});

done();
