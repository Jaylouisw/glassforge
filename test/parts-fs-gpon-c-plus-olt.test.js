'use strict';
// The catalogue's pluggable OLT family was XG-PON and XGS-PON only. Its GPON rung had one row,
// uf-gp-b-plus-1, and that row's own note ends "a plan that genuinely needs 1:128 wants the C+ module" -
// which did not exist: every class C+ root was an 8-, 16- or 32-port card. This suite holds the new
// FS GSFP-43-20C row (parts/olt/fs-gsfp-43-20c.json) to the figures its datasheet prints, to the class
// arithmetic parts-registry.test.js enforces on every OLT row, and to the module it refuses by name:
// Ubiquiti's UF-GP-C+, sold as C+ with a -30 dBm receiver, which costs 2 dB of upstream headroom on the
// same glass. Every figure below is derived in the comment beside it, so an editor has to disagree with
// arithmetic rather than with history.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const parts = engine.parts;

const SFP = 'fs-gsfp-43-20c';
const CHASSIS = 'gpon-c-plus-8';   // the class C+ card, the same -32 dBm receiver
const ONT = 'uf-nano-g';           // launch 0.5..5 dBm, sensitivity -27 dBm

// 1:128 spliced, 4 fusion splices, 2 SC/APC matings - one plant, both roots.
function budgetAt(oltModel, wavelength, lengthM, splitter) {
  return budget.opticalBudget({
    olt: { model: oltModel },
    ont: { model: ONT },
    wavelength: wavelength,
    direction: wavelength === 1310 ? 'up' : 'down',
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splitters: [{ model: splitter }],
    splices: 4,
    connectors: 2
  }, registry);
}

