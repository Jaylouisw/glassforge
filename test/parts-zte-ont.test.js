'use strict';
// The catalogue had no ZTE ONT: a plant built round ZXHN gateways had to name a generic row, and the
// generic four-port row is a C+ receiver (-30 dBm), 3 dB deeper than the unit on the wall. ZTE's own
// "ZXHN F6201B Product Description" (© 2025, hosted by ZTE) prints the GPON interface indices in
// Table 5-2 - 0.5-5 dBm output, -27 dBm sensitivity, -8 dBm saturation - so the row is the vendor's
// print, and it lands exactly on the G.984.2 class B+ ONU windows. This suite holds the row to the
// sheet and measures the 3 dB the generic row was handing a design.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

test('the row carries ZTE Table 5-2 figures, not the class B+ row renamed', function () {
  const ont = registry.get('ont', 'zte-f6201b');
  assert.strictEqual(ont.pon, 'gpon');
  assert.strictEqual(ont.txPowerDbmMin, 0.5, 'output optical power 0.5-5 dBm, Table 5-2');
  assert.strictEqual(ont.txPowerDbmMax, 5);
  assert.strictEqual(ont.rxSensitivityDbm, -27, 'receive sensitivity -27 dBm, Table 5-2');
  assert.strictEqual(ont.rxOverloadDbm, -8, 'saturation optical power of the receiver -8 dBm, Table 5-2');
  assert.strictEqual(ont.ports.ge, 4, 'four 10/100/1000Base-T ports, Table 3-1');
  assert.strictEqual(ont.ports.wifi, 1, '2x2 11ax on both bands');
  assert.strictEqual(ont.ports.pots, undefined, 'this model has no RJ-11: the F670L sibling is the voice unit');
  assert.ok(/^https:\/\/www\.zte\.com\.cn\//.test(ont.sourceUrl), 'cited to ZTE, not a reseller copy: ' + ont.sourceUrl);
});

test('the same 20 km B+ plant is 3 dB tighter on this CPE than on the generic four-port row', function () {
  // 20 km x 0.22 dB/km = 4.40 dB of fibre; 1:64 split = 20.50; 4 fusion splices = 0.40;
  // 2 SC/APC matings = 0.60 -> ODN 25.90 dB.
  // gpon-b-plus-8 launches at +1.5 dBm: 1.5 - (-27) = 28.5 against this row, 1.5 - (-30) = 31.5
  // against gpon-ont-4ge. Minus the 25.90 dB ODN: 2.60 and 5.60 dB of headroom.
  const plant = {
    olt: { model: 'gpon-b-plus-8' }, wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
    splitters: [{ model: 'plc-1x64-sca' }], splices: 4, connectors: 2
  };
  const zte = budget.opticalBudget(Object.assign({ ont: { model: 'zte-f6201b' } }, plant), registry);
  const generic = budget.opticalBudget(Object.assign({ ont: { model: 'gpon-ont-4ge' } }, plant), registry);

  assert.strictEqual(zte.odnLossDb, 25.9, '4.40 + 20.50 + 0.40 + 0.60 = 25.90 dB');
  assert.strictEqual(generic.odnLossDb, 25.9, 'the same plant, so the same ODN');
  assert.strictEqual(zte.headroomDb, 2.6, '1.5 + 27 - 25.9 = 2.6 dB');
  assert.strictEqual(generic.headroomDb, 5.6, '1.5 + 30 - 25.9 = 5.6 dB');
  assert.strictEqual(zte.verdict, 'fail', '2.60 dB is under the default 3 dB margin');
  assert.strictEqual(generic.verdict, 'ok', '5.60 dB clears it - which is the 3 dB this CPE does not have');
  // Two independent verdicts: the class is set at the OLT end and does not move with the CPE.
  assert.strictEqual(zte.classHeadroomDb, 2.1, '28 dB class - 25.90 ODN = 2.10 dB');
  assert.strictEqual(generic.classHeadroomDb, 2.1, 'the class verdict is the same on both rows');
});

test('a 0.5-5 dBm launch into a -8 dBm receiver is the class B+ floor, so a bare patch needs a 13 dB pad', function () {
  // 20 m x 0.22 dB/km = 0.0044; 2 fusion splices = 0.20 -> ODN 0.204 dB.
  // 5 dBm ceiling - (-8) = 13 dB, which is exactly G.984.2's class B+ ODN floor.
  const short = {
    olt: { model: 'gpon-b-plus-8' }, wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 20 }], splices: 2
  };
  const r = budget.opticalBudget(Object.assign({ ont: { model: 'zte-f6201b' } }, short), registry);
  assert.strictEqual(r.odnLossDb, 0.204);
  assert.strictEqual(r.verdict, 'fail', 'a bare patch blinds this receiver');
  assert.ok(r.attenuator && r.attenuator.padDb === 13, 'the pad is the 13 dB class floor: ' + JSON.stringify(r.attenuator));
  assert.ok(r.reasons.some(function (why) { return why.indexOf('overload') !== -1; }),
    'the refusal names the overload, not the budget: ' + r.reasons.join(' | '));

  // The overload point is the same -8 dBm as the generic row, so naming the ZTE unit must not change
  // the pad a plant already carries.
  const generic = budget.opticalBudget(Object.assign({ ont: { model: 'gpon-ont-4ge' } }, short), registry);
  assert.strictEqual(generic.attenuator && generic.attenuator.padDb, r.attenuator.padDb,
    'both receivers saturate at -8 dBm, so the pad does not move with the CPE');
});

done();
