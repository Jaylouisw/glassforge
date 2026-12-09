'use strict';
// The catalogue carried no Calix customer end at all: five Nokia, four Ubiquiti, two Huawei, one ZTE,
// one Adtran, and seven generic rows. A Calix E-series plant therefore had to name another vendor's
// CPE, and the obvious substitute - gpon-ont-4ge or gpon-ont-c-plus-1ge - is a -30 dBm C+ receiver,
// 3 dB better than the -27 dBm class B+ receiver this family prints with FEC off. On the same plant
// that difference flips the downstream verdict, which is what the notes on each row claim and what
// this suite measures.
//
// The three rows are one vendor's family from two Calix datasheets: the 803G GigaPoint (250-00339
// Rev. 12) and the 812G/813G GigaHub pair (CLX-000-00907-1). All three print the same optical block -
// 1490 nm receiver -27.0 to -8.0 dBm, 1310 nm transmitter 0.5 to 5.0 dBm - and differ in premises
// ports, which is why the catalogue carries three and not one.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

const MODELS = ['calix-803g', 'calix-812g', 'calix-813g'];

test('three Calix rows, one vendor family, the class B+ receive window on all of them', function () {
  for (const model of MODELS) {
    const row = registry.get('ont', model);
    assert.strictEqual(row.kind, 'ont');
    assert.strictEqual(row.vendor, 'Calix');
    assert.strictEqual(row.pon, 'gpon');
    assert.strictEqual(row.txPowerDbmMin, 0.5, model + ' launches at the class B+ floor');
    assert.strictEqual(row.txPowerDbmMax, 5, model + ' launches at the class B+ ceiling');
    // -27.0 dBm is the 803G sheet's class B+ figure and the 812G/813G sheet's single receiver range;
    // -30.0 is the same family's C+ mode WITH FEC, which one receiver figure per row cannot carry.
    assert.strictEqual(row.rxSensitivityDbm, -27, model + ' carries the FEC-off receiver, not the C+ one');
    assert.strictEqual(row.rxOverloadDbm, -8, model + ' saturates at the class B+ overload');
    assert.ok(/^https:\/\//.test(row.sourceUrl || ''), model + ' names the datasheet its figures came from');
    assert.ok(/Calix/.test(row.notes), model + ' names the document');
    assert.ok(/[Rr]eplace/.test(row.notes), model + ' tells the buyer to replace it with the purchased unit');
    assert.ok(/-30\.0/.test(row.notes), model + ' records the FEC-only C+ figure it does not carry');
    assert.ok(/58 km/.test(row.notes) && /0-40 C/.test(row.notes),
      model + ' records the reach the engine cannot enforce and the indoor rating');
  }
});

test('the three rows differ in premises ports, which is the whole reason for three', function () {
  // These three expectations used to read `{ ge: 1 }`, `{ ge: 4 }` and `{ ge: 4, wifi: 1 }`, i.e. the
  // family carried no voice line at all - while every row's own label read '+ 1 POTS' or '+ 2 POTS'
  // and each sheet's ordering table printed the same ('100-04255 ... 803G GigaPoint, 1 GE, 1 POTS',
  // '100-04257 ... 812G-1 GigaHub, 2 POTS, 4 GE, 1 USB'). The old shape agreed with a data-only SFU
  // that the 803G is not, and a terminal list built from `ports` had no voice line to show. The
  // counts now come from the sheets' Telephony blocks ('Number of lines: 1' / 'Number of lines: 2'),
  // and the rows still differ in what the three builds are sold as: GE count, radio, voice count.
  assert.deepStrictEqual(registry.get('ont', 'calix-803g').ports, { ge: 1, pots: 1 }, 'GigaPoint: one GE and its one voice line');
  assert.deepStrictEqual(registry.get('ont', 'calix-812g').ports, { ge: 4, pots: 2 }, 'GigaHub: four GE, two voice lines, no radio');
  assert.deepStrictEqual(registry.get('ont', 'calix-813g').ports, { ge: 4, wifi: 1, pots: 2 }, 'GigaHub with the radio and the same two voice lines');
  // The ordering codes are in the notes because they are how the two GigaHub builds are told apart.
  assert.ok(/100-04257/.test(registry.get('ont', 'calix-812g').notes), '812G names its order code');
  assert.ok(/100-04259/.test(registry.get('ont', 'calix-813g').notes), '813G names its order code');
  assert.ok(/2\.4 GHz/.test(registry.get('ont', 'calix-813g').notes), 'the radio is 2.4 GHz, not 5 GHz');
});

// The plant the notes quote: 20 km of g652d-loose-12 at 0.22 dB/km = 4.40 dB, a 1:64 spliced PLC
// (18.06 + 2.44 excess = 20.50), 4 fusion splices = 0.40, 2 SC/APC matings = 0.60, so
// ODN = 4.40 + 20.50 + 0.40 + 0.60 = 25.90 dB. gpon-b-plus-8 launches at 1.5 dBm, so the receiver
// reads -24.40 dBm: 2.60 dB above a -27 dBm sensitivity, 3 dB short of the 3 dB margin, and 2.10 dB
// inside the 28 dB class.
function plant(ont) {
  return {
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: ont },
    spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
    splices: 4,
    connectors: 2,
    splitters: [{ model: 'plc-1x64-sca' }]
  };
}

test('the same plant fails a Calix row and passes the generic C+ row', function () {
  for (const model of MODELS) {
    const calix = engine.budget.opticalBudget(plant(model), registry);
    close(calix.odnLossDb, 25.9, 0.001, model + ' ODN: 4.40 + 20.50 + 0.40 + 0.60');
    close(calix.headroomDb, 2.6, 0.001, model + ' headroom: 1.5 - 25.90 + 27 = 2.60');
    assert.strictEqual(calix.verdict, 'fail', model + ' is 3 dB short of the design margin');
    close(calix.classHeadroomDb, 2.1, 0.001, 'the class verdict is the OLT end: 28 - 25.90');

    const generic = engine.budget.opticalBudget(plant('gpon-ont-4ge'), registry);
    close(generic.headroomDb - calix.headroomDb, 3, 0.001,
      'the -30 dBm generic row reads exactly 3 dB more on this plant');
    assert.strictEqual(generic.verdict, 'ok', 'and the verdict flips on the same fibre');
    close(generic.classHeadroomDb, calix.classHeadroomDb, 0.001,
      'only the CPE receiver moved; the class is set at the OLT');
  }
});

done();
