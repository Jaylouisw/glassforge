'use strict';
// An active candidate's label is a purchase instruction: it names the optic the row is built on, and the
// row is what `rationale` quotes ("Chosen: Active Ethernet, one cable per customer, 1 Gb/s ...").
//
// It named `active.cpeOptic` alone. For a duplex pair that is the whole truth - the same model sits at
// both ends - but a single-fibre (BiDi) pair is cross-handed: 1000BASE-BX10-U at the head end launches
// 1310 nm and hears 1490 nm, and its partner at the customer is the mirror image. A row that read
// "1 Gb/s 1G-BX10-D" therefore named the one model that cannot be used at the head end, and two of them
// cannot hear each other at all - which this engine refuses by name. Measured on main at a4b019d, a
// four-house BX10-U/-D estate: the chosen line read "Active Ethernet, one cable per customer, 1 Gb/s
// 1G-BX10-D", and `pointToPoint` with that model at both ends answered "the optics cannot hear each
// other: the head-end optic "sfp-1g-bx10-d" transmits at 1490 nm and hears at 1310 nm, the customer
// optic "sfp-1g-bx10-d" transmits at 1490 nm and hears at 1310 nm". A label that spells a pair the
// budget refuses is worse than no label: the table is where the optic gets bought from.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// Four houses 30-45 m apart just off the head end, as test/design-active-bidi-strands.test.js uses.
function fourHouses() {
  const pts = [];
  for (let i = 0; i < 4; i++) {
    pts.push({ label: 'h' + i, lat: 51.5000 + (i % 2) * 0.0003, lon: -0.1000 + Math.floor(i / 2) * 0.0003 });
  }
  return pts;
}
const HEAD = { lat: 51.49995, lon: -0.10005, type: 'headend' };

const BIDI = { headEndOptic: 'sfp-1g-bx10-u', cpeOptic: 'sfp-1g-bx10-d' };
const DUPLEX = { headEndOptic: 'sfp-plus-10g-lr-10km', cpeOptic: 'sfp-plus-10g-lr-10km' };

function design(pair) {
  const opts = {
    headEnd: HEAD, technology: 'active', includeAllPlants: true,
    active: { headEndOptic: pair.headEndOptic, cpeOptic: pair.cpeOptic,
      optics: [{ headEndOptic: pair.headEndOptic, cpeOptic: pair.cpeOptic }] }
  };
  const r = engine.design.synthesise(fourHouses(), opts, registry);
  assert.strictEqual(r.ok, true, 'the design is feasible: ' + JSON.stringify(r.candidates.map(function (c) { return c.reasons; })));
  return r;
}

test('a cross-handed pair is named whole: head-end optic, then the customer optic', function () {
  const r = design(BIDI);
  assert.strictEqual(r.candidates.length, 2, 'two active shapes for the one pair');
  for (const candidate of r.candidates) {
    // Both models are in the label, in the order the `settings` block reads them.
    assert.ok(candidate.label.indexOf('1G-BX10-U') !== -1,
      'the head-end optic is named: ' + candidate.label);
    assert.ok(candidate.label.indexOf('1G-BX10-D') !== -1,
      'the customer optic is named: ' + candidate.label);
    assert.ok(candidate.label.indexOf('1G-BX10-U') < candidate.label.indexOf('1G-BX10-D'),
      'head-end optic first, as `settings.headEndOptic` is read: ' + candidate.label);
    // One speed for the pair: the prefix is printed once, not once an end.
    assert.strictEqual(candidate.label.split('1 Gb/s').length - 1, 1,
      'the speed is stated once: ' + candidate.label);
    assert.strictEqual(candidate.label,
      candidate.technology === 'active-tree'
        ? 'Active Ethernet over a shared cable tree, 1 Gb/s 1G-BX10-U / 1G-BX10-D'
        : 'Active Ethernet, one cable per customer, 1 Gb/s 1G-BX10-U / 1G-BX10-D',
      'label of ' + candidate.technology);
    // The plant still holds one model at each end; the label now says so.
    const head = r.plant.nodes.filter(function (n) { return n.type === 'headend'; })[0];
    assert.strictEqual(head.model, BIDI.headEndOptic, 'the head end is the -U');
    assert.ok(r.plant.nodes.filter(function (n) { return n.type === 'ont'; })
      .every(function (n) { return n.model === BIDI.cpeOptic; }), 'every ONT is the -D');
  }
});

test('the label never spells a pair the budget refuses', function () {
  // The pair the old label named - the customer optic at both ends - is the one the budget refuses, so
  // no label may read as that pair. Driving the refusal keeps the two in step: if the engine ever
  // accepts two -D optics, this assertion is the one that has to change with it.
  throws(function () {
    engine.budget.pointToPoint({
      spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }],
      headEnd: { model: BIDI.cpeOptic }, cpe: { model: BIDI.cpeOptic }, marginDb: 3
    }, registry);
  }, 'cannot hear each other', 'two customer optics are refused by name');
  const r = design(BIDI);
  for (const candidate of r.candidates) {
    assert.ok(!/,\s*1 Gb\/s 1G-BX10-D$/.test(candidate.label),
      'the label is not the refused pair: ' + candidate.label);
  }
});

test('a duplex pair keeps the one model it has always printed', function () {
  const r = design(DUPLEX);
  const labels = r.candidates.map(function (c) { return c.label; }).sort();
  assert.deepStrictEqual(labels, [
    'Active Ethernet over a shared cable tree, 10 Gb/s PLUS-10G-LR-10KM',
    'Active Ethernet, one cable per customer, 10 Gb/s PLUS-10G-LR-10KM'
  ], 'both ends are the same model, so the pair is one name');
});

test('the rationale quotes the pair, because it quotes the label', function () {
  const r = design(BIDI);
  const chosen = r.rationale.filter(function (line) { return line.indexOf('Chosen: ') === 0; })[0];
  assert.ok(chosen, 'a rationale line was written');
  assert.ok(chosen.indexOf('1G-BX10-U / 1G-BX10-D') !== -1, 'the chosen line names the pair: ' + chosen);
});

done();
