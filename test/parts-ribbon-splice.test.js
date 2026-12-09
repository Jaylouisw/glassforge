'use strict';
// The ribbon splice rung. The catalogue shipped ribbon cable from g652d-ribbon-12 to -432 and only two
// joints - fusion (0.10 dB) and mechanical (0.30 dB) - so a ribbon feeder, the plant a mass-fusion
// splicer exists for, could only be priced as single-fibre arc fusion, and its breakdown named a
// fusion splice. This suite holds the new row to its own figure and to what that figure is worth on a
// ribbon plant: 0.05 dB a joint, twelve joints, six tenths of a decibel.
const { test, assert, close, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const network = engine.network;

// 25 km of 432-fibre ribbon at 1490 nm, one 1:64 spliced PLC, 4 SC/APC matings, a C+ OLT and an ONT.
//   fibre    25 x 0.22 = 5.50
//   chip     plc-1x64-sca: 10*log10(64) = 18.06 split + 2.44 excess = 20.50
//   matings  4 x 0.30 = 1.20
//   joints   12 x 0.10 = 1.20 (fusion) or 12 x 0.05 = 0.60 (this row)
//   -> ODN 28.40 dB on fusion, 27.80 dB on the ribbon row
//   C+ launches +3.0 dBm into the -30 dBm ONT receiver: 33.00 - ODN is the headroom, so 4.60 dB
//   against 5.20 dB - marginal against ok, the engine ok band being margin + 2 dB.
function ribbonPlant(overrides) {
  return Object.assign({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-ribbon-432', lengthM: 25000 }],
    splitters: [{ model: 'plc-1x64-sca' }],
    splices: 12,
    connectors: 4
  }, overrides || {});
}

function run(overrides) {
  return budget.opticalBudget(ribbonPlant(overrides), registry);
}

test('the ribbon joint is a row: 0.05 dB, the machine average, under the contract ceiling', function () {
  const part = registry.get('splice', 'fusion-ribbon');
  assert.ok(part, 'the ribbon splice row loads');
  assert.strictEqual(part.kind, 'splice');
  assert.strictEqual(part.lossDb, 0.05, 'Fujikura 90R data sheet: ITU-T G.652 splice loss Avg. 0.05 dB');
  assert.strictEqual(part.maxLossDb, 0.15, 'the acceptance limit fusion carries, kept for the report');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  // It sits beside the two rows it joins, not on top of them.
  assert.strictEqual(registry.get('splice', 'fusion').lossDb, 0.1);
  assert.strictEqual(registry.get('splice', 'mechanical').lossDb, 0.3);
});

test('twelve ribbon joints save 0.60 dB and take the ring from marginal to ok', function () {
  const fusion = run({ spliceModel: 'fusion' });
  const ribbon = run({ spliceModel: 'fusion-ribbon' });
  close(fusion.odnLossDb, 28.4, 0.001, 'fibre 5.50 + 1.20 splices + 1.20 matings + chip 20.50');
  close(ribbon.odnLossDb, 27.8, 0.001, 'the same plant with 12 x 0.05 = 0.60 of joints');
  close(fusion.odnLossDb - ribbon.odnLossDb, 12 * 0.05, 0.001, '12 x (0.10 - 0.05)');
  close(fusion.headroomDb, 4.6, 0.001, '33.00 - 28.40');
  close(ribbon.headroomDb, 5.2, 0.001, '33.00 - 27.80');
  assert.strictEqual(fusion.verdict, 'marginal');
  assert.strictEqual(ribbon.verdict, 'ok');
  // Both inside the class: the row moves the margin verdict, never the class one.
  close(fusion.classHeadroomDb, 3.6, 0.001, '32 - 28.40');
  close(ribbon.classHeadroomDb, 4.2, 0.001, '32 - 27.80');
});

test('forty joints in one metro duct run: refused on the single-fibre figure, inside the margin here', function () {
  // 40 x 0.10 = 4.00 -> ODN 31.20, headroom 1.80 dB, below the 3 dB margin: verdict fail.
  // 40 x 0.05 = 2.00 -> ODN 29.20, headroom 3.80 dB: marginal, 2.80 dB inside the 32 dB class.
  const fusion = run({ splices: 40, spliceModel: 'fusion' });
  const ribbon = run({ splices: 40, spliceModel: 'fusion-ribbon' });
  close(fusion.odnLossDb, 31.2, 0.001, '5.50 + 4.00 + 1.20 + 20.50');
  close(ribbon.odnLossDb, 29.2, 0.001, '5.50 + 2.00 + 1.20 + 20.50');
  close(fusion.odnLossDb - ribbon.odnLossDb, 40 * 0.05, 0.001, '2.00 dB of joints');
  assert.strictEqual(fusion.verdict, 'fail');
  assert.strictEqual(ribbon.verdict, 'marginal');
});

test('a plant path budgets with the row and its schedule line names it', function () {
  // OLT - ribbon feeder - closure - flat drop - ONT. One joint at the closure; the row is the only
  // difference between the two runs.
  const plant = {
    name: 'ribbon closure',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
      { id: 'n2', type: 'closure', model: 'fosc-450a4-inline-96', name: 'C1' },
      { id: 'n3', type: 'ont', model: 'gpon-ont-4ge', name: 'Casa 1' }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-ribbon-144', lengthM: 12000 },
      { id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 40 }
    ]
  };
  const fusion = network.designForOnt(plant, 'n3', registry, { spliceModel: 'fusion' });
  const ribbon = network.designForOnt(plant, 'n3', registry, { spliceModel: 'fusion-ribbon' });
  const line = ribbon.breakdown.filter(function (b) { return b.kind === 'splice'; });
  assert.strictEqual(line.length, 1, 'one joint at the closure');
  assert.strictEqual(line[0].label, '1 x fusion-ribbon splice');
  close(line[0].db, 0.05, 0.001, 'one joint at the published figure');
  close(fusion.odnLossDb - ribbon.odnLossDb, 0.05, 0.001, 'one joint, 0.10 - 0.05');
});

test('a misspelt ribbon model is refused and the refusal names the row', function () {
  const err = throws(function () { run({ spliceModel: 'fusion-ribbonn' }); }, 'unknown splice model');
  assert.ok(String(err.message).indexOf('fusion-ribbon') !== -1, 'the known list names this row');
});

done();
