'use strict';
// The catalogue's in-line joints were 48 (fosc-400a4), 96 (fosc-400b4 and fosc-450a4), 144 (fosc-450b6),
// 216 and 288 (fosc-600c), 504 (fosc-600d) and 576 (fosc-450d6). That is a size gap and a shape gap at
// the same number: the 17-cable bodies stopped at 144 splices, and the 192-seat body the 450 C6 fills
// was the 600 C's four-port gel block. A chamber where eight 48F duct ways arrive splices 8 x 48 / 2 =
// 192 strands - a box both wide enough (8 cables) and big enough (192 seats) did not exist. This suite
// holds the C6 to the guide's own numbers and to the two engine sentences it exists for.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;

test('the FOSC 450 C6 row is 8 trays of 24 splices on a 6-port multi-cable seal', function () {
  const c = registry.get('closure', 'fosc-450c6-inline-192');
  // CommScope FOSC 450 Product Ordering Guide, Sixth Edition, 'Closure Capacities and
  // Characteristics', column C6: single splice with SM12 modules 192, with SM6 modules 96, with FIST
  // modules 288, flat-matrix ribbon 864, rollable ribbon 1152; 11.5 in dia x 23 in long, 16 lb.
  // Eight C trays: 8 x 24 = 192, 8 x 12 = 96, 8 x 36 = 288.
  assert.strictEqual(c.type, 'inline', 'the job is an in-line joint, in a single-ended dome');
  assert.strictEqual(c.spliceCapacity, 192, '8 trays x 24 splices');
  assert.strictEqual(c.trays, 8, '192 / 24 per tray');
  // ports counts CABLES, not entry ports: the family page prints 'up to 16 drop cables in addition to a
  // feed-through cable' = 17, and the six entry ports are multi-cable gel blocks (PARTS.md rule).
  assert.strictEqual(c.ports, 17, '16 drop cables + one feed-through');
  assert.strictEqual(c.vendor, 'CommScope');
  assert.ok(c.sourceUrl && c.sourceUrl.length > 0, 'a closure row that sizes a joint names its source');
});

test('it is the smallest in-line closure that seats 192 splices and takes eight cables', function () {
  const inlines = registry.all('closure').filter(function (x) { return x.type === 'inline'; });
  // Both halves of the question, because the row exists for the pair: the 600 C holds 216 splices in
  // four ports, so a box chosen on capacity alone still cannot take the eight cables that made the
  // 192 splices.
  const fits = inlines.filter(function (x) { return x.spliceCapacity >= 192 && x.ports >= 8; })
    .sort(function (a, b) { return a.spliceCapacity - b.spliceCapacity || (a.model < b.model ? -1 : 1); });
  assert.ok(fits.length >= 1, 'no in-line closure both holds 192 splices and takes 8 cables');
  // Before this row the smallest such box was the 576-seat 450 D6 - 384 seats bought for a 192-splice
  // joint, in a 30 in dome.
  assert.strictEqual(fits[0].model, 'fosc-450c6-inline-192', 'smallest fitting in-line closure: ' + fits[0].model);
  assert.strictEqual(fits[0].spliceCapacity, 192, '192 is the first capacity at or above 192 with the ports');
});

/** One chamber where eight 48F cables arrive, each leg closed by a handhole and one drop. */
function chamber(closureModel) {
  const nodes = [
    { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
    { id: 'c1', type: 'closure', model: closureModel, name: 'Chamber' }
  ];
  const spans = [{ id: 'in', from: 'olt1', to: 'c1', cable: 'g652d-loose-48', lengthM: 1000 }];
  for (let i = 1; i <= 7; i++) {
    nodes.push({ id: 'n' + i, type: 'closure', model: 'handhole-4', name: 'Leg ' + i });
    spans.push({ id: 's' + i, from: 'c1', to: 'n' + i, cable: 'g652d-loose-48', lengthM: 200 });
  }
  nodes.push({ id: 'ont1', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 1' });
  spans.push({ id: 'd', from: 'n1', to: 'ont1', cable: 'g657a2-drop-1', lengthM: 40 });
  return { name: 'Chamber', nodes: nodes, spans: spans };
}

test('eight 48F cables in one chamber are 192 splices, and the 144-seat B6 is named for it', function () {
  // 8 x 48 = 384 strands; the box splices min(384/2, 384 - 48) = 192 of them.
  const r = network.designForOnt(chamber('fosc-450b6-inline-144'), 'ont1', registry);
  assert.strictEqual(r.notes.length, 1, JSON.stringify(r.notes));
  assert.ok(r.notes[0].indexOf('192 splices') !== -1, r.notes[0]);
  assert.ok(r.notes[0].indexOf('capacity 144') !== -1, r.notes[0]);
});

test('the 216-seat 600 C holds the splices and refuses the cables instead', function () {
  const r = network.designForOnt(chamber('fosc-600c-inline-216'), 'ont1', registry);
  assert.deepStrictEqual(r.notes, [], 'capacity is not the problem here: ' + JSON.stringify(r.notes));
  const v = network.validate(chamber('fosc-600c-inline-216'), registry);
  const about = v.warnings.filter(function (w) { return w.indexOf('"Chamber"') !== -1; });
  assert.strictEqual(about.length, 1, about.join(' | '));
  assert.ok(about[0].indexOf('8 cables into 4 ports') !== -1, about[0]);
});

test('this row takes the same eight cables and 192 splices without a note', function () {
  const r = network.designForOnt(chamber('fosc-450c6-inline-192'), 'ont1', registry);
  assert.deepStrictEqual(r.notes, [], JSON.stringify(r.notes));
  const v = network.validate(chamber('fosc-450c6-inline-192'), registry);
  // The leg handholes still carry 48 splices each - that is the fixture, not this box - so the claim
  // is that the chamber raises nothing at all: capacity and port count both fit.
  const about = v.warnings.filter(function (w) { return w.indexOf('"Chamber"') !== -1; });
  assert.deepStrictEqual(about, [], about.join(' | '));
});

done();
