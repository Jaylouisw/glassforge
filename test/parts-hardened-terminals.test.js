'use strict';
// A hardened splitter site is not an SC/APC cassette box: its drop ports are sealed hardened
// full-size SC/APC adapters, the 1x8 travels inside it, and the feed is a factory stub with no splice
// tray. CommScope's MST-0JRH00-A0500U sheet prints all of that; gh#542 added the hardened connector
// rows, and this suite pins the terminal they plug into plus the port connector the same sheet rates.
//
// The row is a `splitter-box`, not a `nap`: engine/design.js's CLOSURE_LADDER is the NAP ladder
// synthesis buys a junction from, and the guard in test/design-closure-ports.test.js (gh#344) holds
// every type-nap row to being the box synthesis picks at its own size - which a second 9-port NAP
// cannot be. A hardened terminal is a site a designer places, which is what this class is for
// (fch32-compact-hub is the other one). A plain hardened terminal with no splitter has no type of its
// own yet; that is a tracker decision, not a data one.
//
// The numbers are driven: `ports` through network.validate, the splitter rule through designForOnt,
// and the connector through the same four-mating fixture test/parts-hardened-connectors.test.js uses.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const BOX = 'mst-8-splitter-hardened';

// OLT - 500 m feeder - connectorised 1:8 - 40 m drop - ONT: four matings on the path.
const FOUR_MATINGS = {
  name: 'Four matings',
  nodes: [
    { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
    { id: 'n3', type: 'splitter', model: 'plc-1x8-sca-conn', name: 'Splitter 1:8' },
    { id: 'n5', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 1' }
  ],
  spans: [
    { id: 's1', from: 'n1', to: 'n3', cable: 'g652d-loose-12', lengthM: 500 },
    { id: 's2', from: 'n3', to: 'n5', cable: 'g657a2-drop-1', lengthM: 40 }
  ]
};

function budgetWith(connectorModel) {
  const opts = connectorModel ? { connectorModel: connectorModel } : {};
  return network.designForOnt(FOUR_MATINGS, 'n5', registry, opts);
}

function dbOf(result, kind) {
  return result.breakdown.filter(function (b) { return b.kind === kind; })
    .reduce(function (sum, b) { return sum + (b.db || 0); }, 0);
}

// OLT - 500 m - terminal - N x 40 m drops. One span into the box, one out per drop.
function terminalPlant(drops) {
  const nodes = [
    { id: 'n0', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
    { id: 'box', type: 'closure', model: BOX, name: 'MST' }
  ];
  const spans = [{ id: 's0', from: 'n0', to: 'box', cable: 'g652d-loose-12', lengthM: 500 }];
  for (let i = 1; i <= drops; i++) {
    nodes.push({ id: 'o' + i, type: 'ont', model: 'gpon-ont-4ge', name: 'Casa ' + i });
    spans.push({ id: 'd' + i, from: 'box', to: 'o' + i, cable: 'g657a2-drop-1', lengthM: 40 });
  }
  return { name: 'Lawn', nodes: nodes, spans: spans };
}

// OLT - 500 m - [splitter 1 m] - [terminal 1 m] - 40 m drop - ONT. Consecutive path nodes get a
// span: 500 m out of the OLT (540 m when it is the last hop), 1 m between middle nodes, 40 m to the
// ONT. The box is a pass-through, so with it and without it the fibre differs by the 1 m tail only.
function sitePlant(withSplitter, withBox) {
  const nodes = [{ id: 'a', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' }];
  const order = ['a'];
  if (withSplitter) {
    nodes.push({ id: 'sp', type: 'splitter', model: 'plc-1x8-sca', name: 'Splitter 1:8' });
    order.push('sp');
  }
  if (withBox) {
    nodes.push({ id: 'box', type: 'closure', model: BOX, name: 'MST' });
    order.push('box');
  }
  nodes.push({ id: 'o', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 1' });
  order.push('o');
  const spans = [];
  for (let i = 1; i < order.length; i++) {
    const last = i === order.length - 1;
    const lengthM = i === 1 ? (order.length > 2 ? 500 : 540) : (last ? 40 : 1);
    const cable = i === 1 ? 'g652d-loose-12' : 'g657a2-drop-1';
    spans.push({ id: 's' + i, from: order[i - 1], to: order[i], cable: cable, lengthM: lengthM });
  }
  return { name: 'Site', nodes: nodes, spans: spans };
}

test('the terminal validates as a hand-placed splitter box with no splice tray', function () {
  const row = registry.get('closure', BOX);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'row validates: ' + check.errors.join('; '));
  assert.strictEqual(row.type, 'splitter-box', 'a site synthesis does not buy by size');
  // 8 hardened drops plus the one stub cable that feeds them.
  assert.strictEqual(row.ports, 9, 'ports counts cables: 8 drops + the stub');
  assert.strictEqual(row.spliceCapacity, 0, 'the body has no splice tray');
  assert.strictEqual(row.trays, 0, 'and no tray stack');
  assert.strictEqual(row.vendor, 'commscope', 'one vendor');
  assert.ok(String(row.sourceUrl).indexOf('commscope') !== -1, 'cites the MST sheet');
  assert.ok(row.notes.toLowerCase().indexOf('hand-select') !== -1, 'says no default moves');
  assert.ok(row.notes.indexOf('hardened-sc-apc-optitap') !== -1, 'names the connector row it is priced with');
  assert.ok(row.notes.toLowerCase().indexOf('replace with the terminal and splitter actually purchased') !== -1,
    'says the figures are a sheet, not an install');
});

test('eight drops plus the stub is nine cables and silent; the ninth drop is over', function () {
  const full = network.validate(terminalPlant(8), registry);
  assert.ok(full.ok, 'full load validates');
  assert.deepStrictEqual(full.warnings, [], '8 drops + 1 stub = 9 cables into 9 ports');
  const over = network.validate(terminalPlant(9), registry);
  assert.ok(over.ok, 'over-ported is a warning, not an error');
  assert.deepStrictEqual(over.warnings, ['closure "MST" has 10 cables into 9 ports'],
    'the box and both counts are named');
});

test('the box buys capacity, not dB: the 1x8 is the plant splitter node and 10.5 dB of loss', function () {
  const bare = network.designForOnt(sitePlant(false, false), 'o', registry, {});
  const boxed = network.designForOnt(sitePlant(false, true), 'o', registry, {});
  const split = network.designForOnt(sitePlant(true, false), 'o', registry, {});
  const both = network.designForOnt(sitePlant(true, true), 'o', registry, {});
  // 540 m x 0.22 = 0.1188 dB of fibre plus two SC/APC matings 0.60 -> 0.719 dB. The boxed plant adds
  // one splice for the 1 m tail: 0.819. The box itself charges no loss.
  close(bare.odnLossDb, 0.719, 0.001, 'fibre 0.1188 + connectors 0.6');
  close(boxed.odnLossDb, 0.819, 0.001, 'the box charges one splice, not a splitter');
  close(boxed.odnLossDb - bare.odnLossDb, 0.1, 0.001, 'the 1 m tail splice');
  close(dbOf(boxed, 'splitter'), 0, 0.001, 'a closure holding a splitter is not the splitter');
  // With plc-1x8-sca on the path: 9.03 + 1.47 = 10.5 dB, plus its spliced input 0.1 -> 11.319.
  close(split.odnLossDb, 11.319, 0.001, '0.719 + 10.5 + the splitter tail splice');
  close(split.odnLossDb - bare.odnLossDb, 10.6, 0.001, 'a plant drawn without the node is 10.6 dB light');
  close(dbOf(split, 'splitter'), 10.5, 0.001, '9.03 split + 1.47 excess');
  close(both.odnLossDb - boxed.odnLossDb, 10.6, 0.001, 'the same 10.5 + 0.1 with the box in place');
  close(both.odnLossDb, 11.419, 0.001, '541 m of fibre, 2 splices, 10.5 dB of splitter');
});

test('a splitter key on the closure is refused by name, the sentence that sends you to the node', function () {
  const plant = sitePlant(false, true);
  plant.nodes.filter(function (n) { return n.id === 'box'; })[0].splitter = 'plc-1x8-sca';
  const v = network.validate(plant, registry);
  assert.strictEqual(v.ok, false, 'a closure carrying a splitter is refused');
  assert.strictEqual(v.errors.length, 1, JSON.stringify(v.errors));
  assert.ok(v.errors[0].indexOf('which this model does not read') !== -1, v.errors[0]);
  assert.ok(v.errors[0].indexOf('"type": "splitter"') !== -1, 'it names the fix: ' + v.errors[0]);
});

test('the CommScope port connector charges 0.16 dB typical and declares 0.4 dB maximum', function () {
  const row = registry.get('connector', 'hardened-sc-apc-optitap');
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'row validates: ' + check.errors.join('; '));
  assert.strictEqual(row.lossDb, 0.16, 'the sheet prints 0.16 dB typical - the figure charged');
  assert.strictEqual(row.maxLossDb, 0.4, 'the sheet prints 0.4 dB maximum - the ceiling');
  assert.strictEqual(row.polish, 'apc', 'hardened full-size SC/APC');
  assert.ok(row.notes.indexOf('maxLossDb') !== -1, 'the row says which field a contract reads');
  // Four matings: 4 x 0.16 = 0.64 here, 4 x 0.20 = 0.80 on the Clearfield row, 4 x 0.30 indoor.
  const optitap = budgetWith('hardened-sc-apc-optitap');
  close(dbOf(optitap, 'connector'), 0.64, 0.001, 'four matings at 0.16 dB');
  close(dbOf(budgetWith('hardened-sc-apc'), 'connector'), 0.8, 0.001, 'four matings at 0.20 dB');
  close(dbOf(budgetWith('sc-apc'), 'connector'), 1.2, 0.001, 'four matings at 0.30 dB');
  // 540 m x 0.22 = 0.1188 dB of fibre, 1:8 chip 10.5 dB, plus the matings.
  close(optitap.odnLossDb, 11.2588, 0.001, '0.1188 + 10.5 + 0.64');
  close(budgetWith('hardened-sc-apc').odnLossDb, 11.4188, 0.001, '0.1188 + 10.5 + 0.80');
  close(budgetWith('sc-apc').odnLossDb, 11.8188, 0.001, '0.1188 + 10.5 + 1.20');
  close(budgetWith('sc-apc').odnLossDb - optitap.odnLossDb, 0.56, 0.001,
    'the sealed terminal row is 0.56 dB off an indoor budget');
  // Against its own published ceiling the same path is 4 x 0.4 = 1.6 dB - the warranty figure, not the
  // design figure, which is why the row prints both and says which one to read.
  close(4 * row.maxLossDb, 1.6, 0.001, 'four matings at the published maximum');
});

test('nothing already budgeted moved: no connectorModel is still the indoor sc-apc pair', function () {
  const implicit = budgetWith(undefined);
  const explicit = budgetWith('sc-apc');
  close(implicit.odnLossDb, explicit.odnLossDb, 0.000001, 'absent connectorModel = sc-apc');
  close(dbOf(implicit, 'connector'), 4 * 0.3, 0.001, 'still 0.30 dB per mating');
});

done();
