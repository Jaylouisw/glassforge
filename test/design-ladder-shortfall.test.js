'use strict';
// The ladder's ceiling, said out loud instead of bought silently (gh#280).
//
// `cableFor` answers with the ladder's LARGEST cable when nothing carries the fibres, and every
// builder turns that into `bundles = ceil(fibres / fiberCount)`. That bundling rule is documented
// (SPEC §5) and is not wrong on its own. What was wrong is that nothing said so: a 108-house active
// tree's trunk came out as 2 x g652d-loose-144 - 170 strands on 288 fibres of cable - and the
// candidate table, the warnings and the notes were all silent, so the ranking priced a plant nobody
// could see was parallel.
//
// The fix is the conservative half of #280: the design names the shape (one sentence per plant, the
// widest span and the rung to add) and changes no number. Raising DEFAULT_LADDER to the catalogue's
// 216/288 rungs re-ranks candidates and stays a decision; a warning cannot be wrong about a plant.
const { test, assert, done } = require('./harness');
const parts = require('../engine/parts');
const design = require('../engine/design');

const registry = parts.createRegistry(parts.DEFAULT_PARTS_DIR);

/**
 * `count` houses on a 12-column grid, 15.6 m x 14.6 m apart, head-end just south-west of it.
 *
 * The grid is what makes one span carry the whole estate: the minimum spanning tree is rooted at the
 * corner, so the first tree edges carry every terminal below them - 108 houses x 2 fibres = 216.
 */
function estate(count, cols) {
  const points = [];
  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    points.push({ lat: 51.5 + row * 0.00014, lon: -0.1 + col * 0.00021 });
  }
  return points;
}

function treeOf(result) {
  return result.candidates.filter(function (c) { return c.technology === 'active-tree'; })[0];
}

function shortfallWarnings(list) {
  return (list || []).filter(function (w) { return w.indexOf('parallel cables') !== -1; });
}

function widestBundled(plant) {
  const bundled = plant.spans.filter(function (s) { return (s.bundles || 1) > 1; });
  return {
    count: bundled.length,
    widest: bundled.slice().sort(function (a, b) {
      return b.strands.length - a.strands.length || (a.id < b.id ? -1 : 1);
    })[0]
  };
}

// 108 houses x 2 fibres = 216 strands on the trunk; the default ladder tops out at
// g652d-loose-144, so 216 does not fit one cable and the trunk is 2 x 144 (288 fibres of cable for
// 216 live strands). The widest bundled span is whatever max(strands.length) says - derived here
// rather than typed, because the taper's exact fibre counts are the tree's business, not this test's.
test('a span above the ladder ceiling is bought as parallel cables, and the design says so', function () {
  const out = design.synthesise(estate(108, 12), {
    headEnd: { lat: 51.4998, lon: -0.1002 },
    technology: 'active',
    includeAllPlants: true
  }, registry);

  const tree = treeOf(out);
  assert.ok(tree, 'the active tree must be built');
  assert.strictEqual(tree.feasible, true, tree.reasons.join('; '));

  const shape = widestBundled(tree.plant);
  assert.ok(shape.count > 0, 'the trunk must be bundled over a 144-fibre ceiling');

  const said = shortfallWarnings(tree.warnings);
  assert.strictEqual(said.length, 1, JSON.stringify(tree.warnings));
  const sentence = said[0];
  assert.ok(sentence.indexOf('g652d-loose-144') !== -1, sentence);
  assert.ok(sentence.indexOf('144 fibres') !== -1, sentence);
  assert.ok(sentence.indexOf('at least') !== -1, sentence);
  assert.ok(sentence.indexOf('carries ' + shape.widest.strands.length + ' strands') !== -1,
    sentence + ' must name the widest bundled span (' + shape.widest.id + ', ' +
    shape.widest.strands.length + ' strands)');
  assert.ok(sentence.indexOf(shape.widest.bundles + ' x ' + shape.widest.cable) !== -1,
    sentence + ' must name how the widest span is built (' + shape.widest.bundles + ' x ' +
    shape.widest.cable + ')');
});

