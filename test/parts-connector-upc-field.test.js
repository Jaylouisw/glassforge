'use strict';
// The UPC half of the field-installable family. sc-apc-field and lc-apc-field let a plant terminate
// on site, but both are APC, and every optic in this catalogue declares polish upc: a DC link or an
// SC/UPC OLT port ended on site had no row that could legally be named. These two rows are the same
// SENKO XP Fit product in its UPC column - DS-IP-000027 prints the SC UPC column with BOTH figures
// (0.20 dB typical, 0.50 dB maximum, >= 55 dB return loss) and DS-LC-000023 prints the LC PC/UPC
// column at 0.20 dB typical, with the 0.50 dB ceiling taken from SENKO's product page as the sibling
// lc-apc-field already records. The suite drives the engine because "0.40 dB across four matings" is
// a claim until a budget prints it.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;
const budget = engine.budget;

// OLT - 500 m feeder - connectorised 1:8 - 40 m drop - ONT: four matings, so one tenth of a dB per
// mating is 0.40 dB on the path and the SC rows are the visible pair.
function fourMatings() {
  return {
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
}

function withConnector(model) {
  return network.designForOnt(fourMatings(), 'n5', registry, { connectorModel: model });
}

// Two SFP+ 10GBASE-LR optics: a 6.2 dB budget, two matings charged, G.652.D at 0.35 dB/km at 1310 nm.
function active(lengthM, connectorModel) {
  return budget.pointToPoint({
    headEnd: { model: 'sfp-plus-10g-lr-10km' },
    cpe: { model: 'sfp-plus-10g-lr-10km' },
    spans: [{ lengthM: lengthM, cable: 'g652d-loose-24' }],
    connectors: { model: connectorModel, count: 2 },
    marginDb: 3
  }, registry);
}

test('the UPC field rows carry the sheet figures and stop at the vendor ceiling', function () {
  const expected = { 'sc-upc-field': 0.2, 'lc-upc-field': 0.2 };
  for (const model of Object.keys(expected)) {
    const row = registry.get('connector', model);
    const check = parts.validateSpec(row);
    assert.ok(check.ok, model + ' validates: ' + check.errors.join('; '));
    // A grade is a ferrule-neutral figure; the polish is what makes the row pluggable, and a UPC row
    // that came back APC would budget a mating no UPC optic can accept.
    assert.strictEqual(row.polish, 'upc', model + ' is a UPC end');
    assert.strictEqual(row.lossDb, expected[model], model + ' charges the sheet typical per mating');
    assert.strictEqual(row.maxLossDb, 0.5, model + ' carries the vendor 0.50 dB UPC ceiling');
    assert.ok(row.lossDb < row.maxLossDb, model + ' charges less than the ceiling it declares');
    assert.ok(/senko\.com/.test(row.sourceUrl), model + ' cites the SENKO sheet it came from');
    assert.ok(/Replace 0\.20/.test(row.notes), model + ' says the charged figure is a typical to replace');
    assert.ok(/install/.test(row.notes), model + ' says the figures are replaced with the ends installed');
  }
  // The APC half did not move: a UPC row is not a reason to re-price sc-apc-field.
  assert.strictEqual(registry.get('connector', 'sc-apc-field').lossDb, 0.3, 'sc-apc-field keeps 0.30');
  assert.strictEqual(registry.get('connector', 'sc-apc-field').maxLossDb, 0.75, 'sc-apc-field keeps 0.75');
});

test('sc-upc-field takes 0.10 dB off each of the four matings the path charges', function () {
  const standard = withConnector('sc-upc');
  const field = withConnector('sc-upc-field');
  // 4 x 0.30 = 1.200 against 4 x 0.20 = 0.800. Fibre 540 m x 0.22 = 0.1188, 1:8 chip 10.5.
  close(standard.odnLossDb, 11.819, 0.001, 'fibre 0.1188 + chip 10.5 + 4 x 0.30');
  close(field.odnLossDb, 11.419, 0.001, 'fibre 0.1188 + chip 10.5 + 4 x 0.20');
  close(standard.odnLossDb - field.odnLossDb, 0.4, 0.001, '4 x (0.30 - 0.20)');
});

test('the 0.40 dB is a class verdict on a long feeder, not a rounding', function () {
  // 60.0 km of g652d-loose-24 at 1490 nm: 60.0 x 0.22 = 13.200, plus the 40 m drop 0.0088 = 13.2088
  // of fibre. Connectorised 1:16: split 12.04 + excess 1.76 = 13.80. Four matings 1.20 -> 28.2088.
  function line(lengthM, connectorModel) {
    const plant = {
      name: 'B+ 1:16 long line',
      nodes: [
        { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT' },
        { id: 'n3', type: 'splitter', model: 'plc-1x16-sca-conn', name: 'Splitter 1:16' },
        { id: 'n5', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 1' }
      ],
      spans: [
        { id: 's1', from: 'n1', to: 'n3', cable: 'g652d-loose-24', lengthM: lengthM },
        { id: 's2', from: 'n3', to: 'n5', cable: 'g657a2-drop-1', lengthM: 40 }
      ]
    };
    return network.designForOnt(plant, 'n5', registry, { connectorModel: connectorModel });
  }
  const standard = line(60000, 'sc-upc');
  const field = line(60000, 'sc-upc-field');
  close(standard.odnLossDb, 28.209, 0.001, 'fibre 13.2088 + chip 13.80 + 4 x 0.30');
  close(field.odnLossDb, 27.809, 0.001, 'fibre 13.2088 + chip 13.80 + 4 x 0.20');
  // The 28 dB class is gpon-b-plus-8's: 28.209 is 0.21 dB outside it, 27.809 is 0.19 dB inside.
  assert.strictEqual(standard.verdict, 'fail', 'outside the class reads fail');
  assert.strictEqual(field.verdict, 'marginal', 'inside the class reads marginal');
  // Both receiver verdicts are healthy (> 3 dB margin): the flip is the second verdict, not the first.
  assert.ok(standard.headroomDb > 3, 'the receiver had ' + standard.headroomDb + ' dB of headroom');
  assert.ok(field.headroomDb > 3, 'the receiver had ' + field.headroomDb + ' dB of headroom');
});

test('lc-upc-field moves the last length inside the 3 dB margin from 7.71 km to 8.00 km', function () {
  // 0.35 x L + 2 x 0.25 <= 6.2 - 3 = 3.20 -> L <= 7.714 km on lc-upc; 2 x 0.20 leaves L <= 8.000 km.
  const standard = active(7900, 'lc-upc');
  const field = active(7900, 'lc-upc-field');
  close(standard.odnLossDb, 3.265, 0.001, 'fibre 7.9 x 0.35 = 2.765 + 2 x 0.25');
  close(standard.headroomDb, 2.94, 0.01, '6.2 - 3.265 = 2.935, under the 3 dB margin');
  assert.strictEqual(standard.verdict, 'fail', 'lc-upc at 7.9 km is under the margin');
  close(field.odnLossDb, 3.165, 0.001, 'fibre 2.765 + 2 x 0.20');
  close(field.headroomDb, 3.04, 0.01, '6.2 - 3.165 = 3.035');
  assert.strictEqual(field.verdict, 'marginal', 'the UPC field row buys the 0.10 dB that clears it');
  // The boundary move, as arithmetic rather than as prose.
  close((3.2 - 0.5) / 0.35, 7.714, 0.001, 'lc-upc last length inside the margin');
  close((3.2 - 0.4) / 0.35, 8.0, 0.001, 'lc-upc-field last length inside the margin');
});

test('no plant that names no connector moved: sc-apc is still the default', function () {
  const implicit = network.designForOnt(fourMatings(), 'n5', registry, {});
  const explicit = withConnector('sc-apc');
  close(implicit.odnLossDb, explicit.odnLossDb, 0.000001, 'absent connectorModel = sc-apc');
  close(implicit.odnLossDb, 11.819, 0.001, 'still 4 x 0.30 dB of mating');
});

done();