test('the row is the GSFP-43-20C C+ column, field for field, one port', function () {
  const olt = registry.get('olt', SFP);
  const check = parts.validateSpec(olt);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.strictEqual(olt.pon, 'gpon');
  assert.strictEqual(olt.class, 'C+');
  assert.strictEqual(olt.txPowerDbmMin, 3, 'Mean Launched Power(C+) floor');
  assert.strictEqual(olt.txPowerDbmMax, 7, 'Mean Launched Power(C+) ceiling');
  assert.strictEqual(olt.rxSensitivityDbm, -32, 'Sensitivity(C+) at BER<1e-4, the FEC figure');
  assert.strictEqual(olt.rxOverloadDbm, -12, 'Overload(C+)');
  assert.strictEqual(olt.ports, 1, 'one SFP is one splitter site');
  assert.strictEqual(olt.maxSplitRatio, 128, 'the ratio a 32 dB ODN supports');
  assert.strictEqual(olt.budgetDb, 32, 'class C+ ODN budget, G.984.2 Table V.2');
  assert.ok(/^https:\/\//.test(olt.sourceUrl), olt.sourceUrl);
  // The sheet prints two receiver figures and the row has to say which it took: -30 dBm at BER<1e-10,
  // -32 dBm at BER<1e-4. A note that quotes one number without the other hides the choice.
  assert.ok(/-30 dBm at BER<1e-10/.test(olt.notes) && /-32 dBm at BER<1e-4/.test(olt.notes),
    'the notes carry both receiver figures the sheet prints');
  assert.ok(/GSFP-43-20C/.test(olt.notes), 'the notes name the sheet');
  assert.ok(/replace the row with the SFP actually purchased/.test(olt.notes),
    'the replacement caveat travels with the figures');
});

test('the receiver reaches the class budget the catalogue\'s lowest-launch ONU would spend', function () {
  const olt = registry.get('olt', SFP);
  // test/parts-registry.test.js holds every OLT row to this: the catalogue's lowest ONU launch floor, as
  // a whole decibel of upstream, must still reach budgetDb. The floor is 0 dBm (vsol-v2802gw), so
  // 0 - (-32) = 32 reaches class C+'s 32 dB exactly. A -30 dBm receiver reads 30 and is refused there -
  // which is why the Ubiquiti UF-GP-C+, sold as C+, is not this row.
  const onts = registry.all('ont').filter(function (o) { return o.pon === 'gpon'; });
  const floor = Math.min.apply(null, onts.map(function (o) { return o.txPowerDbmMin; }));
  close(floor, 0, 0.0001, 'the catalogue\'s lowest GPON ONU launch floor');
  close(floor - olt.rxSensitivityDbm, 32, 0.0001, '0 - (-32): the class budget, reached');
  assert.ok(floor - olt.rxSensitivityDbm >= olt.budgetDb, 'the receiver does not undercut its own class');
  // And the 0.5 dBm class floor that a conformant CPE launches at: 0.5 - (-32) = 32.5.
  close(registry.get('ont', ONT).txPowerDbmMin - olt.rxSensitivityDbm, 32.5, 0.0001, '0.5 - (-32)');
});

test('on the same glass a -30 dBm module fails where this one ships, and the class verdict agrees', function () {
  // 1:128 on plc-1x128-sca: 21.07 dB of split plus 2.73 dB of excess = 23.80 dB. 10 km of g652d-loose-12
  // at 1310 nm is 0.35 x 10 = 3.50 dB, four fusion splices 0.40, two SC/APC matings 0.60 -> ODN 28.30 dB.
  // Upstream receive 0.5 - 28.30 = -27.80 dBm: 4.20 dB of headroom against this row's -32, and 2.20
  // against the -30 dBm receiver the Ubiquiti module publishes - a 2 dB difference that is the whole
  // distance between 'marginal' at the 3 dB margin and 'fail'.
  const up = budgetAt(SFP, 1310, 10000, 'plc-1x128-sca');
  close(up.odnLossDb, 28.30, 0.001, '23.80 + 3.50 + 0.40 + 0.60');
  close(up.headroomDb, 4.20, 0.001, '0.5 - 28.30 against -32 dBm');
  assert.strictEqual(up.verdict, 'marginal', '4.20 dB clears the margin and trips the 5 dB ok band');
  // The module this row refuses, by its published figure: 4.20 - 2.00 = 2.20 dB, under the 3 dB margin.
  close(up.headroomDb - 2.00, 2.20, 0.001, 'a -30 dBm receiver on the same ODN');
  assert.ok(up.headroomDb - 2.00 < 3, 'the -30 dBm module would read fail on this plant');
  // The second verdict does not separate them: 32 - 28.30 = 3.70 dB of class headroom either way, so a
  // budget quoted on the class alone calls the two receivers interchangeable.
  close(up.classHeadroomDb, 3.70, 0.001, 'class budget 32 - ODN 28.30');
  // Downstream the two rows are the same part, because class C+ launch is 3..7 dBm on either.
  const down = budgetAt(SFP, 1490, 10000, 'plc-1x128-sca');
  const card = budgetAt(CHASSIS, 1490, 10000, 'plc-1x128-sca');
  close(down.odnLossDb, 27.00, 0.001, '23.80 + 2.20 (1490 nm) + 0.40 + 0.60');
  close(down.headroomDb, 3.00, 0.001, '3.0 dBm launch into -27.0 dBm');
  close(down.headroomDb, card.headroomDb, 0.0001, 'the downstream window is the class, not the vendor');
  // Upstream against the C+ card itself: identical optics, so identical numbers - the row is the class.
  const cardUp = budgetAt(CHASSIS, 1310, 10000, 'plc-1x128-sca');
  close(up.headroomDb, cardUp.headroomDb, 0.0001, 'one receiver, two products');
  close(up.odnLossDb, cardUp.odnLossDb, 0.0001, 'one ODN');
});

test('an ordinary 1:8 site is not refused, and a sub-class one is refused by name', function () {
  // 1:8 at 3 km: 10.50 dB of split (9.03 + 1.47) + 1.05 of fibre at 1310 + 1.00 -> ODN 12.55 dB,
  // receive 0.5 - 12.55 = -12.05 dBm, 19.95 dB of headroom. A splitter site this row must not refuse.
  const site = budgetAt(SFP, 1310, 3000, 'plc-1x8-sca');
  close(site.odnLossDb, 12.55, 0.001, '10.50 + 1.05 + 0.40 + 0.60');
  close(site.headroomDb, 19.95, 0.001, '0.5 - 12.55 against -32 dBm');
  assert.strictEqual(site.verdict, 'ok', 'a 1:8 aerial site is a normal plant for this module');
  // And the -12 dBm overload, 4 dB earlier than class B+'s -8: a 1:8 site 500 m out is 11.68 dB of ODN,
  // so even a 0 dBm ONU lands at -11.68 dBm - above the overload. The row refuses with the pad named
  // rather than passing in silence.
  const thin = budgetAt(SFP, 1310, 500, 'plc-1x8-sca');
  close(thin.odnLossDb, 11.675, 0.001, '10.50 + 0.175 + 0.40 + 0.60');
  assert.strictEqual(thin.verdict, 'fail', 'a sub-class plant overdrives a C+ receiver');
  assert.ok(thin.reasons.join(' ').indexOf('overload point -12 dBm') !== -1, thin.reasons.join(' | '));
  assert.ok(thin.reasons.join(' ').indexOf(SFP) !== -1, 'the refusal names the row, not a generic receiver');
});

done();
