'use strict';
// Calix carried two XGS-PON roots (an E7-2 XG1601 shelf at class N2, an E9-2 GP1611 at GPON B+) and
// three customer ends, all of them GPON: a Calix XGS-PON plant had to terminate on another vendor's
// ONT or on the generic xgs-pon-ont-1xge, a class figure with no product behind it. The GP4201X is
// Calix's 10G XGS-PON demarcation box. This suite drives the budget rather than reading the file,
// because the two numbers that decide a plant on this row are the receiver floor and the overload
// point, and only the engine can say where they bind.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// 12 km of g652d-loose-12 @ 1490 nm = 12 x 0.22 = 2.64; plc-1x32-sca = 15.05 split + 2.05 excess
// = 17.10; 4 fusion splices = 4 x 0.10 = 0.40; 2 SC/APC matings = 2 x 0.30 = 0.60 -> ODN 20.74 dB.
// xgs-pon-n2-16 launches at its +4.0 dBm floor, so receive = 4.0 - 20.74 = -16.74 dBm, headroom
// 28.00 - 16.74 = 11.26 dB against -28 dBm, and class headroom 31.00 - 20.74 = 10.26 dB.
function longDrop(overrides) {
  return Object.assign({
    olt: { model: 'xgs-pon-n2-16' },
    ont: { model: 'calix-gp4201x' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 12000 }],
    splitters: [{ model: 'plc-1x32-sca' }],
    splices: 4,
    connectors: 2
  }, overrides || {});
}

