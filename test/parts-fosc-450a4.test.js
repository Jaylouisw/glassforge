'use strict';
// The FOSC 450 family arrived here as a single row, the 144-splice B6, so the size the guide calls
// compact - the A4, four trays of 24 in a 19 in x 8 in, 6 lb dome - had no row at all. A 96-fibre
// through-joint (g652d-loose-96 is sold here for exactly that joint) was therefore bought either as
// fosc-400b4-inline-96, whose entry is heat-shrink sealed rather than the 450 family's re-usable gel
// block, or as the B6 with a third of its seats empty. This suite holds the row to the guide's own
// numbers and to the two engine behaviours it changes: it seats a 96F joint exactly, and its nine
// cables are eight drops plus the feed-through cable - the tenth cable is named.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const network = engine.network;
const link = engine.link;

test('the FOSC 450 A4 row is 4 trays of 24 splices on a 4-port multi-cable seal', function () {
  const c = registry.get('closure', 'fosc-450a4-inline-96');
  // CommScope FOSC 450 Product Ordering Guide, Sixth Edition, 'Closure Capacities and
  // Characteristics', column Type/Size A4: single splice with SM12 modules = 96, with SM6 modules =
  // 48, flat-matrix ribbon 144. Four trays, 24 splices a tray with SM12: 4 x 24 = 96, 4 x 12 = 48.
  assert.strictEqual(c.type, 'inline');
  assert.strictEqual(c.spliceCapacity, 96, '4 trays x 24 splices');
  assert.strictEqual(c.trays, 4, '96 / 24 per tray');
  // ports counts CABLES, not ports: the size states 'up to 8 drop cables in addition to a
  // feed-through cable' = 9, through four multi-cable entry ports (PARTS.md rule, five vs nine).
  assert.strictEqual(c.ports, 9, '8 drop cables + one feed-through cable');
  assert.strictEqual(c.vendor, 'CommScope');
  assert.ok(c.sourceUrl && c.sourceUrl.length > 0, 'a closure row that sizes a joint names its source');
});

test('it is the small end of the 450 family: the next row up is the 144-splice B6', function () {
  const family = registry.all('closure').filter(function (x) { return x.model.indexOf('fosc-450') === 0; })
    .sort(function (a, b) { return a.spliceCapacity - b.spliceCapacity || (a.model < b.model ? -1 : 1); });
  assert.ok(family.length >= 2, 'one row: ' + JSON.stringify(family.map(function (x) { return x.model; })));
  // 96 then 144: before this row the family's smallest box was 144, so a 96F joint bought 48 seats
  // it could never use.
  assert.strictEqual(family[0].model, 'fosc-450a4-inline-96');
  assert.strictEqual(family[0].spliceCapacity, 96);
  assert.strictEqual(family[1].model, 'fosc-450b6-inline-144');
  assert.strictEqual(family[1].spliceCapacity, 144);
});

