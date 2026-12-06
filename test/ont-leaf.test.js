'use strict';
// A customer end terminates the fibre: an ONT is a leaf of the tree.
//
// gh#308: nothing refused a span that leaves an ONT, so nine customers chained after one splitter
// validated clean, spent one port, budgeted ok nine times, and bought cable to houses the light
// never reaches. The chain is not a "mid-drawing" state like a cycle between closures - it has no
// traceable path per customer that the bill agrees with - so it is a contradiction, refused by
// name: the ONT, the span that leaves it, the node on the far end, and the remedy.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// The measurement in the issue: one 1:8 site fed from the OLT, then h1..h9 laid end to end,
// 40 m of drop between each pair.
function chained(count) {
  const nodes = [
    { id: 'olt', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
    { id: 'spl', type: 'splitter', model: 'plc-1x8-sca', name: 'S1' }
  ];
  const spans = [
    { id: 'feed', from: 'olt', to: 'spl', cable: 'g652d-loose-12', lengthM: 900 }
  ];
  let previous = 'spl';
  for (let index = 1; index <= count; index++) {
    const id = 'h' + index;
    nodes.push({ id: id, type: 'ont', model: 'gpon-ont-4ge', name: 'H' + index });
    spans.push({ id: 'd' + index, from: previous, to: id, cable: 'g657a2-drop-1', lengthM: 40 });
    previous = id;
  }
  return { nodes: nodes, spans: spans };
}

test('a chained customer is refused by name, not reported healthy', function () {
  const plant = chained(9);
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.ok, false, 'the chain must not validate clean');
  // h1..h8 each carry a span that leaves them; h9 is a genuine leaf. One refusal per customer that
  // has a span beyond it, and none for the last one.
  assert.strictEqual(result.errors.length, 8, result.errors.join(' | '));
  const first = result.errors[0];
  ['h1', 'd2', 'h2', 'attach'].forEach(function (needle) {
    assert.ok(first.indexOf(needle) !== -1, 'refusal should name ' + needle + ': ' + first);
  });
  assert.ok(first.indexOf('customer end') !== -1, first);
  assert.ok(result.errors.every(function (e) { return e.indexOf('has span') !== -1; }), result.errors.join(' | '));
  // Each refusal is charged to the customer that has the span beyond it - h1..h8 - not to the
  // genuine leaf at the end, which only ever appears as a far end.
  result.errors.forEach(function (e, index) { assert.ok(e.indexOf('ont "H' + (index + 1) + '" (h' + (index + 1) + ') has span') === 0, e); });
});

test('the refusal is an error even though a cycle is only a warning', function () {
  // SPEC §1 keeps "you may be mid-drawing" states as warnings because each customer still has one
  // traceable path. A chain does not: the budget walks through the ONTs in front of it, so the
  // drawing and the cable order describe different networks. The verdict is errors, not warnings.
  const result = engine.network.validate(chained(2), registry);
  assert.strictEqual(result.ok, false);
  assert.ok(result.warnings.every(function (w) { return w.indexOf('beyond it') === -1; }));
});

test('the two-span shape is one ONT plus one drop, so it stays valid', function () {
  const plant = chained(1);
  assert.deepStrictEqual(engine.network.validate(plant, registry).errors, []);
});

test('an isolated ONT is still a design in progress, only a warning', function () {
  // Degree zero is not a span beyond anything. The palette add-node flow writes exactly this and
  // must keep saving; the budget refuses it later, by name, on the signal page.
  const plant = chained(1);
  plant.nodes.push({ id: 'spare', type: 'ont', model: 'gpon-ont-4ge', name: 'Spare' });
  const result = engine.network.validate(plant, registry);
  assert.deepStrictEqual(result.errors, []);
  assert.ok(result.warnings.some(function (w) { return w.indexOf('"spare" is not connected') !== -1; }));
});

test('an active plant refuses a transceiver with a span beyond it too', function () {
  // The root picks the technology, not the shape: the customer end is an `ont` node with a
  // `transceiver` model, and the transceiver terminates the fibre the same way.
  const plant = {
    nodes: [
      { id: 'head', type: 'headend', model: 'qsfp-40g-lr4-10km', name: 'HE' },
      { id: 'a', type: 'ont', model: 'qsfp-40g-lr4-10km', name: 'A' },
      { id: 'b', type: 'ont', model: 'qsfp-40g-lr4-10km', name: 'B' }
    ],
    spans: [
      { id: 's1', from: 'head', to: 'a', cable: 'g652d-loose-12', lengthM: 800 },
      { id: 's2', from: 'a', to: 'b', cable: 'g652d-loose-12', lengthM: 800 }
    ]
  };
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.ok, false, JSON.stringify(result));
  assert.strictEqual(result.errors.length, 1);
  assert.ok(result.errors[0].indexOf('"A" (a)') !== -1, result.errors[0]);
  assert.ok(result.errors[0].indexOf('"s2"') !== -1, result.errors[0]);
  assert.ok(result.errors[0].indexOf('"B" (b)') !== -1, result.errors[0]);
});

test('the port walk is right to stop at an ONT - which is why validate is the gate', function () {
  // The measured false-health of gh#308, pinned so the reason for the refusal cannot be forgotten:
  // `capacity` spends one port (a port is spent where the fibre stops) and both budgets answer ok
  // (each traces the drops in front of it), so nothing in the numbers themselves is wrong. The
  // topology is, and `validate` is the only surface that can say so before the cable is ordered.
  const plant = chained(9);
  const cap = engine.network.capacity(plant, registry);
  assert.strictEqual(cap.splitterPorts[0].portsUsed, 1, 'one output, because the walk ends at h1');
  assert.strictEqual(cap.splitterPorts[0].overbooked, false);
  const rows = engine.network.allOntBudgets(plant, registry);
  assert.strictEqual(rows.length, 9);
  assert.ok(rows.every(function (row) { return row.result && row.result.verdict === 'ok'; }),
    JSON.stringify(rows.map(function (r) { return r.result && r.result.verdict; })));
});

test('the unnamed chain names ids, which is what an API caller greps for', function () {
  const plant = chained(3);
  plant.nodes.forEach(function (n) { delete n.name; });
  const result = engine.network.validate(plant, registry);
  assert.strictEqual(result.ok, false);
  assert.ok(result.errors[0].indexOf('ont "h1" has span "d2" beyond it, to "h2"') !== -1, result.errors[0]);
});

done();
