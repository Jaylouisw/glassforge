'use strict';
// The 1:128 product row. Every other ratio in the catalogue names a product (FS from 1:2 to 1:64,
// Ubiquiti 4-32); 128 carried two class rows and no module, and plc-1x128-sca-conn's own note already
// cited OPTCORE's PLC-AB-1128-20-SCA-15 as the buyer's alternative at the top of a 1 dB band. This
// suite holds the row to the sheet's 24.6 dB maximum, to the subtraction that turns it into a chip
// figure the engine can charge, and to the class verdict a 1:128 actually costs.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;
const MODEL = 'optcore-plc-1x128-abs-sca';

test('the 1x128 ABS module is the class chip plus the sheet\'s 0.8 dB, netted of its pigtails', function () {
  const part = registry.get('splitter', MODEL);
  assert.ok(part, 'the row loads');
  assert.strictEqual(part.ratio, 128);
  assert.strictEqual(part.termination, 'connectorised');
  assert.strictEqual(part.splitLossDb, 21.07, '10*log10(128) = 21.07');
  // 24.6 (sheet, with its SC/APC pigtails) - 0.6 (the two matings the engine charges a
  // connectorised row) - 21.07 = 2.93 dB of excess: a 24.0 dB chip.
  assert.strictEqual(part.excessLossDb, 2.93);
  close(part.splitLossDb + part.excessLossDb, 24.0, 0.001, 'the chip the budget charges');
  close(part.splitLossDb + part.excessLossDb + 0.6, 24.6, 0.001, 'the sheet\'s terminated figure, reconstituted');
  const check = parts.validateSpec(part);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
});

// 500 m of g652d-loose-12 at 0.22 = 0.11 dB, 40 m of g657a2-drop-1 = 0.0088 dB, four sc-apc matings
// (two for the connectorised splitter, two ends) = 1.2 dB, the chip 24.0 -> 25.319 dB.
function plant(model, olt) {
  return {
    name: 'A 1:128 site',
    nodes: [
      { id: 'n1', type: 'olt', model: olt, name: 'OLT' },
      { id: 'n3', type: 'splitter', model: model, name: 'Splitter' },
      { id: 'n5', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa' }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n3', cable: 'g652d-loose-12', lengthM: 500 },
      { id: 's2', from: 'n3', to: 'n5', cable: 'g657a2-drop-1', lengthM: 40 }
    ]
  };
}

test('the product is 0.2 dB worse than the class connectorised row, which is the honest direction', function () {
  const product = network.designForOnt(plant(MODEL, 'gpon-c-plus-8'), 'n5', registry);
  const klass = network.designForOnt(plant('plc-1x128-sca-conn', 'gpon-c-plus-8'), 'n5', registry);
  close(product.odnLossDb, 25.319, 0.001, 'the traced ODN');
  close(klass.odnLossDb, 25.119, 0.001, 'the class row: 0.8 dB of sheet less the same matings');
  close(product.odnLossDb - klass.odnLossDb, 0.2, 0.001, 'naming the module costs 0.2 dB');
  assert.strictEqual(product.verdict, 'ok');
  close(product.classHeadroomDb, 6.68, 0.01, '32 dB C+ less 25.319');
});

test('a 1:128 is a C+ decision: the B+ class cannot carry it at any length', function () {
  // 28 dB B+ less 25.319 = 2.68 dB of class headroom, below the default 3 dB margin.
  const bplus = network.designForOnt(plant(MODEL, 'gpon-b-plus-8'), 'n5', registry);
  close(bplus.classHeadroomDb, 2.68, 0.01, 'the B+ verdict');
  assert.strictEqual(bplus.verdict, 'fail', 'the class, not the receiver, refuses it');
});

done();