test("the GP4201X loads as Calix's XGS-PON customer end, on the sheet's own optics", function () {
  const ont = registry.get('ont', 'calix-gp4201x');
  assert.strictEqual(ont.vendor, 'Calix');
  assert.strictEqual(ont.pon, 'xgs-pon');
  // Calix 250-00442 Rev 14, PON characteristics: transmitter 1270 nm +4 to +9 dBm, receiver 1577 nm
  // -28 to -9 dBm. Those are the G.9807.1 class N2 ONU windows, so the row banks no extra decibel.
  assert.strictEqual(ont.txPowerDbmMin, 4);
  assert.strictEqual(ont.txPowerDbmMax, 9);
  assert.strictEqual(ont.rxSensitivityDbm, -28);
  assert.strictEqual(ont.rxOverloadDbm, -9);
  assert.strictEqual(ont.ports['10ge'], 1);
  assert.strictEqual(ont.ports.ge, 3);
  assert.strictEqual(ont.ports.pots, 2);
  assert.ok(/^https:\/\//.test(ont.sourceUrl), 'the row must cite an https datasheet: ' + ont.sourceUrl);
});

test("the row says its 29 dB ODN cap is class N1's and its receiver is class N2's", function () {
  const ont = registry.get('ont', 'calix-gp4201x');
  // A row that quietly carried 29 dB as if it were N2's 31 would read as a class figure it does not
  // have, which is the shape of the C+ SFP problem (gh#230). The sheet mixes the two.
  assert.ok(ont.notes.indexOf('29 dB') !== -1, "the sheet's ODN cap must be recorded: " + ont.notes);
  assert.ok(ont.notes.indexOf('class N1') !== -1, 'the 29 dB must be attributed to N1, not N2');
  assert.ok(ont.notes.indexOf('G.9807.1') !== -1, 'the receiver window must name the Recommendation');
});

test('a 12 km 1:32 estate on the E7-2 N2 root budgets where the arithmetic says', function () {
  const r = budget.opticalBudget(longDrop(), registry);
  close(r.odnLossDb, 20.74, 0.001, 'ODN: 2.64 + 17.10 + 0.40 + 0.60');
  close(r.rxPowerDbm, -16.74, 0.001, 'receive power at the +4.0 dBm launch floor');
  close(r.headroomDb, 11.26, 0.001, 'headroom against -28 dBm');
  close(r.classHeadroomDb, 10.26, 0.001, 'class headroom: 31 - 20.74');
  assert.strictEqual(r.verdict, 'ok');
  assert.strictEqual(r.reasons.length, 0);
  // The Calix root and the Calix CPE agree on the technology, which is the pair this row exists for.
  assert.strictEqual(registry.get('olt', 'xgs-pon-n2-16').pon, 'xgs-pon');
});

test("the receiver margin binds before class N2, and it lands on Calix's printed 29 dB", function () {
  // 34 km: 34 x 0.22 = 7.48, plc-1x64-sca = 18.06 + 2.44 = 20.50, 4 splices 0.40, 2 matings 0.60
  // -> ODN 28.98 dB, receive -24.98 dBm, headroom 3.02 dB: inside the 3 dB margin, marginal.
  const at34 = budget.opticalBudget(longDrop({
    spans: [{ cable: 'g652d-loose-12', lengthM: 34000 }],
    splitters: [{ model: 'plc-1x64-sca' }]
  }), registry);
  close(at34.odnLossDb, 28.98, 0.001, 'ODN at 34 km');
  close(at34.headroomDb, 3.02, 0.001, 'headroom: 28 - 24.98');
  assert.strictEqual(at34.verdict, 'marginal');
  // 35 km: 35 x 0.22 = 7.70 -> ODN 29.20 dB, receive -25.20 dBm, headroom 2.80 dB, under the margin.
  const at35 = budget.opticalBudget(longDrop({
    spans: [{ cable: 'g652d-loose-12', lengthM: 35000 }],
    splitters: [{ model: 'plc-1x64-sca' }]
  }), registry);
  close(at35.odnLossDb, 29.2, 0.001, 'ODN at 35 km');
  close(at35.headroomDb, 2.8, 0.001, 'headroom: 28 - 25.20');
  assert.strictEqual(at35.verdict, 'fail');
  // The launch floor and the 3 dB margin need 4.0 + 28 - 3 = 29 dB, which is the sheet's own ODN cap:
  // the engine stops approving within a fifth of a decibel of the figure Calix prints, but as
  // arithmetic, not a read of that field, because an `ont` row carries no budget for it to enforce.
  assert.ok(at34.odnLossDb < 29 && at35.odnLossDb > 29, 'the boundary sits at 29 dB');
});

test('an N1 root is 2 dB down in both verdicts, because class N1 launches lower', function () {
  // Same 8 km 1:16 estate: 8 x 0.22 = 1.76, plc-1x16-sca = 12.04 + 1.76 = 13.80, 0.40 + 0.60
  // -> ODN 16.56 dB. xgs-pon-n1-16 launches at its +2.0 dBm floor (class N1 OLT is 2..5 dBm, N2 is
  // 4..7), so receive is 2.0 - 16.56 = -14.56 dBm and headroom 13.44 dB; N2's +4.0 floor gives
  // -12.56 dBm and 15.44 dB. Two decibels, twice: once in the link and once in the class.
  const design = longDrop({
    spans: [{ cable: 'g652d-loose-12', lengthM: 8000 }],
    splitters: [{ model: 'plc-1x16-sca' }]
  });
  const n2 = budget.opticalBudget(design, registry);
  const n1 = budget.opticalBudget(Object.assign({}, design, { olt: { model: 'xgs-pon-n1-16' } }), registry);
  close(n2.odnLossDb, 16.56, 0.001, 'ODN: 1.76 + 13.80 + 0.40 + 0.60');
  close(n1.odnLossDb, n2.odnLossDb, 0.001, 'the ODN does not know which class the OLT declares');
  close(n2.rxPowerDbm, -12.56, 0.001, 'receive power at the N2 floor of +4.0 dBm');
  close(n1.rxPowerDbm, -14.56, 0.001, 'receive power at the N1 floor of +2.0 dBm');
  close(n2.headroomDb, 28 - 12.56, 0.001, 'headroom against -28 dBm, N2 root');
  close(n1.headroomDb, 28 - 14.56, 0.001, 'headroom against -28 dBm, N1 root');
  close(n2.classHeadroomDb, 31 - 16.56, 0.001, 'class N2 headroom');
  close(n1.classHeadroomDb, 29 - 16.56, 0.001, 'class N1 headroom');
  close(n2.classHeadroomDb - n1.classHeadroomDb, 2, 0.001, 'the one difference between the classes');
  assert.strictEqual(n2.verdict, 'ok');
  assert.strictEqual(n1.verdict, 'ok');
  // The GigaPoint's own receiver does not move with the root - it is the same row either way - and
  // the 2 dB the plant loses is the OLT's launch floor, not the CPE's sensitivity.
  close(n2.headroomDb - n1.headroomDb, 2, 0.001, 'the 2 dB is the launch floor, not the receiver');
  assert.strictEqual(registry.get('ont', 'calix-gp4201x').rxSensitivityDbm, -28);
});
test('a short span fails on overload and asks for a pad, not a longer run', function () {
  // 1 km = 0.22 dB + 4 splices 0.40 + 2 matings 0.60 = ODN 1.22 dB, receive +4.0 - 1.22 = +2.78 dBm.
  const r = budget.opticalBudget(longDrop({ spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }], splitters: [] }), registry);
  close(r.odnLossDb, 1.22, 0.001, 'ODN with no splitter');
  close(r.rxPowerDbm, 2.78, 0.001, 'receive power 11.78 dB above the -9 dBm overload point');
  assert.strictEqual(r.verdict, 'fail');
  assert.ok(/overload/.test(r.reasons[0]), 'the refusal must name overload: ' + r.reasons[0]);
  // +7.0 dBm at the top of the launch window needs 16 dB in front of a -9 dBm receiver; the engine asks
  // for 15 dB against the +4.0 dBm floor it budgets, and says up to 27 dB of ODN still passes.
  assert.ok(/15 dB inline pad/.test(r.reasons[0]), r.reasons[0]);
});

done();
