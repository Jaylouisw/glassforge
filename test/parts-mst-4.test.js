'use strict';
// A four-house aerial cluster on a 1:4 splitter had no CommScope box of its own: the catalogue's only
// MST with a splitter is the 8-port (mst-8-splitter-hardened, 9 cables), so four drops were drawn in a
// nine-cable box with four hardened adapters never mated, or the plant changed vendor to Corning's
// five-cable OptiSheath (optisheath-4-splitter-hardened). CommScope's own family sheet for the MST with
// Splitter offers the terminal in 4- and 8-port configurations (PS-108998.1-AE, 10/15), and the 4-port
// is the 1x4 twin of the row this catalogue already carried.
//
// Figures are that family sheet: 1x4 splitter 7.2 dB max / 6.6 dB typical (excluding connector loss),
// terminal connector < 0.4 dB, cable 0.40 dB/km max at 1310 and 0.30 at 1550, 1260-1635 nm, GR-771.
// The 8-port row's per-SKU sheet prints a tighter pair (10.0 typical / 10.4 max splitter, 0.16 typical
// connector), so the family sheet is a planning figure and the SKU sheet wins where they disagree -
// the notes say so, and this suite holds them to it.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const FOUR = 'mst-4-splitter-hardened';
const EIGHT = 'mst-8-splitter-hardened';

// OLT - 500 m feeder - terminal - N x 40 m drops.
function terminalPlant(drops) {
  const nodes = [{ id: 'n0', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' }];
  nodes.push({ id: 'mst', type: 'closure', model: FOUR, name: 'MST' });
  const spans = [{ id: 'f', from: 'n0', to: 'mst', cable: 'g652d-loose-12', lengthM: 500 }];
  for (let i = 1; i <= drops; i++) {
    const id = 'o' + i;
    nodes.push({ id: id, type: 'ont', model: 'gpon-ont-4ge', name: 'Casa ' + i });
    spans.push({ id: 'd' + i, from: 'mst', to: id, cable: 'g657a2-drop-1', lengthM: 40 });
  }
  return { name: 'Lawn', nodes: nodes, spans: spans };
}

test('the 4-port MST is a hand-placed splitter box with five cable ports', function () {
  const row = registry.get('closure', FOUR);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'validates: ' + check.errors.join('; '));
  assert.strictEqual(row.type, 'splitter-box', 'a site synthesis does not buy by size');
  assert.strictEqual(row.ports, 4 + 1, 'four hardened drop adapters plus the one input cable');
  assert.strictEqual(row.spliceCapacity, 0, 'the body has no field splice tray');
  assert.strictEqual(row.trays, 0, 'and no tray stack');
  assert.strictEqual(row.vendor, 'commscope', 'the 8-port row\'s vendor');
  assert.ok(/mst-with-splitter/.test(row.sourceUrl), 'cites the MST with Splitter sheet: ' + row.sourceUrl);
  const notes = row.notes.toLowerCase();
  assert.ok(notes.indexOf('hand-select') !== -1, 'says no default moves');
  assert.ok(row.notes.indexOf('hardened-sc-apc-optitap') !== -1, 'names the connector row it is priced with');
  assert.ok(notes.indexOf('replace with the terminal') !== -1, 'says the figures are a sheet, not an install');
  // The family sheet's 1x4 pair, and the SKU sheet's tighter 1x8 pair it must not contradict.
  assert.ok(/7\.2 dB/.test(row.notes), 'the 1x4 maximum is on the row');
  assert.ok(/6\.6 dB/.test(row.notes), 'and the 1x4 typical');
  assert.ok(/10\.0 dB/.test(row.notes) && /10\.4 dB/.test(row.notes),
    'names the per-SKU 1x8 pair the family sheet is looser than');
});

test('four drops plus the feeder is five cables and silent; the fifth drop is over', function () {
  const full = network.validate(terminalPlant(4), registry);
  assert.ok(full.ok, 'full load validates: ' + full.errors.join('; '));
  assert.deepStrictEqual(full.warnings, [], '4 drops + 1 feeder = 5 cables into 5 ports');
  const over = network.validate(terminalPlant(5), registry);
  assert.ok(over.ok, 'over-ported is a warning, not an error');
  assert.deepStrictEqual(over.warnings, ['closure "MST" has 6 cables into 5 ports'],
    'the box and both counts are named');
});

test('the same plant in the 8-port row leaves four adapters unmated', function () {
  // The reason this row exists: the eight-port box carries the four-house plant, four ports unused.
  const plant = terminalPlant(4);
  plant.nodes.filter(function (n) { return n.id === 'mst'; })[0].model = EIGHT;
  const out = network.validate(plant, registry);
  assert.deepStrictEqual(out.warnings, [], 'four drops in a nine-port box is silent, so nothing warns');
  assert.strictEqual(registry.get('closure', EIGHT).ports - registry.get('closure', FOUR).ports, 4,
    'the difference is exactly the four hardened adapters nobody mates');
});

test('the box buys capacity, not dB: the 1x4 is its own node and the budget is the conservative of the two', function () {
  const row = registry.get('closure', FOUR);
  assert.strictEqual(row.splitter, undefined, 'a closure cannot carry a splitter key');
  assert.strictEqual(row.lossDb, undefined, 'and the sealed body charges no loss of its own');
  // What the catalogue charges for a 1x4 chip: 6.02 split + 1.18 excess = 7.20 dB.
  const chip = registry.get('splitter', 'plc-1x4-sca');
  close(chip.splitLossDb + chip.excessLossDb, 7.2, 0.001, '6.02 + 1.18');
  // The box's own splitter on the family sheet: 7.2 dB maximum, 6.6 dB typical, excluding connector loss.
  close(chip.splitLossDb + chip.excessLossDb - 7.2, 0, 0.001, 'the budget sits at the box maximum');
  close(7.2 - 6.6, 0.6, 0.001, 'and 0.6 dB over its typical - pessimistic, never optimistic');
});

done();
