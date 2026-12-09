'use strict';
// A cycle is a plant `validate` warns about (SPEC section 1: the budget, the splice diagram and the
// BOM all describe one tree). The warning used to be a span-count comparison - "n nodes should have
// n - 1 spans" - and a count cannot see a cycle that a loose node hides: four nodes and three spans
// read as a tree whether they are "triangle plus an isolated ONT" or "chain plus a branch". The
// spans that close a cycle are named from the graph itself, so the planner is told which cable to
// remove instead of subtracting one number from another.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function cycleWithLooseOnt() {
  // n1 - n2 - n3 is the chain the ONT needs; s3 joins n1 straight to n3, so n1-n2-n3-n1 is a cycle.
  // Counted: 4 nodes, 3 spans - exactly `nodes - 1`, which is why the span-count warning was silent.
  return {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' },
      { id: 'n2', type: 'closure', model: 'mufa-inline-24' },
      { id: 'n3', type: 'ont', model: 'calix-803g' },
      { id: 'n4', type: 'ont', model: 'calix-803g' }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 900 },
      { id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 40 },
      { id: 's3', from: 'n1', to: 'n3', cable: 'g652d-loose-12', lengthM: 100 }
    ]
  };
}

test('a cycle hidden by an isolated node is named by the span that closes it', function () {
  const result = engine.network.validate(cycleWithLooseOnt(), registry);
  assert.deepStrictEqual(result.errors, []);
  assert.ok(result.warnings.some(function (w) { return w.indexOf('span "s3" closes a cycle') === 0; }),
    'the third span is the one that closes n1-n2-n3-n1: ' + JSON.stringify(result.warnings));
  // The loose ONT is still reported in its own words - the two faults are different.
  assert.ok(result.warnings.indexOf('node "n4" is not connected to the OLT') !== -1,
    'the isolated ONT keeps its own warning: ' + JSON.stringify(result.warnings));
});

test('the cycle span is bought by the BOM and absent from the path every loss figure follows', function () {
  // The consequence the warning exists for: the cable on s3 is ordered, while the OLT path the
  // budget and splice diagram describe is n1 -> n2 -> n3. One plant, two networks.
  const plant = cycleWithLooseOnt();
  const traced = engine.network.trace(plant, 'n3');
  assert.strictEqual(traced.spans.length, 2, 'the path to n3 crosses two spans, not three');
  const bom = engine.length.billOfMaterials(plant, registry);
  const bought = bom.lines.filter(function (line) { return line.span !== undefined; })
    .map(function (line) { return line.span; });
  assert.strictEqual(bought.indexOf('s3') !== -1, true, 'the BOM prices the span the path does not use: ' + bought.join(','));
});

test('a shortcut cycle is not told to remove a span it duplicates, because it duplicates none', function () {
  // n1-n2-n3-n1 has no duplicate: s3 shortcuts the two-span run through n2. The sentence used to end
  // "remove it, or the span it duplicates" for both shapes, so a planner fixing a triangle went
  // looking for a span the file does not hold. The remedy is still s3 - removing it keeps the tree -
  // but the reason has to be the one that is true.
  const result = engine.network.validate(cycleWithLooseOnt(), registry);
  const warning = result.warnings.filter(function (w) { return w.indexOf('closes a cycle') !== -1; })[0];
  assert.ok(warning.indexOf('the span it duplicates') === -1,
    'a triangle duplicates no single span: ' + warning);
  assert.ok(warning.indexOf('the run it shortcuts') !== -1, 'the run through the third node is named: ' + warning);
});

test('a parallel span is named as the cycle, not both', function () {
  const plant = {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' },
      { id: 'n2', type: 'ont', model: 'calix-803g' }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 300 },
      { id: 's2', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 300 }
    ]
  };
  const result = engine.network.validate(plant, registry);
  const named = result.warnings.filter(function (w) { return w.indexOf('closes a cycle') !== -1; });
  assert.strictEqual(named.length, 1, 'one span closes the cycle: ' + JSON.stringify(result.warnings));
  assert.ok(named[0].indexOf('span "s2"') === 0, 'the second of the two is the extra one: ' + named[0]);
  // The duplicate is named by id, because here there really is one span to point at: the remedy is
  // "delete s2", not "delete one of the two".
  assert.ok(named[0].indexOf('the span it duplicates ("s1")') !== -1,
    'the span it duplicates is named: ' + named[0]);
});

test('a tree, a branch and a loose node warn about no cycle', function () {
  const tree = {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' },
      { id: 'n2', type: 'splitter', model: 'plc-1x8-sca' },
      { id: 'n3', type: 'ont', model: 'calix-803g' },
      { id: 'n4', type: 'ont', model: 'calix-803g' },
      { id: 'n5', type: 'ont', model: 'calix-803g' }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 900 },
      { id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 40 },
      { id: 's3', from: 'n2', to: 'n4', cable: 'g657a2-drop-1', lengthM: 55 }
    ]
  };
  const result = engine.network.validate(tree, registry);
  assert.deepStrictEqual(result.errors, []);
  assert.deepStrictEqual(result.warnings.filter(function (w) { return w.indexOf('closes a cycle') !== -1; }), [],
    'a branch is not a cycle: ' + JSON.stringify(result.warnings));
});

done();
