'use strict';
// A closure has two limits and a plant could be saved past one of them in silence.
//
// `ports` is checked by `validate` (cables into the box) and `spliceCapacity` was checked only when
// an ONT path was budgeted: the note landed in `budgets[].result.notes`, which no save gate reads
// and the printed plan - the page a crew takes to site - never prints. So a 48-fibre cable dragged
// through a 12-splice handhole answered `GET /api/projects/:id` with no warning and printed
// "No errors and no warnings." beside a splice schedule that counted the strands in that box.
// The two surfaces now share one sentence from `closureSpliceOverload`, so they cannot count one
// box two ways.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;

// handhole-4 holds 12 splices (parts/closure/handhole-4.json); 48 fibres through it is four times
// its capacity. The tail box is fed by a one-fibre drop, so it holds the drop splice alone and is
// not named - the same rule that keeps a 12-fibre feeder's last handhole at capacity (13 x 12
// through splices is 12, not 13; see test/closure-capacity.test.js).
function plant(maxFibres) {
  return {
    id: 'p-overstuffed',
    name: 'Over-stuffed',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'n2', type: 'closure', model: 'handhole-4', name: 'Handhole 1' },
      { id: 'n3', type: 'closure', model: 'handhole-4', name: 'Handhole 2' },
      { id: 'n4', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 1' }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: maxFibres, lengthM: 300 },
      { id: 's2', from: 'n2', to: 'n3', cable: maxFibres, lengthM: 300 },
      { id: 's3', from: 'n3', to: 'n4', cable: 'g657a2-drop-1', lengthM: 40 }
    ]
  };
}

test('48 fibres through a 12-splice handhole is a warning on the plant, not a silence', function () {
  const result = network.validate(plant('g652d-loose-48'), registry);
  assert.strictEqual(result.ok, true, 'a full box is a warning, not a contradiction: ' + result.errors.join('; '));
  assert.strictEqual(result.warnings.length, 1, JSON.stringify(result.warnings));
  // min(48, 48) = 48 splices at Handhole 1; Handhole 2 joins 48 fibres to a 1-fibre drop.
  assert.strictEqual(result.warnings[0],
    'closure "Handhole 1" would carry 48 splices, capacity 12');
});

test('the warning and the budget row are one sentence about one box', function () {
  // `project.check` is the list `PUT`, `/ops` and the printed plan's Checks section print, and the
  // budget row's `notes` is what the signal page has always had. Same text or one surface is lying.
  const checked = engine.project.check(plant('g652d-loose-48'), registry);
  const row = network.designForOnt(plant('g652d-loose-48'), 'n4', registry);
  assert.strictEqual(row.notes.length, 1, JSON.stringify(row.notes));
  assert.strictEqual(checked.warnings[0], row.notes[0]);
});

test('a box exactly at capacity is not over it', function () {
  // 12 fibres through a handhole-4 is 12 splices into 12: 'would carry' starts above the tray count.
  const result = network.validate(plant('g652d-loose-12'), registry);
  assert.deepStrictEqual(result.warnings, []);
});

test('a bundled span enters the box with every cable it runs', function () {
  // handhole-4 has four ports, so `2 x 12` is two cables (inside the port count) and 24 fibres at
  // the tray - twice its twelve splices. Counting the span once read 12 and said nothing.
  const bundled = plant('g652d-loose-12');
  bundled.spans[0].bundles = 2;
  bundled.spans[1].bundles = 2;
  const result = network.validate(bundled, registry);
  assert.strictEqual(result.ok, true, 'ports and splices are both limits of the box, both warnings');
  assert.deepStrictEqual(result.warnings, ['closure "Handhole 1" would carry 24 splices, capacity 12']);
});

done();
