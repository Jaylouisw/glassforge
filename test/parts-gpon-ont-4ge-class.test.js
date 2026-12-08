'use strict';
// gpon-ont-4ge is engine/design.js's PON default (DEFAULTS.pon.ont), so it is the CPE named in every
// synthesised design and in the printed plan - and its label used to read 'GPON ONT 4x GE', which hides
// the one field that decides each customer's verdict. The receiver is class C+ at -30 dBm, and that
// -30 dBm is a FEC figure (G.984.2 Appendix V, Table V.1, NOTE 2): with FEC off the same CPE is the
// class B+ -27 dBm row, and 3 dB of the headroom this row promises is not there. Measured on a
// 25.90 dB ODN that sits 2.10 dB inside class B+'s 28 dB, this row reads 5.60 dB of headroom and 'ok'
// while gpon-ont-b-plus-4ge reads 2.60 dB and 'fail' - so the label and the caveat are the difference
// between approving a B+ plant against the CPE on the wall and against a receiver nobody bought.
// This suite pins the label, the class figures, the FEC caveat and the engine's own numbers to the row.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const design = engine.design;

const MODEL = 'gpon-ont-4ge';
const C_PLUS = 'gpon-c-plus-8';
const B_PLUS = 'gpon-b-plus-8';

/** The default C+ plant docs/OPTICAL.md quotes: 3 km of feeder, one 1:8, 4 splices, 2 matings. */
function defaultPlant(ont) {
  return {
    olt: { model: C_PLUS }, ont: { model: ont }, wavelength: '1490',
    spans: [{ cable: 'g652d-loose-24', lengthM: 3000 }],
    splitters: [{ model: 'plc-1x8-sca' }], splices: 4, connectors: 2
  };
}

/** 20 km of G.652.D behind one 1:64 - the plant the B+ sibling's own notes measure. */
function deepPlant(ont, olt) {
  return {
    olt: { model: olt }, ont: { model: ont }, wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
    splitters: [{ model: 'plc-1x64-sca' }], splices: 4, connectors: 2
  };
}

test('the row publishes the class C+ ONU figures of G.984.2 Table V.1', function () {
  const ont = registry.get('ont', MODEL);
  assert.strictEqual(ont.pon, 'gpon', 'a GPON customer end');
  assert.strictEqual(ont.txPowerDbmMin, 0.5, 'C+ ONU launch floor is +0.5 dBm');
  assert.strictEqual(ont.txPowerDbmMax, 5, 'C+ ONU launch ceiling is +5 dBm');
  assert.strictEqual(ont.rxSensitivityDbm, -30, 'C+ ONU sensitivity is -30 dBm');
  assert.strictEqual(ont.rxOverloadDbm, -8, 'overload is -8 dBm, shared with class B+ (NOTE 3)');
  assert.strictEqual(ont.ports.ge, 4, 'four GE ports, as the label says');
  // 3 dB is the whole difference from the B+ CPE, and it is conditional on FEC.
  const bPlus = registry.get('ont', 'gpon-ont-b-plus-4ge');
  assert.strictEqual(ont.rxSensitivityDbm - bPlus.rxSensitivityDbm, -3, 'C+ is 3 dB more sensitive than B+');
});

test('the label names the class, and the note carries the FEC caveat that makes -30 dBm real', function () {
  const ont = registry.get('ont', MODEL);
  // The palette shows the label, not the notes: 'GPON ONT 4x GE' said nothing about the class, so the
  // default CPE looked interchangeable with gpon-ont-b-plus-4ge, which is 3 dB away.
  assert.ok(ont.label.indexOf('class C+') !== -1, 'the label names the class: ' + ont.label);
  assert.strictEqual(ont.label, 'GPON ONT class C+ 4x GE');
  // NOTE 2 of Table V.1: the -30 dBm assumes RS(255,239) FEC with B+ detector technology.
  assert.ok(ont.notes.indexOf('RS(255,239) FEC') !== -1, 'the note names the FEC assumption');
  assert.ok(/NOTE 2/.test(ont.notes), 'the note cites the table note it rests on');
  assert.ok(/gpon-ont-b-plus-4ge/.test(ont.notes), 'the note names the B+ row a FEC-off plant must use');
  assert.ok(/replace the sensitivity/i.test(ont.notes), 'the replacement caveat is still there');
  assert.ok(ont.sourceUrl.indexOf('https://') === 0, ont.sourceUrl);
});

