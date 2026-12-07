'use strict';
// A joint named inside a span buys cable and reaches no verdict, and the plant said nothing (gh#415).
//
// `span.splices` and `span.closures` are read by exactly one consumer: `length.billOfMaterials`,
// which buys 30 m a splice and 20 m a closure. The optical budget reads the other evidence - one
// splice per closure *node* on the path (SPEC 3) - and the splice sheet has a row only at a node.
// Measured on `main` at 3caa619: a 10 km span declaring `splices: 5, closures: 2` bought 10490 m
// (10000 x 1.03 + 5 x 30 + 2 x 20) and answered ODN 2.8 dB, the same figure with the counts removed.
// So the
// two derived answers read one plant's joints from different evidence and no surface said so.
//
// The fix is the reporting half, the shape gh#280 used for the ladder ceiling: one warning per span,
// naming the figures, what is priced and what is not, and the model that does charge the loss. No
// number moves - whether a declared count is a loss event is a decision for SPEC 3, not for a
// validator - and the tests below pin both halves of the disagreement: the warning, the unchanged
// ODN, and the 80 m the BOM really does buy.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** The sentences this rule writes, picked out of a plant's other warnings by their own verb. */
function declaredWarnings(result) {
  return result.warnings.filter(function (w) { return w.indexOf(' declares ') !== -1; });
}

/** OLT -> ONT over `lengthM`; the counts are the only thing the two callers read differently. */
function plant(counts, lengthM) {
  const span = { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: lengthM === undefined ? 20000 : lengthM };
  if (counts) Object.assign(span, counts);
  return {
    name: 'Joints in a span',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa' }
    ],
    spans: [span]
  };
}

test('a span that declares splices and closures is named by the plant, with what is and is not priced', function () {
  const result = engine.network.validate(plant({ splices: 2, closures: 1 }), registry);
  assert.strictEqual(result.ok, true, 'a joint inside a span is real, so it is a warning, not an error: ' +
    result.errors.join('; '));
  // The rates named are the BOM's defaults; the 80 m they come to is pinned by the BOM test below.
  // The plant's other warning here is the drop-class one (a 20 km distribution span into a
  // customer), so the sentence is picked out by the word it is the only one to use.
  assert.deepStrictEqual(declaredWarnings(result), [
    'span "s1" declares 2 splices and 1 closure - the bill of materials reserves cable for them ' +
    '(30 m per splice and 20 m per closure by default), but the optical budget charges a splice ' +
    'only for a closure node on the path and the splice sheet has a row only at a node, so the ' +
    'cable is bought and their loss is in no verdict: draw the joint as a closure node, or drop ' +
    'the count'
  ]);
});

test('the budget really does ignore the count, which is what the warning is about', function () {
  // 20 km at 1490 nm is 20000 x 0.22 / 1000 = 4.40 dB, plus the two sc-apc connectors that end the
  // path at 0.30 each = 0.60: 5.00 dB, identical with and without the counts.
  const without = engine.network.designForOnt(plant(null), 'n2', registry);
  const declared = engine.network.designForOnt(plant({ splices: 2, closures: 1 }), 'n2', registry);
  assert.strictEqual(without.odnLossDb, 5, '4.40 fibre + 0.60 connectors, and no splice for a count');
  assert.strictEqual(declared.odnLossDb, without.odnLossDb,
    'the count is met by the BOM only; if this ever differs, the warning says the wrong thing');
  assert.strictEqual(without.breakdown.filter(function (line) { return line.kind === 'splice'; }).length, 0,
    'no splice line appears for a span count');
});

test('the bill of materials really does buy the metres, which is the other half of the pair', function () {
  // 20000 m + 3% = 20600 m; plus 2 x 30 m + 1 x 20 m = 80 m -> 20680 m.
  const withCount = engine.length.billOfMaterials(plant({ splices: 2, closures: 1 }), registry);
  const without = engine.length.billOfMaterials(plant(null), registry);
  assert.strictEqual(withCount.lines[0].designM, 20680);
  assert.strictEqual(without.lines[0].designM, 20600);
  assert.strictEqual(withCount.lines[0].designM - without.lines[0].designM, 80,
    'the purchase order adds exactly the 80 m the warning is about');
});

test('a list of splices counts by its length, the way the BOM counts it', function () {
  const result = engine.network.validate(plant({
    splices: [{ model: 'fusion' }, { model: 'mechanical' }], closures: []
  }), registry);
  const mine = declaredWarnings(result);
  assert.strictEqual(mine.length, 1, JSON.stringify(result.warnings));
  assert.ok(mine[0].indexOf('declares 2 splices -') !== -1, mine[0]);
  assert.ok(mine[0].indexOf('30 m per splice and 20 m per closure by default') !== -1,
    'a list of splices is counted by its length: ' + mine[0]);
});

test('a zero count is no joint, and an auto-designed plant sets none', function () {
  assert.deepStrictEqual(declaredWarnings(engine.network.validate(plant({ splices: 0, closures: 0 }), registry)), []);

  // The builders set no span counts (`bomOf` prices `splices: 0, closures: 0`), so a synthesised
  // plant must not gain a warning about a joint nobody declared.
  const estate = [];
  for (let i = 0; i < 4; i++) estate.push({ lat: 51.5, lon: -0.1 + i * 0.0002 });
  const made = engine.design.synthesise(estate, { headEnd: { lat: 51.4998, lon: -0.1002 } }, registry);
  assert.strictEqual(made.ok, true, JSON.stringify(made.notes));
  assert.deepStrictEqual(declaredWarnings(engine.network.validate(made.plant, registry)), [],
    'an auto-designed span carries no count, so it carries no warning');
});

done();
