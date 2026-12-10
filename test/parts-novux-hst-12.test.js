'use strict';
// The hardened splitter terminals jumped from eight drops (mst-8-splitter-hardened,
// optisheath-8-splitter-hardened, nine cables) straight to sixteen (ote2-16-splitter-hardened,
// seventeen cables). A 1:8 PON site with nine to twelve houses had no product to name: eight drops is
// one short, and the OTE2 is a 1:16 terminal - the port count right and the internal ratio wrong.
//
// CommScope NOVUX Prodigy HST-BCAJB0800NU000 is that terminal: twelve hardened adapters (eight
// behind a planar 1:8 splitter, four point-to-point), a toneable flat loose tube stub, no splice
// tray. These assertions hold the row to the P360 page and drive the engine to the boundaries the
// figures set: thirteen cables into thirteen ports, and a terminal chain that stays inside the page's
// 10.8 dB single-port maximum.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const BOX = 'novux-hst-12-splitter-hardened';
const EIGHT = 'mst-8-splitter-hardened';
const SIXTEEN = 'ote2-16-splitter-hardened';

// OLT - 500 m feeder - [splitter] - [1 m] - terminal - N x 40 m drops - ONT, the shape the other
// hardened-terminal suites use, so a number here can be compared with a number there.
function site(drops, opts) {
  const o = opts || {};
  const nodes = [{ id: 'a', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' }];
  const spans = [];
  if (o.splitter) {
    nodes.push({ id: 'sp', type: 'splitter', model: o.splitter, name: 'Splitter' });
    spans.push({ id: 's0', from: 'a', to: 'sp', cable: 'g652d-loose-12', lengthM: 500 });
    nodes.push({ id: 'box', type: 'closure', model: o.box || BOX, name: 'T' });
    spans.push({ id: 's1', from: 'sp', to: 'box', cable: 'g657a2-drop-1', lengthM: 1 });
  } else {
    // No splitter node: every drop is its own fibre from the OLT, so the feeder has to carry them
    // (24, not 12 - the 13-drop case below would otherwise be a box fanning more customers than its
    // cable can hold, which `validate` refuses; gh#1102). Same G.652.D attenuation either way, so
    // the 500 m budget figures are unchanged.
    nodes.push({ id: 'box', type: 'closure', model: o.box || BOX, name: 'T' });
    spans.push({ id: 's0', from: 'a', to: 'box', cable: 'g652d-loose-24', lengthM: 500 });
  }
  for (let i = 1; i <= drops; i++) {
    nodes.push({ id: 'o' + i, type: 'ont', model: 'gpon-ont-4ge', name: 'Casa ' + i });
    spans.push({ id: 'd' + i, from: 'box', to: 'o' + i, cable: 'g657a2-drop-1', lengthM: 40 });
  }
  return { name: 'Site', nodes: nodes, spans: spans };
}

function warnings(plant) {
  const result = network.validate(plant, registry);
  assert.ok(result.ok, 'over-ported is a warning, not a refusal: ' + result.errors.join('; '));
  return result.warnings;
}

function budget(opts) {
  return network.designForOnt(site(1, opts), 'o1', registry, { connectorModel: 'hardened-sc-apc-optitap' });
}

test('the row is a twelve-drop hardened terminal with a 1x8 splitter and thirteen cable entries', function () {
  const row = registry.get('closure', BOX);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, BOX + ' validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'no validator warnings');
  assert.strictEqual(row.vendor, 'CommScope', 'one vendor, named');
  assert.strictEqual(row.type, 'splitter-box', 'placed at a splitter site, never bought by size');
  // P360: Port quantity 12, Drop Port quantity 8, Multi-use Port quantity 4, Cable quantity 1.
  assert.strictEqual(row.ports, 12 + 1, 'twelve adapters plus the stub that feeds them');
  // The page prints no splice tray: the stub is jointed where the tray is.
  assert.strictEqual(row.spliceCapacity, 0, 'no tray stated, and 0 is how the engine reads that');
  assert.strictEqual(row.trays, 0);
  assert.ok(String(row.sourceUrl).indexOf('itemhst-bcajb0800nu000') !== -1, 'cites the P360 page');
  assert.ok(row.notes.indexOf('HST-BCAJB0800NU000') !== -1, 'names the product code');
  assert.ok(row.notes.indexOf('Prodigy') !== -1, 'names the drop plug the catalogue does not stock');
  assert.ok(row.notes.indexOf('hardened-sc-apc-optitap') !== -1, 'names the connector row it is priced with');
  assert.ok(row.notes.indexOf('plc-1x8-sca') !== -1, 'names the splitter node the box does not charge');
  assert.ok(row.notes.toLowerCase().indexOf('hand-select') !== -1, 'says no default moves to it');
  assert.ok(row.notes.toLowerCase().indexOf('actually purchased') !== -1,
    'says the figures are a page, not an install');
});

test('it is the twelve-drop rung between the eight-drop boxes and the sixteen-drop OTE2', function () {
  const boxes = registry.all('closure')
    .filter(function (c) { return c.type === 'splitter-box'; })
    .sort(function (a, b) { return a.ports - b.ports || (a.model < b.model ? -1 : 1); });
  const twelve = boxes.filter(function (b) { return b.ports === 13; });
  assert.deepStrictEqual(twelve.map(function (b) { return b.model; }), [BOX],
    'the only twelve-drop hardened terminal in the catalogue');
  // The rungs either side, by cable count: nine below (8 drops + feeder), seventeen above.
  assert.strictEqual(registry.get('closure', EIGHT).ports, 9, 'eight drops + feeder = nine cables');
  assert.strictEqual(registry.get('closure', SIXTEEN).ports, 17, 'sixteen drops + feeder = seventeen');
  const nine = boxes.filter(function (b) { return b.ports === 9; }).map(function (b) { return b.model; });
  assert.deepStrictEqual(nine.sort(), ['mst-8-splitter-hardened', 'optisheath-8-splitter-hardened'],
    'two 9-cable hardened boxes sit below this row');
});

test('twelve drops plus the feeder is thirteen cables and silent; the thirteenth drop is the one over', function () {
  assert.deepStrictEqual(warnings(site(12)), [], '12 drops + 1 feeder = 13 cables into 13 ports');
  assert.deepStrictEqual(warnings(site(13)), ['closure "T" has 14 cables into 13 ports']);
  // Under a 1:16 the splitter is not what refuses the extra ONT, so the port count is the only thing
  // the warning can be about.
  assert.deepStrictEqual(warnings(site(13, { splitter: 'plc-1x16-sca' })),
    ['closure "T" has 14 cables into 13 ports']);
});

test('the hole was over-buying, not a refusal: twelve drops also fit the sixteen-port OTE2', function () {
  // 13 cables into 17 ports is silent, which is the point: a twelve-house 1:8 site was never refused,
  // it was quoted a 1:16 terminal with four sealed adapters nobody lights and the wrong ratio inside.
  assert.deepStrictEqual(warnings(site(12, { box: SIXTEEN })), []);
  assert.strictEqual(registry.get('closure', SIXTEEN).ports - 13, 4, 'four adapters bought dark');
  // And it does not fit the eight-drop box it used to be drawn on.
  assert.deepStrictEqual(warnings(site(12, { box: EIGHT })),
    ['closure "T" has 13 cables into 9 ports']);
});

test('the box buys capacity, not dB, and the catalogue chain stays inside its 10.8 dB ceiling', function () {
  // 540 m of fibre at 0.22 = 0.1188 dB, two matings at 0.16 = 0.32, one 0.1 dB splice for the 1 m tail.
  close(budget({}).odnLossDb, 0.539, 0.001, 'fibre 0.1188 + 2 matings 0.32 + one splice 0.1');
  // With plc-1x8-sca on the path: 9.03 split + 1.47 excess = 10.5 dB, plus its 1 m tail splice.
  close(budget({ splitter: 'plc-1x8-sca' }).odnLossDb, 11.139, 0.001, '0.5388 + 10.5 + 0.1');
  const chip = budget({ splitter: 'plc-1x8-sca' }).breakdown
    .filter(function (b) { return b.kind === 'splitter'; })
    .reduce(function (sum, b) { return sum + (b.db || 0); }, 0);
  close(chip, 10.5, 0.001, '9.03 split + 1.47 excess');
  // The P360 page prints splitter 10.4 dB maximum, terminal connectors 0.4 dB maximum and single
  // ports 10.8 dB maximum - and 10.4 + 0.4 = 10.8, so "single ports" is the splitter plus both
  // matings. The catalogue charges 10.5 for the splitter (0.1 over the sheet maximum) and
  // 2 x 0.16 for the matings: 10.82 dB of terminal against a 10.8 dB ceiling, 0.02 dB pessimistic.
  close((chip + 0.32) - 10.8, 0.02, 0.000001, 'the terminal chain is 0.02 dB outside the sheet maximum');
  close(chip - 10.4, 0.1, 0.000001, 'the splitter node is 0.1 dB pessimistic against the sheet maximum');
});

done();
