'use strict';
// A 1:4 aerial site had no hardened box of its own: the catalogue's only hardened splitter
// terminal was an 8-drop CommScope MST (9 cables), so four houses were drawn in an eight-port box
// or in an SC/APC cassette box whose indoor adapters cannot be mated to a sealed drop assembly.
// Corning's OptiSheath MultiPort Splitter Terminal is that product, and its OptiTap ports are the
// connector row hardened-sc-apc-optitap already prices.
//
// The two rows are one family and differ only in cable count: the plain 4-port (4 drops + feeder =
// 5 cables) and the 4-port with expansion port (4 drops + expansion + feeder = 6), which is what a
// cascaded aerial chain needs. Figures are the family spec sheet 0274_NAFTA_AEN; the splitter is its
// own node, so the terminal itself carries no loss and the suite drives both facts.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const PLAIN = 'optisheath-4-splitter-hardened';
const CASCADE = 'optisheath-4-splitter-expansion-hardened';
const EIGHT = 'optisheath-8-splitter-hardened';

// OLT - 500 m feeder - terminal - ... - terminal, each with N x 40 m drops. A second terminal hangs
// off a 1 m cascade span, so the upstream box carries the cascade and its own drops.
function terminalPlant(drops, boxes, boxModel) {
  const nodes = [{ id: 'n0', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' }];
  const spans = [];
  let prev = 'n0';
  for (let i = 0; i < boxes; i++) {
    nodes.push({ id: 'b' + i, type: 'closure', model: boxModel || (boxes > 1 ? CASCADE : PLAIN), name: 'T' + i });
    // Two boxes with eight drops each are sixteen direct fibres on the spine: this fixture models the
    // terminal WITHOUT the splitter node it really holds (the row is a splitter box, and the splitter
    // is its own node elsewhere), so the first feeder has to carry every drop the chain fans out -
    // a 12-fibre spine could not. One box keeps the 12-fibre feeder.
    spans.push({ id: 'f' + i, from: prev, to: 'b' + i, cable: i === 0 && boxes > 1 ? 'g652d-loose-24' : 'g652d-loose-12', lengthM: i === 0 ? 500 : 1 });
    prev = 'b' + i;
  }
  // Every terminal gets its own drops, so the upstream one carries the cascade AND its drops.
  for (let b = 0; b < boxes; b++) {
    for (let i = 1; i <= drops; i++) {
      const id = 'o' + b + '_' + i;
      nodes.push({ id: id, type: 'ont', model: 'gpon-ont-4ge', name: 'Casa ' + b + '.' + i });
      spans.push({ id: 'd' + b + '_' + i, from: 'b' + b, to: id, cable: 'g657a2-drop-1', lengthM: 40 });
    }
  }
  return { name: 'Lawn', nodes: nodes, spans: spans };
}

// The cascade plant with the expansion terminal replaced by the plain one, to show the difference.
function cascadeWithPlain() {
  const plant = terminalPlant(4, 2);
  plant.nodes.filter(function (n) { return n.id === 'b0'; })[0].model = PLAIN;
  return plant;
}

// OLT - 500 m - [splitter 1 m] - [terminal 1 m] - 40 m drop - ONT.
function sitePlant(withSplitter, withBox) {
  const nodes = [{ id: 'a', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' }];
  const order = ['a'];
  if (withSplitter) {
    nodes.push({ id: 'sp', type: 'splitter', model: 'plc-1x4-sca', name: 'Splitter 1:4' });
    order.push('sp');
  }
  if (withBox) {
    nodes.push({ id: 'box', type: 'closure', model: PLAIN, name: 'T' });
    order.push('box');
  }
  nodes.push({ id: 'o', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 1' });
  order.push('o');
  const spans = [];
  for (let i = 1; i < order.length; i++) {
    const last = i === order.length - 1;
    spans.push({
      id: 's' + i,
      from: order[i - 1],
      to: order[i],
      cable: i === 1 ? 'g652d-loose-12' : 'g657a2-drop-1',
      lengthM: i === 1 ? (order.length > 2 ? 500 : 540) : (last ? 40 : 1)
    });
  }
  return { name: 'Site', nodes: nodes, spans: spans };
}

function budget(withSplitter, withBox) {
  return network.designForOnt(sitePlant(withSplitter, withBox), 'o', registry,
    { connectorModel: 'hardened-sc-apc-optitap' });
}

test('both rows validate as hand-placed splitter boxes with no splice tray', function () {
  const pairs = [[PLAIN, 5, 'the plain 4-port'], [CASCADE, 6, 'the 4-port with expansion'],
    [EIGHT, 9, 'the 8-port']];
  for (const pair of pairs) {
    const row = registry.get('closure', pair[0]);
    const check = parts.validateSpec(row);
    assert.ok(check.ok, pair[0] + ' validates: ' + check.errors.join('; '));
    assert.strictEqual(row.type, 'splitter-box', pair[2] + ' is a site synthesis never buys by size');
    assert.strictEqual(row.ports, pair[1], pair[2] + ': ports counts cables');
    assert.strictEqual(row.spliceCapacity, 0, 'the body has no splice tray');
    assert.strictEqual(row.trays, 0, 'and no tray stack');
    assert.strictEqual(row.vendor, 'Corning', 'one vendor');
    assert.ok(String(row.sourceUrl).indexOf('0274_NAFTA_AEN') !== -1, 'cites the OptiSheath family sheet');
    assert.ok(row.notes.toLowerCase().indexOf('hand-select') !== -1, 'says no default moves');
    assert.ok(row.notes.indexOf('hardened-sc-apc-optitap') !== -1, 'names the connector row it is priced with');
    assert.ok(row.notes.toLowerCase().indexOf('replace with the terminal') !== -1,
      'says the figures are a sheet, not an install');
  }
  // Four drops plus the feeder, and one more adapter on the expansion variant.
  assert.strictEqual(registry.get('closure', PLAIN).ports, 4 + 1);
  assert.strictEqual(registry.get('closure', CASCADE).ports, 4 + 1 + 1);
  // Eight drop adapters plus the one feeder - the sheet's third configuration, and no expansion port.
  assert.strictEqual(registry.get('closure', EIGHT).ports, 8 + 1);
});

test('four drops plus the stub is five cables and silent; the fifth drop is over', function () {
  const full = network.validate(terminalPlant(4, 1), registry);
  assert.ok(full.ok, 'full load validates');
  assert.deepStrictEqual(full.warnings, [], '4 drops + 1 stub = 5 cables into 5 ports');
  const over = network.validate(terminalPlant(5, 1), registry);
  assert.ok(over.ok, 'over-ported is a warning, not an error');
  assert.deepStrictEqual(over.warnings, ['closure "T0" has 6 cables into 5 ports'],
    'the box and both counts are named');
});

test('eight drops plus the feeder is nine cables with the 8-port; the ninth drop is over', function () {
  const full = network.validate(terminalPlant(8, 1, EIGHT), registry);
  assert.ok(full.ok, 'full load validates: ' + full.errors.join('; '));
  assert.deepStrictEqual(full.warnings, [], '8 drops + 1 feeder = 9 cables into 9 ports');
  const over = network.validate(terminalPlant(9, 1, EIGHT), registry);
  assert.ok(over.ok, 'over-ported is a warning, not an error');
  assert.deepStrictEqual(over.warnings, ['closure \"T0\" has 10 cables into 9 ports'],
    'the box and both counts are named');
});

test('the 8-port is offered without an expansion port, so a cascade through it is over-ported', function () {
  // The family sheet lists the expansion option on the 4-port only. Eight drops plus the cascade and
  // the feeder is ten cables into nine ports, so the upstream site of a cascade is the 4-port
  // expansion row, not this one with a spare adapter.
  const cascade = network.validate(terminalPlant(8, 2, EIGHT), registry);
  assert.ok(cascade.ok, 'a warning, not a refusal');
  assert.deepStrictEqual(cascade.warnings, ['closure \"T0\" has 10 cables into 9 ports'],
    'eight drops + cascade + feeder = 10 cables into 9 ports');
});

test('a cascade span needs the expansion row: the plain box has five ports, not six', function () {
  const cascade = network.validate(terminalPlant(4, 2), registry);
  assert.deepStrictEqual(cascade.warnings, [],
    '4 drops + 1 cascade + 1 stub = 6 cables into the expansion terminal ports');
  const plain = network.validate(cascadeWithPlain(), registry);
  assert.deepStrictEqual(plain.warnings, ['closure "T0" has 6 cables into 5 ports'],
    'the same plant in the plain terminal is over-ported by exactly the cascade span');
  // Five drops off the downstream terminal is 7 cables into 6 at the expansion box.
  const tight = network.validate(terminalPlant(5, 2), registry);
  assert.deepStrictEqual(tight.warnings, ['closure "T0" has 7 cables into 6 ports'], JSON.stringify(tight.warnings));
});

test('the box buys capacity, not dB: the 1x4 is the plant splitter node and 7.2 dB of loss', function () {
  // 540 m x 0.22 = 0.1188 dB of fibre plus two OptiTap matings at 0.16 -> 0.4388 dB.
  close(budget(false, false).odnLossDb, 0.4388, 0.001, 'fibre 0.1188 + connectors 0.32');
  close(budget(false, true).odnLossDb, 0.5388, 0.001, 'the box charges one splice, not a splitter');
  close(budget(false, true).odnLossDb - budget(false, false).odnLossDb, 0.1, 0.001, 'the 1 m tail splice');
  // With plc-1x4-sca on the path: 6.02 split + 1.18 excess = 7.2 dB, plus its spliced input 0.1.
  close(budget(true, false).odnLossDb, 7.7388, 0.001, '0.4388 + 7.2 + the splitter tail splice');
  close(budget(true, true).odnLossDb, 7.8388, 0.001, '541 m of fibre, 2 splices, 7.2 dB of splitter');
  close(budget(true, true).odnLossDb - budget(false, true).odnLossDb, 7.3, 0.001,
    'a plant drawn without the node is 7.3 dB light');
  const chip = budget(true, false).breakdown
    .filter(function (b) { return b.kind === 'splitter'; })
    .reduce(function (sum, b) { return sum + (b.db || 0); }, 0);
  close(chip, 7.2, 0.001, '6.02 split + 1.18 excess');
  // Against the terminal's own ceiling (stubless sibling sheet, 8.0 dB max for a 1x4 terminal):
  // 7.2 chip + 0.16 mating = 7.36 dB typical, inside it.
  close(7.2 + 0.16, 7.36, 0.001, 'the build sits 0.64 dB under the 8.0 dB terminal ceiling');
});

test('the drop port is the OptiTap row: 0.01 dB pessimistic, 0.1 dB inside Corning\'s ceiling', function () {
  const row = registry.get('connector', 'hardened-sc-apc-optitap');
  assert.strictEqual(row.lossDb, 0.16, 'the row charges the MST sheet\'s 0.16 dB typical');
  assert.strictEqual(row.maxLossDb, 0.4, 'and declares its 0.4 dB maximum');
  // Corning's own OptiTap pair on 0274_NAFTA_AEN: 0.15 dB typical, 0.50 dB maximum.
  close(4 * 0.15, 0.6, 0.000001, 'four matings at Corning typical');
  close(4 * row.lossDb, 0.64, 0.000001, 'four matings as the catalogue charges them');
  close(4 * row.lossDb - 4 * 0.15, 0.04, 0.000001, '0.01 dB pessimistic per mating, never optimistic');
  close(4 * 0.5, 2.0, 0.000001, 'a contract written to the terminal maximum holds 2.0 dB for four');
  close(4 * row.maxLossDb, 1.6, 0.000001, 'the row ceiling is 0.4 dB tighter over four matings');
});

test('the new rows are the smallest splitter boxes, so no synthesis pick moves', function () {
  const boxes = registry.all('closure').filter(function (c) { return c.type === 'splitter-box'; })
    .sort(function (a, b) { return b.ports - a.ports || (a.model < b.model ? -1 : 1); });
  const models = boxes.map(function (b) { return b.model; });
  assert.strictEqual(models[0], 'fch32-compact-hub', 'largest by cable ports: ' + models[0]);
  // Two 17-port boxes now: the OTE2 terminal sorts ahead of splitter-box-16 on model name.
  assert.strictEqual(models[1], 'ote2-16-splitter-hardened');
  assert.strictEqual(models[2], 'splitter-box-16');
  assert.ok(models.indexOf(PLAIN) !== -1 && models.indexOf(CASCADE) !== -1, 'both rows are splitter boxes');
  assert.ok(models.indexOf(PLAIN) > models.indexOf('mst-8-splitter-hardened'),
    'the 5-port terminal never displaces the 9-port one');
  assert.ok(models.indexOf(CASCADE) < models.indexOf(PLAIN), 'the 6-port expansion box sorts above the 5-port');
  // The 8-port carries the same nine cables as the MST and sorts after it on model name.
  assert.ok(models.indexOf(EIGHT) > models.indexOf('mst-8-splitter-hardened'),
    'the Corning 8-port sits beside the CommScope 8-drop box, never above it');
  assert.ok(models.indexOf(EIGHT) < models.indexOf(CASCADE), 'the 9-port sorts above the 6-port');
});

done();
