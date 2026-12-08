'use strict';
// A joint with three cables is a branch, and a branch splices every end it joins - not the smallest
// cable alone.
//
// `splicesAtClosure` reported `min(fibres at the box)`, which is right for the two-cable case it was
// written for (`engine/network.js`: a 12-fibre feeder closed by one drop holds one splice, not
// twelve) and wrong the moment a third cable arrives. Measured on this engine before the fix:
// OLT -24F- "Branch joint" (handhole-4, capacity 12) branching into two 12F legs validated clean and
// the budget row carried no note, while the box holds 24 splices - 24 strands in, 24 out, one splice
// each. The box read "at capacity" and a crew was sent to build a joint twice its tray.
//
// The rule, stated once: a splice joins two cable ends, so a box holding `total` strand-ends holds at
// most `total / 2` splices, and no more than `total - largest` (the largest cable's ends cannot
// splice with themselves). That is the number the two-cable rule already gave (min(a, b)). The
// dead-end rule is the one exception: one cable ends in the box, so every strand is spliced to a
// pigtail and the count is that cable's fibres.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;

/**
 * OLT -<feeder>-> j1 -> two legs, each ending at an ONT. `tail` is an optional drop straight off j1
 * (the third-cable branch case).
 */
function branch(feeder, leg1, leg2, tail) {
  const nodes = [
    { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
    { id: 'j1', type: 'closure', model: 'handhole-4', name: 'Branch joint' },
    { id: 'ont1', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 1' },
    { id: 'ont2', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 2' }
  ];
  const spans = [
    { id: 's1', from: 'olt1', to: 'j1', cable: feeder, lengthM: 400 },
    { id: 's2', from: 'j1', to: 'ont1', cable: leg1, lengthM: 120 },
    { id: 's3', from: 'j1', to: 'ont2', cable: leg2, lengthM: 130 }
  ];
  if (tail) {
    nodes.push({ id: 'ont3', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 3' });
    spans.push({ id: 's4', from: 'j1', to: 'ont3', cable: tail, lengthM: 40 });
  }
  return { name: 'Branch', nodes: nodes, spans: spans };
}

test('a 24-fibre feeder branching into two 12-fibre legs holds 24 splices, and a 12-splice handhole is named', function () {
  // 24 + 12 + 12 = 48 strand-ends; 48 / 2 = 24 splices (one per feeder strand), capacity 12.
  const result = network.validate(branch('g652d-loose-24', 'g652d-loose-12', 'g652d-loose-12'), registry);
  assert.strictEqual(result.ok, true, 'an over-stuffed box is a warning, not a contradiction: ' + result.errors.join('; '));
  const notes = result.warnings.filter(function (w) { return w.indexOf('would carry') !== -1; });
  assert.deepStrictEqual(notes, ['closure "Branch joint" would carry 24 splices, capacity 12'],
    'the box holds 24 splices, not the 12 the smallest cable carries: ' + JSON.stringify(result.warnings));
});

test('the same warning is on the budget row, from one sentence', function () {
  const plant = branch('g652d-loose-24', 'g652d-loose-12', 'g652d-loose-12');
  const row = network.designForOnt(plant, 'ont1', registry);
  assert.deepStrictEqual(row.notes, ['closure "Branch joint" would carry 24 splices, capacity 12'],
    'the signal tab and the save gate describe one box one way: ' + JSON.stringify(row.notes));
});

test('a third cable that is one drop does not make the box a one-splice joint', function () {
  // 24 + 12 + 1 = 37 ends. floor(37 / 2) = 18, and 37 - 24 = 13 is the tighter bound: the 24-fibre
  // feeder's own ends cannot splice with each other, so 13 splices - not 1 (the old min) and not 18.
  const plant = branch('g652d-loose-24', 'g652d-loose-12', 'g657a2-drop-1');
  const result = network.validate(plant, registry);
  const notes = result.warnings.filter(function (w) { return w.indexOf('would carry') !== -1; });
  assert.deepStrictEqual(notes, ['closure "Branch joint" would carry 13 splices, capacity 12'],
    'the drop cable is not the box: ' + JSON.stringify(result.warnings));
});

test('a two-cable joint counts what it counted before', function () {
  // 48 in, 48 out = min(48, 48): a 48-fibre through-joint is 48 splices, unchanged by this rule.
  const plant = {
    name: 'Through',
    nodes: [
      { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'j1', type: 'closure', model: 'mufa-inline-24', name: 'Mufa 1' },
      { id: 'ont1', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 1' }
    ],
    spans: [
      { id: 's1', from: 'olt1', to: 'j1', cable: 'g652d-loose-48', lengthM: 400 },
      { id: 's2', from: 'j1', to: 'ont1', cable: 'g652d-loose-48', lengthM: 400 }
    ]
  };
  assert.deepStrictEqual(network.validate(plant, registry).warnings,
    ['closure "Mufa 1" would carry 48 splices, capacity 24']);
});

test('a dead-end box still splices every strand to a pigtail', function () {
  // One cable ends in the box: 48 strands, 48 pigtails, 48 splices - the case the old "min" rule got
  // right and the pairing rule alone would answer as 24.
  const plant = {
    name: 'Dead end',
    nodes: [
      { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'j1', type: 'closure', model: 'handhole-4', name: 'Dead end' }
    ],
    spans: [{ id: 's1', from: 'olt1', to: 'j1', cable: 'g652d-loose-48', lengthM: 400 }]
  };
  assert.deepStrictEqual(network.validate(plant, registry).warnings,
    ['closure "Dead end" would carry 48 splices, capacity 12']);
});

test('the branch does not change the loss a strand pays', function () {
  // A strand meets one splice per closure however many cables share the box: the fix is a report
  // about the tray, not the budget. 1 closure on the path = 0.1 dB of splice.
  const r = network.designForOnt(branch('g652d-loose-24', 'g652d-loose-12', 'g652d-loose-12'), 'ont1', registry);
  const splice = r.breakdown.filter(function (b) { return b.kind === 'splice'; });
  assert.strictEqual(splice.length, 1, 'one splice line');
  close(splice[0].db, 0.1, 0.001, 'one through-splice at 0.1 dB');
});

done();
