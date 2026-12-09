'use strict';
// A Calix CPE row named a voice line its own interfaces did not.
//
// All three Calix GPON customer ends in this catalogue are gateways with telephony: the 803G
// GigaPoint is the 1 GE + 1 POTS SFU, the 812G GigaHub is the 2 POTS + 4 GE build and the 813G is
// the same gateway with the 2.4 GHz radio. Each label said so, each `tags` array carried `2pots`,
// each note described the RJ-11 lines - and each `ports` object carried GE (and the radio) alone,
// because `ports` is a label the engine never budgets and so nothing failed when it was short.
//
// It is a label, but it is the one a terminal list, a BOM reconciliation or a triple-play check
// reads: `test/parts-calix-xgs-cpe.test.js` already asserts `ports.pots` on the GP4201X, so the
// field is part of what an ONT row says, and a row that is silent in it while its own name says
// "2 POTS" is a row two readers disagree about. The figures here are the sheets' ordering tables
// (100-04255 "803G GigaPoint, 1 GE, 1 POTS"; 100-04257 "812G-1 GigaHub, 2 POTS, 4 GE, 1 USB";
// 100-04259 "813G-1 GigaHub, 2 POTS, 4 GE, 2.4 GHz Wi-Fi, 1 USB") and their Telephony block
// ("Number of lines: 1" and "Number of lines: 2"), not a count inferred from the label.
//
// Nothing optical moves: the last test drives the budget on the plant the 803G row's own note
// measures, and pins the numbers to the arithmetic rather than to the history.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

test('the 803G GigaPoint carries the one voice line its order code names', function () {
  const ont = registry.get('ont', 'calix-803g');
  assert.strictEqual(ont.ports.ge, 1);
  // 100-04255: "803G GigaPoint, 1 GE, 1 POTS"; Telephony "Number of lines: 1".
  assert.strictEqual(ont.ports.pots, 1);
  assert.ok(/100-04255/.test(ont.notes), 'the ordering code the count came from must be recorded');
  assert.ok(/Number of lines: 1/.test(ont.notes), 'the Telephony block the count came from must be recorded');
});

test('the 812G GigaHub carries the two voice lines its order code names', function () {
  const ont = registry.get('ont', 'calix-812g');
  assert.strictEqual(ont.ports.ge, 4);
  // 100-04257: "812G-1 GigaHub, 2 POTS, 4 GE, 1 USB"; Telephony "Number of lines: 2".
  assert.strictEqual(ont.ports.pots, 2);
  assert.strictEqual(ont.ports.wifi, undefined, 'the 812G is the build without the radio');
  assert.ok(/100-04257/.test(ont.notes));
});

test('the 813G GigaHub carries the radio and the two voice lines, not one or the other', function () {
  const ont = registry.get('ont', 'calix-813g');
  assert.strictEqual(ont.ports.ge, 4);
  assert.strictEqual(ont.ports.wifi, 1);
  // 100-04259: "813G-1 GigaHub, 2 POTS, 4 GE, 2.4 GHz Wi-Fi, 1 USB".
  assert.strictEqual(ont.ports.pots, 2);
  assert.ok(/100-04259/.test(ont.notes));
});

test('a CPE whose sheet has no RJ-11 still carries no voice line', function () {
  // The guard against a blanket `pots`: Ubiquiti's UFiber datasheet lists one SC/APC WAN and one
  // GE LAN for UF-LOCO and no telephony at all, so its row must stay silent in the field rather
  // than inherit the count from the label convention above.
  assert.strictEqual(registry.get('ont', 'uf-loco').ports.pots, undefined);
  assert.strictEqual(registry.get('ont', 'calix-803g').ports.pots, 1);
});

test('the voice lines did not move a decibel: the 803G plant still budgets as its note says', function () {
  // 20 km of g652d-loose-12 at 1490 nm = 20 x 0.22 = 4.40; plc-1x64-sca = 18.06 split + 2.44 excess
  // = 20.50; 4 fusion splices = 4 x 0.10 = 0.40; 2 SC/APC matings = 2 x 0.30 = 0.60 -> ODN 25.90 dB.
  // gpon-b-plus-8 launches at its +1.5 dBm floor, so receive = 1.5 - 25.90 = -24.40 dBm, headroom
  // 27.00 - 24.40 = 2.60 dB against the 803G's -27 dBm receiver (below the 3 dB margin), and class
  // headroom 28.00 - 25.90 = 2.10 dB.
  const r = budget.opticalBudget({
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: 'calix-803g' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
    splitters: [{ model: 'plc-1x64-sca' }],
    splices: 4,
    connectors: 2
  }, registry);
  close(r.odnLossDb, 25.9, 0.001, 'ODN: 4.40 + 20.50 + 0.40 + 0.60');
  close(r.rxPowerDbm, -24.4, 0.001, 'receive power at the +1.5 dBm launch floor');
  close(r.headroomDb, 2.6, 0.001, 'headroom against -27 dBm');
  close(r.classHeadroomDb, 2.1, 0.001, 'class headroom: 28 - 25.90');
  assert.strictEqual(r.verdict, 'fail', '2.60 dB of headroom is under the 3 dB design margin');
});

done();
