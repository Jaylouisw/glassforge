'use strict';
// A hardened drop can be terminated in the factory or in the field, and the catalogue could only
// describe the first. hardened-sc-apc-optitap is CommScope's factory MST port at 0.16 typical / 0.4
// maximum, and its own note ends by saying it is "not the row for a field-installed SC/APC plug". The
// indoor field rows (sc-apc-field, lc-apc-field) cover an indoor adapter; nothing covered the sealed
// port a field termination mates to, so a rural drop cut to length or a dig-up restoration was
// budgeted at the factory figure - 0.24 dB light per mating on the typical, 0.35 dB at the ceiling.
//
// This row is Corning's OptiTap field-installable connector (OSNP-FIOT-ROC / -SST): pre-polished
// ferrule, no epoxy, no polish, APC, "Insertion Loss, Typical <= 0.4 dB", "Maximum <= 0.75 dB".
// The suite pins those two figures, shows the row is always worse than its factory sibling, and
// measures the 0.48 dB it puts on a two-mating ONT path by driving network.designForOnt.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;
const budget = engine.budget;

const FIELD = 'hardened-sc-apc-field-optitap';
const FACTORY = 'hardened-sc-apc-optitap';
const SEE_CHANGE = 'hardened-sc-apc';

// OLT - 500 m feeder - 1:8 - 1 m tail - hardened terminal - 40 m drop - ONT. designForOnt charges two
// connector matings on the ONT path (terminal port and ONT) and nothing for a spliced splitter.
function hardenedSite(feederM) {
  return {
    name: 'Hardened 1:8',
    nodes: [
      { id: 'a', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'sp', type: 'splitter', model: 'plc-1x8-sca', name: 'Splitter 1:8' },
      { id: 'box', type: 'closure', model: 'ote2-16-splitter-hardened', name: 'Terminal' },
      { id: 'o1', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 1' }
    ],
    spans: [
      { id: 's0', from: 'a', to: 'sp', cable: 'g652d-loose-12', lengthM: feederM || 500 },
      { id: 's1', from: 'sp', to: 'box', cable: 'g657a2-drop-1', lengthM: 1 },
      { id: 'd1', from: 'box', to: 'o1', cable: 'g657a2-drop-1', lengthM: 40 }
    ]
  };
}

function perOnt(connectorModel, feederM) {
  return network.designForOnt(hardenedSite(feederM), 'o1', registry, { connectorModel: connectorModel });
}

function connectorLine(result) {
  const lines = result.breakdown.filter(function (b) { return b.kind === 'connector'; });
  assert.strictEqual(lines.length, 1, 'one aggregated connector line, got ' + lines.length);
  return lines[0];
}

test('the row is Corning OptiTap field connector, at the sheet typical and maximum', function () {
  const row = registry.get('connector', FIELD);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, FIELD + ' validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'no validator warnings');
  assert.strictEqual(row.vendor, 'corning', 'one vendor');
  assert.strictEqual(row.polish, 'apc', 'OptiTap is an angled ferrule');
  // Corning OptiTap Field-Installable Connector family spec sheet: IL typical <= 0.4, maximum <= 0.75.
  assert.strictEqual(row.lossDb, 0.4, 'typical as the sheet prints it');
  assert.strictEqual(row.maxLossDb, 0.75, 'maximum as the sheet prints it');
  assert.ok(/^https:\/\/www\.corning\.com\//.test(row.sourceUrl), row.sourceUrl);
  assert.ok(row.notes.indexOf('OSNP-FIOT') !== -1, 'names the part numbers the sheet lists');
  assert.ok(row.notes.indexOf('no-polish') !== -1, 'says it is a pre-polished, no-polish termination');
  assert.ok(row.notes.indexOf('One vendor') !== -1 && row.notes.indexOf('measured') !== -1,
    'says these are one vendor figures, not a measured install');
});

test('a field termination is never cheaper than the factory port it mates to', function () {
  const field = registry.get('connector', FIELD);
  const factory = registry.get('connector', FACTORY);
  // 0.4 - 0.16 = 0.24 dB typical, 0.75 - 0.4 = 0.35 dB at the ceiling: the price of terminating on site.
  close(field.lossDb - factory.lossDb, 0.24, 0.000001, 'typical gap per mating');
  close(field.maxLossDb - factory.maxLossDb, 0.35, 0.000001, 'ceiling gap per mating');
  assert.ok(field.lossDb > factory.lossDb, 'the field row is the dearer of the two');
  assert.ok(field.maxLossDb > factory.maxLossDb, 'and the wider ceiling');
  // The ceiling is not a grade: 0.75 dB is 0.25 above IEC 61753-1 grade C (0.50), and a field
  // termination is exactly the case grade C does not describe.
  close(field.maxLossDb - 0.5, 0.25, 0.000001, '0.25 dB above grade C');
  // SeeChange is a different hardened interface at 0.2 maximum, and this row must not be read as it.
  assert.strictEqual(registry.get('connector', SEE_CHANGE).maxLossDb, 0.2,
    'the Clearfield sealed pair is a different interface, not a cheaper variant of this one');
});

test('two matings on the ONT path: 0.32 dB factory, 0.80 dB field, 0.48 dB of ODN', function () {
  const viaFactory = perOnt(FACTORY);
  const viaField = perOnt(FIELD);
  // 2 x 0.16 = 0.32 and 2 x 0.4 = 0.80, charged on the same 540 m of G.652.D at 1490 nm.
  close(connectorLine(viaFactory).db, 0.32, 0.000001, 'two factory matings');
  close(connectorLine(viaField).db, 0.8, 0.000001, 'two field matings');
  // Fibre 540 x 0.22 = 0.1188, splitter 10.5, two splices 0.2, matings 0.32 -> 11.1388 dB.
  close(viaFactory.odnLossDb, 11.1388, 0.0005, 'factory-row ODN on the fixture');
  // Same plant, 2 x 0.24 = 0.48 dB more: 11.6188 dB.
  close(viaField.odnLossDb, 11.6188, 0.0005, 'field-row ODN on the fixture');
  close(viaField.odnLossDb - viaFactory.odnLossDb, 0.48, 0.000001, 'the delta is the whole point');
  // The class headroom (32 dB C+ budget) moves by the same 0.48 dB.
  close(viaFactory.classHeadroomDb - viaField.classHeadroomDb, 0.48, 0.000001,
    'a field termination spends class headroom, not just margin');
});

test('the row does not change a verdict by being cheaper, and it does not have to', function () {
  // A 1:32 B+ plant at 20 km is the realistic edge where a fraction of a dB is worth reading.
  const at20k = function (model) {
    const plant = hardenedSite(20000);
    plant.nodes[1].model = 'plc-1x32-sca';
    return network.designForOnt(plant, 'o1', registry, { connectorModel: model });
  };
  const factory = at20k(FACTORY);
  const field = at20k(FIELD);
  // 20 km x 0.22 = 4.40 dB of fibre + 17.1 splitter + 0.2 splices + 0.32 matings = 22.02 dB.
  close(factory.odnLossDb, 22.029, 0.001, 'factory ODN at 20 km');
  close(field.odnLossDb, 22.509, 0.001, 'field ODN at 20 km');
  // Both read ok - 0.48 dB has not spent the 5.97 dB of class headroom - which is the honest answer:
  // this row moves the budget by half a decibel, not the pass mark. It is the margin that carries it.
  assert.strictEqual(factory.verdict, 'ok', factory.reasons.join('; '));
  assert.strictEqual(field.verdict, 'ok', field.reasons.join('; '));
  close(factory.classHeadroomDb - field.classHeadroomDb, 0.48, 0.000001, 'class headroom 5.97 -> 5.49 dB');
});

test('a contract written to the ceilings holds 1.5 dB for two field terminations, not 0.8', function () {
  const field = registry.get('connector', FIELD);
  const factory = registry.get('connector', FACTORY);
  // The engine charges the typical (lossDb); a warranty reads maxLossDb. Two matings each way:
  close(2 * factory.maxLossDb, 0.8, 0.000001, 'factory pair at its ceiling');
  close(2 * field.maxLossDb, 1.5, 0.000001, 'field pair at its ceiling');
  close(2 * field.maxLossDb - 2 * factory.maxLossDb, 0.7, 0.000001, '0.7 dB of tail over the pair');
});

test('nothing already budgeted moved: the default connector is still sc-apc', function () {
  const plain = network.designForOnt(hardenedSite(500), 'o1', registry);
  // 0.60 dB of matings: the indoor sc-apc pair at 0.30, twice, as before this row existed.
  close(connectorLine(plain).db, 0.6, 0.000001, 'default matings are still sc-apc');
  close(plain.odnLossDb, 11.4188, 0.0005, 'default ODN is the number the catalogue already published');
  // No design or synthesis path names the new row; it is a purchase-order choice like its factory sibling.
  assert.ok(budget.DEFAULT_CONNECTOR_MODEL === undefined || budget.DEFAULT_CONNECTOR_MODEL === 'sc-apc',
    'the default connector model has not moved to a field termination');
});

done();
