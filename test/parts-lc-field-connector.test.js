'use strict';
// The catalogue could terminate in the field in SC/APC only. LC/APC is the polish an in-building
// riser or a distribution panel lands on, so a two-fibre apartment drop that ends in an LC patch
// panel had either a factory pigtail (a fusion splice plus a factory lc-apc pair, 0.35 dB) or no
// row at all - and no row is the answer a designer picks last.
//
// Figures are SENKO's XP Fit Plus LC datasheet DS-LC-000023-RevA-EN (Series 951): single-mode APC
// column, 0.30 dB typical insertion loss and 60 dB typical return loss, with the 0.75 dB maximum on
// SENKO's product page for the same part. That is the identical band sc-apc-field carries from the
// same family, so this suite holds the LC row to the SC row's arithmetic as well as its own: the
// claim in the note is that choosing a field connector moves no number, and a claim about a budget
// is a claim until a budget prints it.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

// OLT - 500 m feeder - connectorised 1:8 - 40 m drop - ONT: four matings on every run below.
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
  return network.designForOnt(FOUR_MATINGS, 'n5', registry, { connectorModel: connectorModel });
}

function connectorLine(result) {
  const lines = result.breakdown.filter(function (b) { return b.kind === 'connector'; });
  assert.strictEqual(lines.length, 1, 'one aggregated connector line, got ' + lines.length);
  return lines[0];
}

test('the LC/APC field row validates and carries the datasheet figures, not a grade', function () {
  const row = registry.get('connector', 'lc-apc-field');
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'lc-apc-field validates: ' + check.errors.join('; '));
  assert.strictEqual(row.vendor, 'senko');
  assert.strictEqual(row.polish, 'apc', 'APC does not mate with a UPC optic, so the ferrule is part of the row');
  assert.strictEqual(row.lossDb, 0.3, '0.30 dB typical insertion loss, single-mode APC column');
  assert.strictEqual(row.maxLossDb, 0.75, '0.75 dB maximum, SENKO product page for the same part');
  // IEC 61753-1 grade C caps a random-mated factory pair at 0.50 dB; a field termination is not one.
  assert.ok(row.maxLossDb > 0.5, 'a field end sits above grade C, which is why it is its own row');
});

test('the field end costs 0.2 dB over the factory LC pair across four matings', function () {
  const factory = budgetWith('lc-apc');
  const field = budgetWith('lc-apc-field');
  // 4 matings: 4 x 0.25 = 1.0 dB factory, 4 x 0.30 = 1.2 dB field.
  // 500 m + 40 m at 0.22 = 0.1188; 1:8 chip 9.03 + 1.47 = 10.5.
  close(connectorLine(factory).db, 4 * 0.25, 0.001, 'four factory lc-apc matings');
  close(connectorLine(field).db, 4 * 0.3, 0.001, 'four lc-apc-field matings');
  close(field.odnLossDb, 11.8188, 0.001, 'fibre 0.1188 + chip 10.5 + matings 1.2');
  close(factory.odnLossDb, 11.6188, 0.001, 'fibre 0.1188 + chip 10.5 + matings 1.0');
  close(field.odnLossDb - factory.odnLossDb, 0.2, 0.001, '4 x (0.30 - 0.25)');
});

test('the field end costs the 0.6 dB that a grade-B pair buys back over four matings', function () {
  const field = budgetWith('lc-apc-field');
  const graded = budgetWith('lc-apc-lowloss');
  // 4 x (0.30 - 0.15) = 0.6 dB over the same four matings.
  close(field.odnLossDb - graded.odnLossDb, 0.6, 0.001, 'ODN delta over four matings');
});

test('the row is one mating: it does not also buy a mechanical splice', function () {
  const field = budgetWith('lc-apc-field');
  // The datasheet folds its internal mechanical grip into the 0.30 dB assembly figure, so a path
  // with no splice node in it must print no splice line rather than the connector charging one.
  const splices = field.breakdown.filter(function (b) { return b.kind === 'splice'; });
  assert.strictEqual(splices.length, 0, 'a connector row is not a splice row: ' + JSON.stringify(splices));
});

done();
