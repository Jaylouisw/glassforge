'use strict';
// The catalogue's closure ladder ran 24 / 48 / 96 / 144 / 216 / 288 / 504 splices, and a joint can
// carry 576: four 288-fibre cables meeting in one chamber splice min(1152/2, 1152 - 288) = 576
// strands, which is engine/network.js's own pairing rule. Every in-line row read "capacity 504" or
// less, so a trunk chamber that exists in the catalogue's own cable range - g652d-ribbon-288 is sold
// for exactly that duct - could not be bought a box. This suite holds the FOSC 450 D6 row to the
// guide's numbers and to the joint it exists for.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;

test('the FOSC 450 D6 row is eight 72-splice trays on a six-port multi-cable seal', function () {
  const c = registry.get('closure', 'fosc-450d6-inline-576');
  // CommScope FOSC 450 Product Ordering Guide, Sixth Edition, 'Closure Capacities and
  // Characteristics', column D6: single splice with SM12 modules 576, SM6 modules 288, FIST modules
  // 768, flat-matrix ribbon 1728. Eight D-size trays: 8 x 72 = 576, 8 x 36 = 288.
  assert.strictEqual(c.type, 'inline');
  assert.strictEqual(c.spliceCapacity, 576, '8 trays x 72 splices');
  assert.strictEqual(c.trays, 8, '576 / 72 per tray');
  // ports counts CABLES, not ports: the family page states 'up to 16 drop cables in addition to a
  // feed-through cable' = 17, and the six entry ports are multi-cable gel blocks (PARTS.md rule).
  assert.strictEqual(c.ports, 17, '16 drop cables + one feed-through');
  assert.strictEqual(c.vendor, 'CommScope');
  assert.ok(c.sourceUrl && c.sourceUrl.length > 0, 'a closure row that sizes a joint names its source');
});

test('it is the smallest in-line closure that seats a 576-splice joint', function () {
  const inlines = registry.all('closure').filter(function (x) { return x.type === 'inline'; });
  const fits = inlines.filter(function (x) { return x.spliceCapacity >= 576; })
    .sort(function (a, b) { return a.spliceCapacity - b.spliceCapacity || (a.model < b.model ? -1 : 1); });
  assert.ok(fits.length >= 1, 'no in-line closure holds 576 splices');
  assert.strictEqual(fits[0].model, 'fosc-450d6-inline-576', 'smallest fitting in-line closure: ' + fits[0].model);
  assert.strictEqual(fits[0].spliceCapacity, 576, '576 is the first capacity at or above 576');
  // Before this row the rung below was 504 (fosc-600d-inline-504) - 72 splices short, so the joint
  // had no box at all. The assertion is the rung, not the row's rank, so a larger box added later
  // does not make it read as drift.
  const below = inlines.filter(function (x) { return x.spliceCapacity < 576; })
    .sort(function (a, b) { return b.spliceCapacity - a.spliceCapacity; });
  assert.strictEqual(below[0].spliceCapacity, 504, 'the rung below 576 is the 504: ' + below[0].model);
});

/** OLT -<288F>-> trunk chamber -<288F>-> three handholes: four 288F cables at the chamber. */
function trunk(closureModel) {
  return {
    name: 'Trunk chamber',
    nodes: [
      { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'j1', type: 'closure', model: closureModel, name: 'Trunk chamber' },
      { id: 'j2', type: 'closure', model: 'handhole-4', name: 'Handhole A' },
      { id: 'j3', type: 'closure', model: 'handhole-4', name: 'Handhole B' },
      { id: 'j4', type: 'closure', model: 'handhole-4', name: 'Handhole C' },
      { id: 'ont1', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 1' }
    ],
    spans: [
      { id: 's1', from: 'olt1', to: 'j1', cable: 'g652d-ribbon-288', lengthM: 900 },
      { id: 's2', from: 'j1', to: 'j2', cable: 'g652d-ribbon-288', lengthM: 400 },
      { id: 's3', from: 'j1', to: 'j3', cable: 'g652d-ribbon-288', lengthM: 300 },
      { id: 's4', from: 'j1', to: 'j4', cable: 'g652d-ribbon-288', lengthM: 200 },
      { id: 'sd', from: 'j2', to: 'ont1', cable: 'g657a2-drop-1', lengthM: 40 }
    ]
  };
}

test('a 576-splice trunk chamber sits exactly at this row capacity and raises nothing', function () {
  const r = network.designForOnt(trunk('fosc-450d6-inline-576'), 'ont1', registry);
  // 1152 fibres into four cables: min(1152 / 2, 1152 - 288) = 576 splices, equal to capacity, and
  // network.js warns only when the joint is larger than the box.
  assert.deepStrictEqual(r.notes, []);
});

test('the same 576-splice joint in the 504 reads one note - the hole was real', function () {
  const r = network.designForOnt(trunk('fosc-600d-inline-504'), 'ont1', registry);
  assert.strictEqual(r.notes.length, 1, JSON.stringify(r.notes));
  assert.ok(r.notes[0].indexOf('576 splices') !== -1, r.notes[0]);
  assert.ok(r.notes[0].indexOf('capacity 504') !== -1, r.notes[0]);
});

done();
