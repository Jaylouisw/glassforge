'use strict';
// A NAP drop port is a hardened port, and the catalogue had no hardened connector at all: every FTTH
// drop was budgeted against the indoor sc-apc pair - a part that cannot be bought for, or mated to, a
// sealed terminal. These two rows are Clearfield's SeeChange hardened assemblies (one vendor, one data
// sheet): single-fibre SC/APC at "0.2dB max IL" and MPO at "0.35 max IL". The sheet publishes a maximum
// and no typical, so each row charges the guaranteed maximum and declares the same figure as its
// ceiling - charging a made-up mean would be a number with no owner.
//
// The suite drives the two rows through the same four-mating fixture test/parts-connector-grades.test.js
// uses, and holds the BOM to the row a caller named: the point is that a design can now order the part
// the port actually takes, at a loss that belongs to that part.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;
const budget = engine.budget;

// OLT - 500 m feeder - connectorised 1:8 - 40 m drop - ONT. designForOnt charges two end matings plus
// two for the connectorised splitter: four matings on the path, 540 m of fibre at 1490 nm.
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

function connectorLine(result) {
  const lines = result.breakdown.filter(function (b) { return b.kind === 'connector'; });
  assert.strictEqual(lines.length, 1, 'one aggregated connector line, got ' + lines.length);
  return lines[0];
}

const SHEET = {
  'hardened-sc-apc': { loss: 0.2, polish: 'apc' },
  'hardened-mpo-apc': { loss: 0.35, polish: 'apc' }
};

test('the hardened rows carry the SeeChange sheet figure and validate', function () {
  for (const model of Object.keys(SHEET)) {
    const row = registry.get('connector', model);
    const check = parts.validateSpec(row);
    assert.ok(check.ok, model + ' validates: ' + check.errors.join('; '));
    assert.strictEqual(row.lossDb, SHEET[model].loss, model + ' charges the sheet maximum');
    // The sheet prints no typical, so the ceiling is the figure charged - not a lower number invented
    // to look good against a contract the catalogue cannot cite.
    assert.strictEqual(row.maxLossDb, SHEET[model].loss, model + ' declares the sheet maximum as its ceiling');
    assert.strictEqual(row.polish, SHEET[model].polish, model + ' is an angle-polished ferrule');
    assert.ok(row.sourceUrl.indexOf('seeclearfield.com') !== -1, model + ' cites the Clearfield sheet');
    assert.ok(row.notes.indexOf('connectorModel') !== -1,
      model + ' names the option a budget and a link read');
    assert.ok(row.notes.toLowerCase().indexOf('hand-select') !== -1,
      model + ' says nothing defaults to it');
  }
});

test('a hardened SC/APC drop takes 0.10 dB off every mating, four tenths over the path', function () {
  const indoor = budgetWith('sc-apc');
  const hardened = budgetWith('hardened-sc-apc');
  // 4 x 0.30 = 1.2 -> 4 x 0.20 = 0.8: the 0.1 dB per mating the sealed end is sold to.
  close(connectorLine(indoor).db, 4 * 0.3, 0.001, 'four sc-apc matings');
  close(connectorLine(hardened).db, 4 * 0.2, 0.001, 'four hardened-sc-apc matings');
  close(indoor.odnLossDb - hardened.odnLossDb, 0.4, 0.001, 'ODN delta over four matings');
  // 540 m x 0.22 = 0.1188, 1:8 chip 10.5, four matings 0.8 -> 11.4188.
  close(hardened.odnLossDb, 11.4188, 0.001, 'fibre 0.1188 + chip 10.5 + matings 0.8');
  // Only sealed terminal ports take this ferrule, and the order keeps the name it was handed.
  assert.strictEqual(connectorLine(hardened).label, '4 x hardened-sc-apc connector',
    'the BOM line names the hardened row, not sc-apc');
});

test('a hardened MPO trunk is not budgeted at an unsealed MPO pair loss', function () {
  // 10GBASE-LR over 10 km of G.652.D at 1310 nm: 10 x 0.35 = 3.5 dB of fibre, two matings.
  function active(model) {
    return budget.pointToPoint({
      headEnd: { model: 'sfp-plus-10g-lr-10km' },
      cpe: { model: 'sfp-plus-10g-lr-10km' },
      spans: [{ lengthM: 10000, cable: 'g652d-loose-24' }],
      connectors: { model: model, count: 2 },
      marginDb: 3
    }, registry);
  }
  const unsealed = active('mpo-12-apc');
  const hardened = active('hardened-mpo-apc');
  // 3.5 + 2 x 0.20 = 3.9; 3.5 + 2 x 0.35 = 4.2. The 0.3 dB difference is the sealed housing, and it
  // was invisible while every MPO row a BOM could name was an indoor one.
  close(unsealed.odnLossDb, 3.9, 0.001, 'fibre 3.5 + two 0.20 matings');
  close(hardened.odnLossDb, 4.2, 0.001, 'fibre 3.5 + two 0.35 matings');
  close(hardened.odnLossDb - unsealed.odnLossDb, 0.3, 0.001, 'two matings x 0.15');
  // 6.2 dB budget (10GBASE-LR) - 4.2 = 2.0 dB, under the 3 dB margin: a verdict, not a rounding.
  close(hardened.headroomDb, 2.0, 0.01, '6.2 - 4.2');
  assert.strictEqual(hardened.verdict, 'fail', 'a hardened MPO trunk on a 10 km LR is under the margin');
});

test('nothing already budgeted moved: the default connector is still sc-apc', function () {
  const implicit = budgetWith(undefined);
  const explicit = budgetWith('sc-apc');
  close(implicit.odnLossDb, explicit.odnLossDb, 0.000001, 'absent connectorModel = sc-apc');
  close(connectorLine(implicit).db, 4 * 0.3, 0.001, 'still 0.30 dB per mating');
});

done();