test('the default PON design is rooted on C+ and finished on this row, so the pair is class-consistent', function () {
  assert.strictEqual(design.DEFAULTS.pon.ont, MODEL, 'this row is the auto-design CPE default');
  assert.strictEqual(design.DEFAULTS.pon.olt, C_PLUS, 'beside the C+ root');
  const olt = registry.get('olt', C_PLUS);
  // gpon + c+ -> CLASS_BUDGET_DB['gpon-c+'] = 32 dB, the second, independent verdict.
  assert.strictEqual(engine.parts.CLASS_BUDGET_DB['gpon-' + olt.class.toLowerCase()], 32);
  assert.strictEqual(olt.budgetDb, 32, 'the OLT row carries the class budget it is judged against');
});

test('the default C+ plant budgets the way the note says it does', function () {
  const r = budget.opticalBudget(defaultPlant(MODEL), registry);
  // 9.03 split + 1.47 excess = 10.50, + 3.0 km x 0.22 = 0.66, + 4 x 0.10 = 0.40, + 2 x 0.30 = 0.60.
  close(r.odnLossDb, 12.16, 0.001, 'ODN 10.50 + 0.66 + 0.40 + 0.60 = 12.16 dB');
  close(r.rxPowerDbm, -9.16, 0.001, '3.0 dBm launch floor - 12.16 dB');
  close(r.headroomDb, 20.84, 0.001, '3.0 + 30 - 12.16 = 20.84 dB of receiver headroom');
  close(r.classHeadroomDb, 19.84, 0.001, '32 - 12.16 = 19.84 dB inside class C+');
  assert.strictEqual(r.verdict, 'ok', 'a 12.16 dB C+ ODN is audible inside the 3 dB margin');
  assert.strictEqual(r.sensitivityDbm, -30, 'budgeted against this row, not the B+ -27');
});

test('on a B+ plant the same glass passes this row and fails the B+ CPE', function () {
  // The B+ card launches at 1.5 dBm: 1.5 + 30 - 25.90 = 5.60 dB here, 1.5 + 27 - 25.90 = 2.60 dB on the
  // B+ CPE. Both are 2.10 dB inside the 28 dB class, so the class verdict cannot tell them apart.
  const here = budget.opticalBudget(deepPlant(MODEL, B_PLUS), registry);
  const bPlus = budget.opticalBudget(deepPlant('gpon-ont-b-plus-4ge', B_PLUS), registry);
  close(here.odnLossDb, 25.9, 0.001, '20.50 splitter + 4.40 fibre + 0.40 + 0.60 = 25.90 dB');
  close(bPlus.odnLossDb, 25.9, 0.001, 'the same plant, so the same ODN');
  close(here.headroomDb, 5.6, 0.001, '1.5 + 30 - 25.90 = 5.60 dB');
  close(bPlus.headroomDb, 2.6, 0.001, '1.5 + 27 - 25.90 = 2.60 dB');
  assert.strictEqual(here.verdict, 'ok', 'this row clears the 3 dB margin');
  assert.strictEqual(bPlus.verdict, 'fail', 'the B+ CPE on the same glass does not');
  close(here.classHeadroomDb, 2.1, 0.001, 'both are 2.10 dB inside the 28 dB class');
  close(bPlus.classHeadroomDb, 2.1, 0.001, 'the class verdict is the OLT class, not the CPE');
});

test('a thin C+ plant overdrives the -8 dBm point at the top of the window, and the pad is named', function () {
  const r = budget.opticalBudget(defaultPlant(MODEL), registry);
  // At the +7 dBm ceiling the 12.16 dB ODN arrives 2.84 dB above -8 dBm: 7 - 12.16 = -5.16, 2.84 over.
  const pad = r.launchWindowPad;
  assert.ok(pad, 'the engine reports the band: ' + JSON.stringify(pad));
  close(pad.overDb, 2.84, 0.01, '2.84 dB above the overload point at 7 dBm');
  assert.strictEqual(pad.padDb, 3, 'a 3 dB inline pad closes it');
  assert.strictEqual(pad.atTxDbm, 7, 'sized at the top of the launch window');
  assert.ok((r.warnings || []).some(function (w) { return w.indexOf(MODEL) !== -1; }),
    'the warning names this row by model: ' + (r.warnings || []).join(' | '));

  // 15 dB is the ceiling-safe floor: 7 - (-8) = 15, which is 2 dB under the class' own 17 dB floor, so a
  // plant that stays inside class C+ cannot overdrive it at the top of the window.
  const deep = budget.opticalBudget(deepPlant(MODEL, C_PLUS), registry);
  assert.strictEqual(deep.launchWindowPad, null, 'a 25.90 dB ODN at +7 dBm lands at -18.90, under overload');
});

done();

