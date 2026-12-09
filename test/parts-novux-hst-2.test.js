'use strict';
// The hardened splitter terminals all start at four drops - optisheath-4-splitter-hardened (5 cables),
// its expansion sibling (6), mst-8-splitter-hardened and optisheath-8-splitter-hardened (9),
// ote2-16-splitter-hardened (17) - while engine/design.js ships the ratios 2..128 and the catalogue
// sells plc-1x2-sca as a cassette. A two-house spur at the end of a rural run therefore had no product
// to name: a 1:2 site was drawn in a four-drop OptiSheath with two adapters nobody lights, or in
// splitter-box-16, an indoor bulkhead a sealed drop assembly cannot mate to.
//
// CommScope NOVUX HST is the terminal for that site: 2 hardened full-size SC/APC drop adapters, a
// planar 1:2 splitter inside, a toneable flat loose tube stub, no splice tray. These assertions hold
// the row to the P360 page for HST-B2HAB1100NN000 and drive the engine to the boundaries the figures
// set: a two-drop site is exactly three cables into three ports, and the box's own 4.1 dB single-port
// maximum is a ceiling the catalogue splitter node and connector row stay inside.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const BOX = 'novux-hst-2-splitter-hardened';
const OPTI4 = 'optisheath-4-splitter-hardened';

// OLT - 500 m feeder - [splitter] - [1 m] - terminal - N x 40 m drops - ONT, the shape the other
// hardened-terminal tests use, so a number here can be compared with a number there.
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
    nodes.push({ id: 'box', type: 'closure', model: o.box || BOX, name: 'T' });
    spans.push({ id: 's0', from: 'a', to: 'box', cable: 'g652d-loose-12', lengthM: 500 });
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

test('the row is a two-drop hardened terminal with a 1x2 splitter and three cable entries', function () {
  const row = registry.get('closure', BOX);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, BOX + ' validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'no validator warnings');
  assert.strictEqual(row.vendor, 'CommScope', 'one vendor, named');
  assert.strictEqual(row.type, 'splitter-box', 'placed at a splitter site, never bought by size');
  // P360: Port quantity 2, Drop Port quantity 2, Splitter quantity 1, Stub Type Stub tail.
  assert.strictEqual(row.ports, 2 + 1, 'two drop adapters plus the stub that feeds them');
  // The page prints no splice tray: the stub is jointed where the tray is.
  assert.strictEqual(row.spliceCapacity, 0, 'no tray stated, and 0 is how the engine reads that');
  assert.strictEqual(row.trays, 0);
  assert.ok(String(row.sourceUrl).indexOf('itemhst-b2hab1100nn000') !== -1, 'cites the P360 page');
  assert.ok(row.notes.indexOf('HST-B2HAB1100NN000') !== -1, 'names the product code');
  assert.ok(row.notes.indexOf('hardened-sc-apc-optitap') !== -1, 'names the connector row it is priced with');
  assert.ok(row.notes.indexOf('plc-1x2-sca') !== -1, 'names the splitter node the box does not charge');
  assert.ok(row.notes.toLowerCase().indexOf('hand-select') !== -1, 'says no default moves to it');
  assert.ok(row.notes.toLowerCase().indexOf('actually purchased') !== -1,
    'says the figures are a page, not an install');
});

test('it is the bottom rung of the hardened splitter family, two drops below the OptiSheath', function () {
  const boxes = registry.all('closure')
    .filter(function (c) { return c.type === 'splitter-box'; })
    .sort(function (a, b) { return a.ports - b.ports || (a.model < b.model ? -1 : 1); });
  assert.strictEqual(boxes[0].model, BOX, 'smallest cable count in the class: ' + boxes[0].model);
  assert.strictEqual(boxes[0].ports, 3);
  // Before this row the bottom rung was 5 cables: two drop adapters nobody lights on a two-house spur.
  // The rung above the 3-port is still five cables, but it is now two vendors' twins: this suite used
  // to assert the OptiSheath was the only 5-cable box, and mst-4-splitter-hardened (gh#812-era, the
  // CommScope 4-port of the MST with Splitter family) sorts ahead of it on model id. Both are 5-port
  // rows, so the claim is the size of the rung, not one vendor's name.
  assert.strictEqual(boxes[1].ports, 5, 'the next rung up is five cables');
  const fives = boxes.filter(function (b) { return b.ports === 5; }).map(function (b) { return b.model; });
  assert.deepStrictEqual(fives, ['mst-4-splitter-hardened', OPTI4],
    'two 5-cable hardened boxes: the CommScope 4-port MST and the Corning 4-port OptiSheath');
});

test('two drops plus the feeder is three cables and silent; the third drop is the one over', function () {
  assert.deepStrictEqual(warnings(site(2)), [], '2 drops + 1 feeder = 3 cables into 3 ports');
  assert.deepStrictEqual(warnings(site(3)), ['closure "T" has 4 cables into 3 ports']);
  // Under a 1:16 the splitter is not what refuses the extra ONT, so the port count is the only thing
  // the warning can be about.
  assert.deepStrictEqual(warnings(site(3, { splitter: 'plc-1x16-sca' })),
    ['closure "T" has 4 cables into 3 ports']);
});

test('the hole was over-buying, not a refusal: the same site fits a four-drop OptiSheath', function () {
  // 3 cables into 5 ports is silent, which is the point: a two-house spur was never refused, it was
  // quoted a box with two sealed adapters nobody lights.
  assert.deepStrictEqual(warnings(site(2, { box: OPTI4 })), []);
  assert.strictEqual(registry.get('closure', OPTI4).ports - 3, 2, 'two adapters bought dark');
});

test('the box buys capacity, not dB, and the catalogue model stays inside its 4.1 dB ceiling', function () {
  // 540 m of fibre at 0.22 = 0.119 dB, two matings at 0.16 = 0.32, one 0.1 dB splice for the 1 m tail.
  close(budget({}).odnLossDb, 0.539, 0.001, 'fibre 0.119 + 2 matings 0.32 + one splice 0.1');
  // With plc-1x2-sca on the path: 3.01 split + 0.59 excess = 3.6 dB, plus its 1 m tail splice.
  close(budget({ splitter: 'plc-1x2-sca' }).odnLossDb, 4.239, 0.001, '0.539 + 3.6 + 0.1');
  const chip = budget({ splitter: 'plc-1x2-sca' }).breakdown
    .filter(function (b) { return b.kind === 'splitter'; })
    .reduce(function (sum, b) { return sum + (b.db || 0); }, 0);
  close(chip, 3.6, 0.001, '3.01 split + 0.59 excess');
  // The P360 page prints splitter 3.7 dB maximum and single ports 4.1 dB maximum, the latter being
  // the splitter plus both port matings. The catalogue charges 3.6 for the splitter (0.1 under the
  // sheet maximum) and 2 x 0.16 for the matings: 3.92 dB of terminal against a 4.1 dB ceiling.
  close(4.1 - (chip + 0.32), 0.18, 0.000001, 'the terminal chain is 0.18 dB inside the sheet maximum');
  close(3.7 - chip, 0.1, 0.000001, 'the splitter node is 0.1 dB conservative against the sheet maximum');
});

done();
