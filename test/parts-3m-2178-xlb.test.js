'use strict';
// The 3M 2178 family had one body in the catalogue, the 48-splice 2178-XSB with a 6-port drop
// grommet. Its own suite ends on the shape that body cannot take: a 48F feeder through the joint plus
// six drops is eight cables into eight entries - exactly what the grommet kit is sold for - and 51
// splices, one over the two 2532 trays, so a six-drop aerial joint warned and bought a nine-entry
// FOSC 450 A4 for the tray rather than for its entries. 78-8135-0094-5-K prints the larger body that
// answers it, the 2178-XLB: the same two 1 in ports and one 1.4 in port, four 2532 trays instead of
// two, 96 single-fusion splices instead of 48. This suite holds the new row to the sheet and to the
// one plant it exists for.
const { test, assert, done } = require('./harness');

const engine = require('../engine');
const registry = engine.createRegistry();
const network = engine.network;

const BOX = '3m-2178-xlb-6port';
const XSB = '3m-2178-xsb-6port';

/**
 * OLT -> feeder -> Joint A -> the same cable -> Joint B -> one drop -> one ONT, plus `drops`
 * single-fibre drops straight off Joint A - the shape the XSB suite builds. Joint B is a 96-splice
 * box so only Joint A's warnings are ever in play.
 */
function joint(box, feeder, drops) {
  const nodes = [
    { id: 'olt1', type: 'olt', model: 'gpon-c-plus-32', name: 'OLT' },
    { id: 'box1', type: 'closure', model: box, name: 'Joint A' },
    { id: 'box2', type: 'closure', model: 'fosc-400b4-inline-96', name: 'Joint B' },
    { id: 'ont0', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 0' }
  ];
  const spans = [
    { id: 'f1', from: 'olt1', to: 'box1', cable: feeder, lengthM: 400 },
    { id: 'f2', from: 'box1', to: 'box2', cable: feeder, lengthM: 400 },
    { id: 'd0', from: 'box2', to: 'ont0', cable: 'g657a2-drop-1', lengthM: 40 }
  ];
  for (let i = 1; i <= drops; i++) {
    nodes.push({ id: 'ont' + i, type: 'ont', model: 'gpon-ont-1ge', name: 'Casa ' + i });
    spans.push({ id: 'd' + i, from: 'box1', to: 'ont' + i, cable: 'g657a2-drop-1', lengthM: 40 });
  }
  return { name: 'Joint A', nodes: nodes, spans: spans };
}

/** The sentences `network.validate` reports about Joint A, and nothing else. */
function atJointA(plant) {
  const r = network.validate(plant, registry);
  assert.deepStrictEqual(r.errors, [], 'the plant itself is valid: ' + r.errors.join('; '));
  return r.warnings.filter(function (w) { return w.indexOf('Joint A') !== -1; });
}

test('the 2178-XLB row is the same butt joint with four trays: 8 cable entries, 96 splices', function () {
  const c = registry.get('closure', BOX);
  assert.ok(c, 'the row loads from parts/closure/' + BOX + '.json');
  assert.strictEqual(c.kind, 'closure');
  assert.strictEqual(c.vendor, '3M', 'a vendor row, not a generic one');
  // Section 1.2: butt splicing in the same body - a splice joint, as coyote-drop-6 and the XSB are.
  assert.strictEqual(c.type, 'inline', 'a splice joint, not a drop terminal');
  // The same two 1 in ports + a 6-port grommet in the 1.4 in port, so the same eight entries.
  assert.strictEqual(c.ports, 8, '2 + 6 cable entries, unchanged from the XSB');
  // Four 3M 2532 trays x 24 single fusion = 96, the figure section 1.2 prints.
  assert.strictEqual(c.spliceCapacity, 96, '96 single-fusion splices in four 2532 trays');
  assert.strictEqual(c.trays, 4, 'four trays is the whole difference in capacity');
  assert.ok(/^https:\/\//.test(c.sourceUrl), c.sourceUrl);
  assert.ok(c.notes.indexOf('78-8135-0094-5-K') !== -1, 'the instruction document is named in the note');
  assert.ok(c.notes.indexOf('replace this row') !== -1, 'the replacement caveat travels with it');
  // The ribbon figure is stated with its arithmetic, not copied as a bare number.
  assert.ok(c.notes.indexOf('4 x 72 = 288') !== -1, '288 mass fusion is four trays of 72, said so');
});

test('the six-drop joint the 48-splice body refuses is inside this one, ports exactly full', function () {
  // A 48F feeder through the box plus six drops: 8 cables into 8 entries and 102 cable ends,
  // largest 48, min(51, 54) = 51 splices. The XSB names it; this row holds it.
  assert.deepStrictEqual(atJointA(joint(XSB, 'g652d-loose-48', 6)),
    ['closure "Joint A" would carry 51 splices, capacity 48'],
    'the smaller body is one splice over its two trays');
  assert.deepStrictEqual(atJointA(joint(BOX, 'g652d-loose-48', 6)), [],
    'four trays hold 51 splices, and eight cables fill eight ports exactly');
});

test('the body did not grow entries: a seventh drop is still the ninth cable', function () {
  const nine = atJointA(joint(BOX, 'g652d-loose-12', 7));
  assert.deepStrictEqual(nine, ['closure "Joint A" has 9 cables into 8 ports'],
    'more trays, same grommet: ' + nine.join('; '));
});

test('96 splices is at capacity, not over it, and the 97th is named', function () {
  // 96F through the joint is 192 ends, largest 96, min(96, 96) = 96 - exactly four trays.
  assert.deepStrictEqual(atJointA(joint(BOX, 'g652d-loose-96', 1)), [],
    'a 96F through-joint plus one drop is 96 splices and must not be warned about');
  // Two drops are 194 ends, min(97, 98) = 97: one over, and the row says which figure it broke.
  assert.deepStrictEqual(atJointA(joint(BOX, 'g652d-loose-96', 2)),
    ['closure "Joint A" would carry 97 splices, capacity 96'],
    'the 97th splice is named');
});

test('it is the only eight-entry inline closure above 48 splices, and the smallest that holds 51', function () {
  const joints = registry.all('closure').filter(function (c) {
    return c.type === 'inline' || c.type === 'mufa';
  });
  // Eight entries at 51+ splices, smallest first: this row, then the nine-entry 450 A4 at the same
  // tray, then the seventeen-entry bodies - so a six-drop joint no longer buys a bigger box for its
  // entry count. This list used to end at the 576-seat D6 because the 450 family's 17-cable ladder
  // stopped at 144; fosc-450c6-inline-192 now sits between them, held by test/parts-fosc-450c6.test.js,
  // so the catalogue's rung is named here rather than left out.
  const holds51 = joints.filter(function (c) { return c.ports >= 8 && c.spliceCapacity >= 51; })
    .sort(function (a, b) {
      return a.spliceCapacity - b.spliceCapacity || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0);
    });
  assert.deepStrictEqual(holds51.map(function (c) { return c.model; }),
    [BOX, 'fosc-450a4-inline-96', 'fosc-450b6-inline-144', 'fosc-450c6-inline-192',
      'fosc-450d6-inline-576'],
    'the eight-entry rung is this row, and only this row');
  assert.strictEqual(holds51[0].ports, 8, 'the row above it has nine entries');
});

done();
