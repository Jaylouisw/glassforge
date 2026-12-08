'use strict';
// The budget pass walks a plant once, not once per customer.
//
// `trace` answered "the path from the root to this ONT" by rebuilding the node map and the adjacency
// list from the plant's two lists, then searching the whole tree - per ONT, per direction, per
// candidate. Measured on 2026-12-08 with `design.synthesise` over 400 addresses and a 60 x 60 street
// grid (7,080 edges): 6,234 ms, with `isEntry`, `adjacency`, `trace`'s `walk` and `splicesAtClosure`
// the top four entries of a CPU profile. `allOntBudgets` on a 1,200-ONT plant with ten closures on
// the shared path took 433-525 ms in two runs on this machine.
//
// One `plantIndex` per pass answers all of it: the node map and adjacency once, every path from one
// traversal (`parentEdges`), and every box's cable bucket in one pass over the spans. The contract is
// that the figures do not move - the rest of the suite is the other half of this test - and this file
// pins the three things the index can get wrong: it can be slow on a plant somebody drew, it can
// answer a different path, and it can count a box's cables differently from the per-box reader.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');
const network = engine.network;
const registry = engine.createRegistry();

/** A PON with `closures` closures in series and `onts` customers behind one 1:8 splitter. */
function chainPlant(closures, onts) {
  const nodes = [{ id: 'olt', type: 'olt', model: 'gpon-b-plus-8' }];
  const spans = [];
  let previous = 'olt';
  for (let i = 0; i < closures; i++) {
    nodes.push({ id: 'c' + i, type: 'closure', model: 'mufa-inline-24' });
    // 300 m of 12-fibre loose tube on every hop: 0.22 dB/km at 1490 nm, so 0.066 dB each.
    spans.push({ id: 's' + i, from: previous, to: 'c' + i, cable: 'g652d-loose-12', lengthM: 300,
      strands: [1, 2, 3, 4, 5, 6, 7, 8] });
    previous = 'c' + i;
  }
  nodes.push({ id: 'sp', type: 'splitter', model: 'fs-plc-1x8-bare' });
  // A bare cassette is spliced in, not patched: its tail is a splice and the 1:8 costs 10.2 dB.
  spans.push({ id: 'tail', from: previous, to: 'sp', cable: 'g657a2-drop-12', lengthM: 10,
    strands: [1, 2, 3, 4, 5, 6, 7, 8] });
  for (let i = 0; i < onts; i++) {
    nodes.push({ id: 'o' + i, type: 'ont', model: 'calix-803g' });
    // 20..50 m of 1-fibre drop: 0.22 dB/km, so 0.0044 .. 0.011 dB.
    spans.push({ id: 'd' + i, from: 'sp', to: 'o' + i, cable: 'g657a2-drop-1', lengthM: 20 + (i % 7) * 5,
      strands: [1] });
  }
  return { name: 'chain', nodes: nodes, spans: spans };
}

test('a 1,200-ONT plant is budgeted once, not once per customer', function () {
  const plant = chainPlant(10, 1200);
  const started = Date.now();
  const rows = network.allOntBudgets(plant, registry, {});
  const elapsed = Date.now() - started;
  assert.strictEqual(rows.length, 1200, 'every ONT has a row');
  assert.ok(rows.every(function (row) { return row.result && row.result.ok; }), 'every row budgets clean');
  // Ten closures at 0.066 dB + a 10 m tail at 0.0022 + a 20 m drop at 0.0044 + 11 splices (ten
  // closures and the bare cassette) at 0.10 + two connectors at 0.30 + the 1:8 at 10.20:
  // 0.66 + 0.0022 + 0.0044 + 1.10 + 0.60 + 10.20 = 12.5666, quoted to two places.
  close(rows[0].result.odnLossDb, 12.57, 0.02, 'the first customer ODN loss');
  // The pass took 433-525 ms with the plant rebuilt per ONT and 56-60 ms with one index per pass on
  // this machine. The ceiling has five times the second figure's headroom and still fails the first,
  // so it is a guard rather than a stopwatch: a runner slow enough to trip it is one where the
  // per-customer walk would take seconds.
  assert.ok(elapsed < 300, 'the budget pass over 1,200 ONTs took ' + elapsed + ' ms, over the 300 ms ceiling');
});