// The home-run wins this estate (a bundle makes the tree's trunk 288 fibre-metres per span, and 108
// short home runs beat that), so the tree's sentence is not in `best.warnings`. The run still has to
// say it: a candidate that buys parallel cables explains the ranking, and the tab renders `notes`.
test('a losing candidate that buys parallel cables is still named in the run notes', function () {
  const out = design.synthesise(estate(108, 12), {
    headEnd: { lat: 51.4998, lon: -0.1002 },
    technology: 'active',
    includeAllPlants: true
  }, registry);

  assert.ok(out.best, 'the design must still produce a winner');
  const said = shortfallWarnings(out.best.warnings.concat(out.notes || []));
  assert.ok(said.length > 0, 'nowhere in the answer does it say a span is parallel: ' +
    JSON.stringify({ warnings: out.best.warnings, notes: out.notes }));
  if (out.best.technology !== 'active-tree') {
    assert.ok(shortfallWarnings(out.notes || []).length > 0,
      'the losing tree is not the winner, so its sentence belongs in the notes: ' + JSON.stringify(out.notes));
  }
});

// Supplying the rung is the remedy the sentence asks for, so it must silence it: 216 strands over the
// catalogue's g652d-ribbon-216 is one cable, bundles 1, and no shortfall sentence anywhere.
test('supplying a rung that carries the span removes the warning and the bundle', function () {
  const out = design.synthesise(estate(108, 12), {
    headEnd: { lat: 51.4998, lon: -0.1002 },
    technology: 'active',
    ladder: ['g652d-ribbon-216', 'g652d-loose-12', 'g657a2-drop-2'],
    includeAllPlants: true
  }, registry);

  const tree = treeOf(out);
  assert.ok(tree, 'the active tree must be built');
  const parallel = tree.plant.spans.filter(function (s) {
    return (s.bundles || 1) > 1 && s.cable.indexOf('drop') === -1;
  });
  assert.strictEqual(parallel.length, 0, 'a 216-fibre rung carries the whole trunk: ' +
    JSON.stringify(parallel.map(function (s) { return s.id + ' ' + s.cable + ' x' + s.bundles; })));
  assert.strictEqual(shortfallWarnings(tree.warnings).length, 0, JSON.stringify(tree.warnings));
  assert.strictEqual(shortfallWarnings(out.best.warnings.concat(out.notes || [])).length, 0,
    JSON.stringify({ warnings: out.best.warnings, notes: out.notes }));
  const trunk = tree.plant.spans.filter(function (s) { return s.strands.length > 144; })[0];
  assert.ok(trunk, 'the trunk carries more than 144 strands');
  assert.strictEqual(trunk.cable, 'g652d-ribbon-216', 'the widest span must be one 216-fibre cable');
});

// A ladder of drop rungs only is a different fault, already refused by name: a span is not built by
// bundling drop cable (`dropClassRefusals`). The shortfall sentence must not restate it as a warning -
// one plant, one sentence about the same metres.
test('a bundled drop span stays a refusal, not a second sentence', function () {
  const out = design.synthesise(estate(108, 12), {
    headEnd: { lat: 51.4998, lon: -0.1002 },
    technology: 'active',
    ladder: ['g657a2-drop-2'],
    includeAllPlants: true
  }, registry);

  const tree = treeOf(out);
  assert.ok(tree, 'the active tree is still built and refused, not dropped');
  assert.strictEqual(tree.feasible, false, 'bundling drop cable is a refusal');
  assert.ok(tree.reasons.some(function (r) { return r.indexOf('bundling drop cable') !== -1; }),
    tree.reasons.join('; '));
  assert.strictEqual(shortfallWarnings(tree.warnings).length, 0,
    'the refusal already names the shape: ' + JSON.stringify(tree.warnings));
});

test('a design with no bundled span says nothing about the ladder', function () {
  const out = design.synthesise(estate(12, 4), {
    headEnd: { lat: 51.4998, lon: -0.1002 },
    technology: 'pon'
  }, registry);
  assert.ok(out.ok, JSON.stringify(out.notes));
  // A 12-house PON feeder carries at most 12 fibres: nothing here reaches 144, so the ladder is not
  // the subject of a single sentence.
  assert.strictEqual(shortfallWarnings(out.best.warnings).length, 0, JSON.stringify(out.best.warnings));
});

done();
