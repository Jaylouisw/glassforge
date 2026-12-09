'use strict';
// The catalogue's splice joints covered 6 splices (coyote-drop-6), 24 (mufa-inline-24), 48
// (fosc-400a4-inline-48, six cable entries) and up. A 48-splice box that also takes a feeder in and
// out plus six drops - the pedestal/handhole joint 3M sells the 2178-XSB for, "particularly for FTTP
// applications" - had no row: the A4's 48 splices come with six entries, so one feeder pair and six
// drops is eight cables into six ports and the plant warned about a box built for exactly that. This
// suite holds the row to the two limits it publishes, because they disagree at that shape (eight
// cables fit, 54 splices do not) and a row that hides one is the false alarm it was added to remove.
const { test, assert, done } = require('./harness');

const engine = require('../engine');
const registry = engine.createRegistry();
const network = engine.network;

const BOX = '3m-2178-xsb-6port';

/**
 * OLT -> feeder -> Joint A -> the same cable -> Joint B -> one drop -> one ONT, plus `drops`
 * single-fibre drops straight off Joint A. `feeder` is the cable on both sides of the joint under
 * test, so a through-joint of that cable splices each strand once per cable end: 12F is 24 splices,
 * 24F is 48. Joint B is a 96-splice box so only Joint A's warnings are ever in play.
 */
function joint(feeder, drops) {
  const nodes = [
    { id: 'olt1', type: 'olt', model: 'gpon-c-plus-32', name: 'OLT' },
    { id: 'box1', type: 'closure', model: BOX, name: 'Joint A' },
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

test('the 2178-XSB row is a butt joint with a 6-port drop grommet: 8 cable entries, 48 splices', function () {
  const c = registry.get('closure', BOX);
  assert.ok(c, 'the row loads from parts/closure/' + BOX + '.json');
  assert.strictEqual(c.kind, 'closure');
  assert.strictEqual(c.vendor, '3M', 'a vendor row, not a generic one');
  // Butt splicing only, per 78-8135-0094-5-K: the vocabulary's splice-joint type, as coyote-drop-6.
  assert.strictEqual(c.type, 'inline', 'a splice joint, not a drop terminal');
  // Two 1 in ports + six drop entries through the 1.4 in multiport grommet (section 5: three a side).
  assert.strictEqual(c.ports, 8, '2 + 6 cable entries');
  // Two 3M 2532 trays x 24 single fusion = 48, the figure the instruction sheet prints.
  assert.strictEqual(c.spliceCapacity, 48, '48 single-fusion splices in two 2532 trays');
  assert.strictEqual(c.trays, 2);
  assert.ok(/^https:\/\//.test(c.sourceUrl), c.sourceUrl);
  assert.ok(c.notes.indexOf('78-8135-0094-5-K') !== -1, 'the instruction document is named in the note');
  assert.ok(c.notes.indexOf('replace this row') !== -1, 'the replacement caveat travels with it');
  // The 72-figure disagreement is disclosed rather than hidden.
  assert.ok(c.notes.indexOf('72') !== -1, 'the note says which other figure 3M prints, and why not 72');
});

test('it is the bottom rung of the ladder that takes eight cables: 48 splices, eight entries', function () {
  // The two limits are one row apart and the gap is the reason for this row:
  // fosc-400a4-inline-48 carries 48 splices at SIX entries, so a feeder pair plus six drops is
  // "8 cables into 6 ports" on a box sold for FTTP drop splicing.
  const joints = registry.all('closure').filter(function (c) {
    return c.type === 'inline' || c.type === 'mufa';
  });
  assert.ok(joints.length > 2, 'the joint ladder is in the catalogue');
  const a4 = registry.get('closure', 'fosc-400a4-inline-48');
  assert.strictEqual(a4.spliceCapacity, 48, 'the 48-splice rung this row complements');
  assert.strictEqual(a4.ports, 6, 'with six entries, which is the gap');
  // The rung, not a uniqueness claim about capacity: every joint that takes eight entries starts
  // at 48 splices, and this is the only one there - above it the 450 and 600 series take nine and
  // seventeen entries at 96 splices and up, which is four times the tray for a six-drop joint.
  const eight = joints.filter(function (c) { return c.ports >= 8; });
  const smallest = Math.min.apply(null, eight.map(function (c) { return c.spliceCapacity; }));
  assert.strictEqual(smallest, 48, 'eight entries do not exist below 48 splices: ' + smallest);
  assert.deepStrictEqual(eight.filter(function (c) { return c.spliceCapacity === smallest; }).map(function (c) { return c.model; }), [BOX],
    'the 48-splice box with eight entries, and only that one: ' + eight.map(function (c) { return c.model; }).join(', '));
});


test('eight cables fit the grommet kit and a ninth is named as over the ports', function () {
  // A box pairs cable ends, so the splice count is min(fibres/2, fibres - largest cable): a 12F
  // through-joint plus six drops is 30 ends, largest 12, min(15, 18) = 15 splices, well inside 48.
  // Only the entry count is in play here.
  assert.deepStrictEqual(atJointA(joint('g652d-loose-12', 6)), [],
    'feeder in, feeder out and six drops are 8 cables into 8 entries, and 15 splices into 48');
  const nine = atJointA(joint('g652d-loose-12', 7));
  assert.deepStrictEqual(nine, ['closure "Joint A" has 9 cables into 8 ports'],
    'a seventh drop is the ninth cable: ' + nine.join('; '));
});

test('48 splices is at capacity, not over it, and the 49th is named', function () {
  // Two 48F cables through the joint: 96 ends, largest 48, min(48, 48) = 48 splices - exactly the
  // two 2532 trays. Equal is at capacity, not over it.
  assert.deepStrictEqual(atJointA(joint('g652d-loose-48', 0)), [],
    'a 48F through-joint sits exactly at 48 splices and must not be refused');
  // One drop is 97 ends, still min(48, 49) = 48: the pairing rule's cap holds it at capacity.
  assert.deepStrictEqual(atJointA(joint('g652d-loose-48', 1)), [],
    'one drop still pairs inside the 48 the box holds');
  // Two drops are 98 ends, min(49, 50) = 49: the box is one splice over and the row says so.
  const over = atJointA(joint('g652d-loose-48', 2));
  assert.deepStrictEqual(over, ['closure "Joint A" would carry 49 splices, capacity 48'],
    'the 49th splice is named: ' + over.join('; '));
});

test('eight cables that do fit the ports can still overfill the tray, and the row says so', function () {
  // The FTTP shape the multiport grommet exists for: a 48F feeder through the box and six drops.
  // Eight cables into eight entries, so the ports check stays quiet - and 102 ends, largest 48,
  // min(51, 54) = 51 splices: the tray does not. The two limits are separate fields because they
  // fail apart, and a row that published only the friendly one would hide this plant's fault.
  const over = atJointA(joint('g652d-loose-48', 6));
  assert.deepStrictEqual(over, ['closure "Joint A" would carry 51 splices, capacity 48'],
    '48F through plus six drops: 51 splices, ports exactly full: ' + over.join('; '));
});

done();