test('a shared index answers exactly what one ONT of its own trace answers', function () {
  const plant = chainPlant(4, 3);
  const rows = network.allOntBudgets(plant, registry, {});
  // The public, unindexed reader for the same ONT: same path, same breakdown, same notes. A row that
  // disagreed would be a budget page and a signal page quoting two figures for one customer.
  for (const id of ['o0', 'o1', 'o2']) {
    const row = rows.filter(function (r) { return r.ont === id; })[0];
    const own = network.designForOnt(plant, id, registry, {});
    assert.strictEqual(JSON.stringify(row.result), JSON.stringify(own), id + ' reads one budget');
  }
});

test('a plant with a cycle keeps the path both readers reported before the index', function () {
  // A cycle is a plant `validate` warns about, not one it refuses, and `/budget` still answers it: the
  // path has to stay the first one a depth-first search from the root reaches, which is the span list
  // the verdict was computed from before this pass existed. a -> b -> a is the cycle, and the ONT
  // hangs off b, so the path is olt, a, b, o1 - not a second time round through a.
  const plant = { nodes: [
    { id: 'olt', type: 'olt', model: 'gpon-b-plus-8' },
    { id: 'a', type: 'closure', model: 'mufa-inline-24' },
    { id: 'b', type: 'closure', model: 'mufa-inline-24' },
    { id: 'o1', type: 'ont', model: 'calix-803g' }
  ], spans: [
    { id: 's1', from: 'olt', to: 'a', cable: 'g652d-loose-12', lengthM: 100, strands: [1] },
    { id: 's2', from: 'a', to: 'b', cable: 'g652d-loose-12', lengthM: 100, strands: [1] },
    { id: 's3', from: 'b', to: 'a', cable: 'g652d-loose-12', lengthM: 100, strands: [1] },
    { id: 's4', from: 'b', to: 'o1', cable: 'g657a2-drop-1', lengthM: 50, strands: [1] }
  ] };
  const traced = network.trace(plant, 'o1').nodes.map(function (n) { return n.id; });
  assert.strictEqual(traced.join(','), 'olt,a,b,o1', 'trace keeps the first path');
  const row = network.allOntBudgets(plant, registry, {})[0];
  assert.strictEqual(row.result.path.map(function (n) { return n.id; }).join(','), traced.join(','),
    'the budget pass walks the path trace reports');
  // Two 100 m runs of 12-fibre (0.044 dB) + 50 m of drop (0.011) + the two closures the path crosses
  // (0.20) + one connector at each end (0.60) = 0.855 dB, and the figure is what says the cycle did
  // not double a loss.
  close(row.result.odnLossDb, 0.855, 0.02, 'the cyclic plant budgets the path once');
});

test('a box cables are counted the same by the plant-wide pass and by its own row', function () {
  // A 24-fibre feeder branching into two 12-fibre legs at a 12-splice handhole holds 24 splices
  // (`min(total / 2, total - largest)`), and the ONT behind a leg must be told once: the note is the
  // same sentence `validate` warns with. One cable per ONT is the per-box reader; the plant-wide pass
  // behind `allOntBudgets` must not answer a different tray.
  const plant = { nodes: [
    { id: 'olt', type: 'olt', model: 'gpon-b-plus-8' },
    { id: 'box', type: 'closure', model: 'handhole-4' },
    { id: 'sp', type: 'splitter', model: 'fs-plc-1x8-bare' },
    { id: 'o1', type: 'ont', model: 'calix-803g' }
  ], spans: [
    { id: 's1', from: 'olt', to: 'box', cable: 'g652d-loose-24', lengthM: 700, strands: [1, 2] },
    { id: 's2', from: 'box', to: 'sp', cable: 'g652d-loose-12', lengthM: 100, strands: [1, 2] },
    { id: 's3', from: 'box', to: 'o1', cable: 'g652d-loose-12', lengthM: 40, strands: [1, 2] }
  ] };
  const rows = network.allOntBudgets(plant, registry, {});
  const notes = (rows[0].result.notes || []).join(' | ');
  assert.ok(notes.indexOf('box') !== -1 && notes.indexOf('24 splices') !== -1, notes);
  const warnings = network.validate(plant, registry).warnings.join(' | ');
  assert.ok(warnings.indexOf('24 splices') !== -1, warnings);
});

done();
