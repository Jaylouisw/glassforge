'use strict';
// The in-line ladder started at 24 splices and four cable entries (mufa-inline-24), so a one- or
// two-fibre drop joint - a repair between two drops, or a spur spliced onto a drop - was bought as a
// 24-splice, four-entry dome sized for a 24-fibre feeder, and on a strand there was nothing to buy at
// all. The PLP COYOTE Drop Cable Closure is the rung below it: a butt closure for drop cable, two
// cable entries, a factory 6-count single-fusion tray. These assertions hold the row to the
// SPECIFICATIONS table on catalogue page CO-CA-1004-17 and drive the engine to the two boundaries the
// figures set: a 6-fibre through-joint is exactly full, and a 12-fibre one is named.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;
const DROP_JOINT = 'coyote-drop-6';

test('the COYOTE row is 2 cable entries and a 6-splice butt tray', function () {
  const c = registry.get('closure', DROP_JOINT);
  // CO-CA-1004-17, SPECIFICATIONS: 'Splice Capacity (Maximum) - Single Fusion 6', 'Cable Ports 2',
  // 'Configuration Butt'; the kit contents list one '6 CT. Splice Tray for Single Fusion Splices'.
  assert.strictEqual(c.vendor, 'PLP', 'a vendor row, not a generic one');
  assert.strictEqual(c.type, 'inline', 'a butt joint of two cables, not a drop terminal');
  assert.strictEqual(c.ports, 2, 'two cable entries');
  assert.strictEqual(c.spliceCapacity, 6, 'the factory 6-count single-fusion block');
  assert.strictEqual(c.trays, 1, 'one splice tray in the kit');
  assert.ok(c.sourceUrl && c.sourceUrl.length > 0, 'a closure row that sizes a joint names its source');
  assert.ok(/8006876/.test(c.notes) && /8006914/.test(c.notes),
    'the filled and unfilled kit numbers are named, because only one of them may be buried');
});

test('it is a rung below the mufa, not a replacement for it', function () {
  // Ascending by capacity, then model name - the order engine/link.js names candidate boxes in.
  const ladder = registry.all('closure')
    .filter(function (c) { return c.type === 'inline' || c.type === 'mufa'; })
    .sort(function (a, b) { return a.spliceCapacity - b.spliceCapacity || (a.model < b.model ? -1 : 1); });
  assert.strictEqual(ladder[0].model, DROP_JOINT, 'smallest joint in the catalogue: ' + ladder[0].model);
  assert.strictEqual(ladder[0].spliceCapacity, 6, '6 splices is the bottom rung');
  // Before this row the bottom rung was 24 splices in a four-entry dome: 4 x the splices and twice
  // the cable entries for a joint that makes two.
  assert.strictEqual(ladder[1].model, 'mufa-inline-24', 'the next rung up: ' + ladder[1].model);
  assert.strictEqual(ladder[1].spliceCapacity, 24);
});

/** OLT -<cable>-> joint -<cable>-> handhole -<drop>-> ONT: every strand of the cable is spliced. */
function joint(closureModel, cable) {
  return {
    name: 'Drop joint',
    nodes: [
      { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'j1', type: 'closure', model: closureModel, name: 'Drop joint' },
      { id: 'hh1', type: 'closure', model: 'handhole-4', name: 'Handhole' },
      { id: 'ont1', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 1' }
    ],
    spans: [
      { id: 's1', from: 'olt1', to: 'j1', cable: cable, lengthM: 100 },
      { id: 's2', from: 'j1', to: 'hh1', cable: cable, lengthM: 100 },
      { id: 'sd', from: 'hh1', to: 'ont1', cable: 'g657a2-drop-1', lengthM: 40 }
    ]
  };
}

test('a 6-fibre drop joint sits exactly at this row capacity and raises nothing', function () {
  const plant = joint(DROP_JOINT, 'g657a2-drop-6');
  // 6 strands through 6 positions, and 2 cables into 2 entries: equal is quiet, past is named.
  assert.deepStrictEqual(network.designForOnt(plant, 'ont1', registry).notes, []);
  const v = network.validate(plant, registry);
  assert.strictEqual(v.ok, true, JSON.stringify(v.errors));
  assert.deepStrictEqual(v.warnings, []);
});

test('a 12-fibre joint in it is named with both numbers, and silent in the mufa', function () {
  const tooBig = network.designForOnt(joint(DROP_JOINT, 'g657a2-drop-12'), 'ont1', registry);
  assert.strictEqual(tooBig.notes.length, 1, JSON.stringify(tooBig.notes));
  assert.ok(tooBig.notes[0].indexOf('12 splices') !== -1, tooBig.notes[0]);
  assert.ok(tooBig.notes[0].indexOf('capacity 6') !== -1, tooBig.notes[0]);
  // The same joint is silent in the 24-splice mufa: this row takes the bottom of the ladder, it does
  // not take the rung above it.
  assert.deepStrictEqual(network.designForOnt(joint('mufa-inline-24', 'g657a2-drop-12'), 'ont1', registry).notes, []);
});

test('a third cable into the butt body is named - ports counts cables, and there are two', function () {
  // A spur spliced onto the drop: distribution in, drop out, spur out = 3 cables. The body is a butt
  // closure with two entries, so the engine must say so rather than buy it silently.
  const plant = joint(DROP_JOINT, 'g657a2-drop-2');
  plant.nodes.push({ id: 'hh2', type: 'closure', model: 'handhole-4', name: 'Hand 2' });
  plant.spans.push({ id: 's3', from: 'hh2', to: 'j1', cable: 'g657a2-drop-2', lengthM: 100 });
  plant.spans.push({ id: 's4', from: 'olt1', to: 'hh2', cable: 'g657a2-drop-2', lengthM: 100 });
  const warnings = network.validate(plant, registry).warnings.filter(function (w) {
    return w.indexOf('cables into') !== -1;
  });
  assert.strictEqual(warnings.length, 1, JSON.stringify(warnings));
  assert.ok(warnings[0].indexOf('3 cables into 2 ports') !== -1, warnings[0]);
});

done();
