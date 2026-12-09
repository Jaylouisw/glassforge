'use strict';
// The Fibrlok mechanical-splice rows. The catalogue shipped three joints - fusion 0.10, ribbon mass
// fusion 0.05 and a generic mechanical 0.30 - so a plant spliced by hand (no fusion splicer on site,
// the case mechanical exists for) was priced at the contract ceiling of a 0.50 dB acceptance limit,
// not at the product that is actually bought. 3M's Fibrlok family sheet publishes a MEAN of < 0.1 dB
// for the 2529 and 0.2% of 550 measured splices above 0.5 dB; the angle version publishes a MAXIMUM
// of 0.25 dB to IEC 61753-131-3. This suite holds the two rows to those figures and to what they are
// worth on a plant with twenty joints.
const { test, assert, close, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// 20 km of G.652.D loose tube, one 1:32 spliced PLC, 2 SC/APC matings, a C+ OLT and a 4GE ONT.
//   fibre    20 x 0.22 = 4.40
//   chip     plc-1x32-sca: 15.05 split + 2.05 excess = 17.10
//   matings  2 x 0.30 = 0.60
//   joints   20 x 0.30 = 6.00 (mechanical) or 20 x 0.10 = 2.00 (this row)
//   -> ODN 28.10 dB on mechanical, 24.10 dB on Fibrlok
//   C+ launches 3.0 dBm into a -30 dBm ONT: headroom = 33.00 - ODN, so 4.90 dB against 8.90 dB.
//   The engine's ok band is margin + 2 dB, so 4.90 reads marginal and 8.90 reads ok.
function plant(overrides) {
  return Object.assign({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-24', lengthM: 20000 }],
    splitters: [{ model: 'plc-1x32-sca' }],
    splices: 20,
    connectors: 2
  }, overrides || {});
}

function run(overrides) {
  return budget.opticalBudget(plant(overrides), registry);
}

test('the Fibrlok 2529 is a row: 0.1 dB mean, 0.5 dB where the distribution ends', function () {
  const part = registry.get('splice', 'fibrlok-2529');
  assert.ok(part, 'the flat Fibrlok row loads');
  assert.strictEqual(part.kind, 'splice');
  assert.strictEqual(part.lossDb, 0.1, '3M family sheet: mean insertion loss < 0.1 dB (0.07 dB over 550 splices)');
  assert.strictEqual(part.maxLossDb, 0.5, 'no maximum is published; 0.2% of 550 splices exceeded 0.5 dB');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
});

test('the angle row publishes the maximum the flat one does not', function () {
  const part = registry.get('splice', 'fibrlok-2529-as');
  assert.ok(part, 'the angle Fibrlok row loads');
  assert.strictEqual(part.lossDb, 0.1, 'the same < 0.1 dB typical');
  assert.strictEqual(part.maxLossDb, 0.25, '3M angle sheet: < 0.25 dB max per IEC 61753-131-3');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  // The generic contract figure is untouched: this is a product beside it, not a replacement.
  assert.strictEqual(registry.get('splice', 'mechanical').lossDb, 0.3);
  assert.strictEqual(registry.get('splice', 'fusion').lossDb, 0.1);
});

test('twenty hand-made joints cost 2.00 dB here and 6.00 dB on the generic row', function () {
  const mech = run({ spliceModel: 'mechanical' });
  const fibrlok = run({ spliceModel: 'fibrlok-2529' });
  close(mech.odnLossDb, 28.1, 0.001, '4.40 fibre + 17.10 chip + 0.60 matings + 6.00 joints');
  close(fibrlok.odnLossDb, 24.1, 0.001, 'the same plant with 20 x 0.10 = 2.00 of joints');
  close(mech.odnLossDb - fibrlok.odnLossDb, 20 * 0.2, 0.001, '20 x (0.30 - 0.10)');
  close(mech.headroomDb, 4.9, 0.001, '33.00 - 28.10');
  close(fibrlok.headroomDb, 8.9, 0.001, '33.00 - 24.10');
  assert.strictEqual(mech.verdict, 'marginal');
  assert.strictEqual(fibrlok.verdict, 'ok');
  // Both inside the class; the row moves the margin verdict, never the class one.
  close(mech.classHeadroomDb, 3.9, 0.001, '32 - 28.10');
  close(fibrlok.classHeadroomDb, 7.9, 0.001, '32 - 24.10');
});

test('the row it is named with budgets it and the schedule line names the joint', function () {
  // One joint at a closure, the only difference between the two runs.
  const design = plant({ splices: 1, spans: [{ cable: 'g652d-loose-24', lengthM: 2000 }] });
  const mech = budget.opticalBudget(Object.assign({}, design, { spliceModel: 'mechanical' }), registry);
  const fibrlok = budget.opticalBudget(Object.assign({}, design, { spliceModel: 'fibrlok-2529' }), registry);
  const line = fibrlok.breakdown.filter(function (b) { return b.kind === 'splice'; });
  assert.strictEqual(line.length, 1, 'one joint line');
  assert.strictEqual(line[0].label, '1 x fibrlok-2529 splice');
  close(line[0].db, 0.1, 0.001, 'one joint at the row figure');
  close(mech.odnLossDb - fibrlok.odnLossDb, 0.2, 0.001, 'one joint, 0.30 - 0.10');
});

test('a misspelt Fibrlok model is refused and the refusal names the rows', function () {
  const err = throws(function () { run({ spliceModel: 'fibrlok-2529x' }); }, 'unknown splice model');
  assert.ok(String(err.message).indexOf('fibrlok-2529') !== -1, 'the known list names the flat row');
  assert.ok(String(err.message).indexOf('fibrlok-2529-as') !== -1, 'and the angle row');
});

done();