/** OLT -<feeder>-> joint -<feeder>-> handhole -<drop>-> ONT: every strand of the cable is spliced. */
function joint(closureModel, cable) {
  return {
    name: 'Feeder joint',
    nodes: [
      { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'j1', type: 'closure', model: closureModel, name: 'Feeder joint' },
      { id: 'hh1', type: 'closure', model: 'handhole-4', name: 'Handhole' },
      { id: 'ont1', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 1' }
    ],
    spans: [
      { id: 's1', from: 'olt1', to: 'j1', cable: cable, lengthM: 900 },
      { id: 's2', from: 'j1', to: 'hh1', cable: cable, lengthM: 400 },
      { id: 'sd', from: 'hh1', to: 'ont1', cable: 'g657a2-drop-1', lengthM: 40 }
    ]
  };
}

test('a 96F through-joint sits exactly at this row capacity and raises nothing', function () {
  const r = network.designForOnt(joint('fosc-450a4-inline-96', 'g652d-loose-96'), 'ont1', registry);
  // 96 strands through 96 positions: engine/network.js checks inThisClosure > spliceCapacity, so
  // equal is quiet - the joint is the size of the box.
  assert.deepStrictEqual(r.notes, []);
});

test('the row keeps its place below the B6 in the smallest-that-fits order', function () {
  const inlines = registry.all('closure').filter(function (x) { return x.type === 'inline'; });
  const fits = inlines.filter(function (x) { return x.spliceCapacity >= 96; })
    .sort(function (a, b) { return a.spliceCapacity - b.spliceCapacity || (a.model < b.model ? -1 : 1); });
  // Three 96-splice boxes answer a 96F joint now - 3m-2178-xlb-6port, the heat-shrink 400 B4 and
  // this row - ordered on model name, not merit; this row stays below the 144 either way.
  assert.ok(fits[0].spliceCapacity === 96 && fits[1].spliceCapacity === 96 && fits[2].spliceCapacity === 96,
    'three 96-splice boxes: ' + fits.map(function (x) { return x.model; }).join(', '));
  assert.strictEqual(fits.map(function (x) { return x.model; }).indexOf('fosc-400b4-inline-96'), 1);
  assert.strictEqual(fits.map(function (x) { return x.model; }).indexOf('fosc-450a4-inline-96'), 2);
});

/** One feeder into the joint, then `drops` drop cables out of it to as many ONTs. */
function jointWithDrops(drops) {
  const nodes = [
    { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
    { id: 'j1', type: 'closure', model: 'fosc-450a4-inline-96', name: 'Joint' }
  ];
  const spans = [{ id: 's0', from: 'olt1', to: 'j1', cable: 'g652d-loose-96', lengthM: 500 }];
  for (let i = 1; i <= drops; i++) {
    nodes.push({ id: 'ont' + i, type: 'ont', model: 'gpon-ont-1ge', name: 'Casa ' + i });
    spans.push({ id: 'sd' + i, from: 'j1', to: 'ont' + i, cable: 'g657a2-drop-1', lengthM: 40 });
  }
  return { name: 'Joint drops', nodes: nodes, spans: spans };
}

function portWarnings(plant) {
  return network.validate(plant, registry).warnings.filter(function (w) {
    return w.indexOf('cables into') !== -1;
  });
}

test('eight drops plus the feeder are its nine cables, with no warning', function () {
  // 'Capacity of up to 8 drop cables in addition to a feed-through cable': 8 + 1 = 9 cables against
  // ports 9, so `touching > closure.ports` is equal and silent.
  assert.deepStrictEqual(portWarnings(jointWithDrops(8)), []);
});

test('the ninth drop is the tenth cable and is named with both numbers', function () {
  const w = portWarnings(jointWithDrops(9));
  assert.strictEqual(w.length, 1, 'one port warning: ' + JSON.stringify(w));
  assert.ok(w[0].indexOf('10 cables into 9 ports') !== -1, 'counts cables and portraits ports: ' + w[0]);
});

function p(lat, lon) { return { lat: lat, lon: lon }; }

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const M = p(51.5000, -0.0990);
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

// Two edge-disjoint legs through one chamber M: one interior joint on each leg. The ladder test below
// builds ONE leg (protection: 'single') because it asks how one joint of N splices is sized; two legs
// through this chamber are one closure sized for both legs' splices (gh#398,
// test/link-shared-chamber-closure.test.js), which is a different question.
function figureOfEight() {
  return { edges: [
    { id: 'a-upper', coords: [p(51.5000, -0.1020), p(51.5005, -0.1010), M] },
    { id: 'a-lower', coords: [p(51.5000, -0.1020), p(51.4995, -0.1010), M] },
    { id: 'b-upper', coords: [M, p(51.5005, -0.0970), p(51.5000, -0.0960)] },
    { id: 'b-lower', coords: [M, p(51.4995, -0.0970), p(51.5000, -0.0960)] }
  ] };
}

test('engine/link.js names this box for a 96-splice joint, after the 400 B4 and before the 144', function () {
  const r = link.design({ sites: { a: A, b: B }, network: figureOfEight(), optics: ER, protection: 'single', fibres: 96 }, registry);
  const warning = r.warnings.filter(function (w) { return w.indexOf('would carry 96 splices') !== -1; });
  assert.strictEqual(warning.length, 1, r.warnings.join(' | '));
  const named = warning[0].slice(warning[0].indexOf('inline closures that would:'));
  assert.ok(named.indexOf('fosc-450a4-inline-96 (96)') !== -1, 'must name the gel-sealed 96: ' + warning[0]);
  assert.ok(named.indexOf('fosc-400b4-inline-96') < named.indexOf('fosc-450a4-inline-96'),
    'the tie at 96 keeps model order: ' + named);
  assert.ok(named.indexOf('fosc-450a4-inline-96') < named.indexOf('fosc-450b6-inline-144'),
    '96 seats comes before 144: ' + named);
});

done();
