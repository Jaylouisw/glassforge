'use strict';
// The reason the two Huawei rows exist, driven rather than read out of their notes.
//
// Huawei's EG8145V5 datasheet prints its receiver as "-27 dBm ~ -29 dBm": a guaranteed floor and a
// typical. The row carries -27, and this suite is what stops a later edit quietly adopting -29 -
// the figure a purchase order does not promise. The generic gpon-ont-4ge carries a C+ receiver at
// -30 dBm; naming it for a B+ Huawei gateway banks 3 dB of downstream headroom on every ONT in the
// plant, so the same budget answers a different verdict. That is a catalogue figure moving a
// verdict, which is the only reason a parts row is worth a suite.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** The plant the notes measure: a class B+ root, 20 km, one 1:64, four splices, two matings. */
function plant(ontModel) {
  return engine.budget.opticalBudget({
    olt: { model: 'gpon-b-plus-8' },
    wavelength: '1490',
    ont: { model: ontModel },
    spans: [{ lengthM: 20000, cable: 'g652d-loose-12' }],
    splices: 4,
    spliceModel: 'fusion',
    connectors: 2,
    connectorModel: 'sc-apc',
    splitters: [{ model: 'plc-1x64-sca' }]
  }, registry);
}

test('both Huawei GPON ONTs are listed and carry the datasheet floor, not the typical', function () {
  const gateway = registry.get('ont', 'huawei-eg8145v5');
  const bridge = registry.get('ont', 'huawei-hg8010h');
  assert.strictEqual(gateway.pon, 'gpon');
  assert.strictEqual(bridge.pon, 'gpon');
  // -29 is what the EG8145V5 sheet calls typical; -27 is the guaranteed sensitivity, and the row
  // ships the guarantee. A move to -29 is a 2 dB gift no delivered unit has promised.
  assert.strictEqual(gateway.rxSensitivityDbm, -27, 'EG8145V5 must carry the -27 dBm floor');
  assert.strictEqual(bridge.rxSensitivityDbm, -27, 'HG8010H sensitivity is -27 dBm on its sheet');
  assert.strictEqual(gateway.rxOverloadDbm, -8);
  assert.strictEqual(bridge.rxOverloadDbm, -8);
  assert.strictEqual(gateway.ports.ge, 4);
  assert.strictEqual(bridge.ports.ge, 1);
});

test('the same plant is ok on the C+ generic ONT and fail on a B+ Huawei row', function () {
  // 20 km x 0.22 dB/km = 4.40 dB; 1:64 PLC 10.50 dB; 4 fusion splices x 0.10 = 0.40 dB;
  // 2 SC/APC matings x 0.30 = 0.60 dB -> ODN 25.90 dB.
  // Rx = 1.5 dBm (B+ launch floor) - 25.90 = -24.40 dBm.
  // Headroom: -24.40 + 27 = 2.60 dB (< the 3 dB margin: fail); -24.40 + 30 = 5.60 dB (ok).
  const generic = plant('gpon-ont-4ge');
  const huawei = plant('huawei-eg8145v5');
  close(generic.odnLossDb, 25.9, 0.01, 'ODN loss of the measured plant');
  close(huawei.odnLossDb, 25.9, 0.01, 'the receiver changed, not the plant');
  close(huawei.headroomDb, 2.6, 0.01, 'headroom against -27 dBm');
  close(generic.headroomDb, 5.6, 0.01, 'headroom against -30 dBm');
  assert.strictEqual(huawei.verdict, 'fail');
  assert.strictEqual(generic.verdict, 'ok');
});

test('the class verdict does not move with the CPE - it is set at the OLT end', function () {
  // gpon-b-plus-8 budget 28 dB - ODN 25.90 = 2.10 dB on both rows.
  const generic = plant('gpon-ont-4ge');
  const huawei = plant('huawei-eg8145v5');
  close(huawei.classHeadroomDb, 2.1, 0.01, 'class headroom on the Huawei row');
  close(generic.classHeadroomDb, 2.1, 0.01, 'class headroom on the generic row');
});

done();
