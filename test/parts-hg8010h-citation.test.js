'use strict';
// parts/ont/huawei-hg8010h.json quoted Huawei's "EchoLife HG8040H/HG8012H/HG8010H GPON Terminal
// Product Description" (V300R013C00, Table 4-1) through a third-party mirror, dl.meshnet.nl, and that
// host stopped resolving: on 2026-12-10 the name answers no A record at all (curl exits 000,
// nslookup "no response from server"), so the one document every optical figure in this row rests on
// could not be opened by anybody reading the catalogue. A sweep of all 367 sourceUrl values in this
// catalogue the same day found it the single citation whose host has gone - the other non-200 answers
// were 403 bot walls and a transient 500 from a generator that serves its PDF on retry.
//
// The fix is the one this lane has used twice (#1069, #1078): cite the Internet Archive capture of the
// SAME document rather than a lookalike. The capture was read, not assumed - Table 4-1 prints SC/APC,
// 20 km, ITU-T G.984.2 CLASS B+, Tx 1310 / Rx 1490, 0.5 to 5.0 dBm launch, > 10 dB extinction, -27 dBm
// receiver sensitivity and -8 dBm overload - so the row's figures are unchanged and only their address
// moved. Huawei's own support page for the model is recorded in the note for the day the capture goes.
// This suite holds the row to that citation, so a later "repair" back to the dead host fails instead of
// re-citing a document nobody can open, and to the decibels the row is worth on a plant.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

const MODEL = 'huawei-hg8010h';
const DEAD = 'https://dl.meshnet.nl/Handleidingen/NT/Huawei%20EchoLife%20HG8010H/Manual.pdf';
const CAPTURE = 'https://web.archive.org/web/20250110114113/' + DEAD;

// A B+ head end into this ONT over 20 km of G.652.D, one 1:64 spliced PLC, four fusion joints, two
// SC/APC matings:
//   fibre   20 x 0.22 = 4.40
//   chip    plc-1x64-sca: 18.06 split + 2.44 excess = 20.50
//   joints  4 x 0.10 = 0.40
//   matings 2 x 0.30 = 0.60
//   -> ODN 25.90 dB
//   B+ launches 1.5 dBm into a -27 dBm receiver: headroom = 1.5 + 27 - 25.90 = 2.60 dB.
//   Class: 28 dB B+ budget - 25.90 = 2.10 dB, which the OLT sets whatever the ONT is.
const ODN = 4.40 + 20.50 + 0.40 + 0.60;
function plant(ont) {
  return {
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: ont },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
    splitters: [{ model: 'plc-1x64-sca' }],
    splices: 4,
    connectors: 2
  };
}

test('the row cites an address that opens, not the mirror host that stopped resolving', function () {
  const row = registry.get('ont', MODEL);
  assert.ok(row, 'the HG8010H row loads');
  assert.strictEqual(row.sourceUrl, CAPTURE,
    'sourceUrl is the archive capture of the document the figures come from: ' + row.sourceUrl);
  assert.notStrictEqual(row.sourceUrl, DEAD,
    'never the bare mirror address, which answers no A record: ' + row.sourceUrl);
  assert.ok(row.sourceUrl.indexOf('://web.archive.org/') !== -1,
    'a capture is cited as a capture: ' + row.sourceUrl);
  assert.ok(row.sourceUrl.indexOf('HG8010H/Manual.pdf') !== -1,
    'and of the same PDF, not a lookalike: ' + row.sourceUrl);
});

test('the note records where the sheet lives and why the URL looks like that', function () {
  const row = registry.get('ont', MODEL);
  assert.ok(row.notes.indexOf('WHERE THIS SHEET LIVES') !== -1,
    'the note names the section that carries the re-citation');
  assert.ok(row.notes.indexOf('Internet Archive') !== -1, 'and that the copy is an archive capture');
  assert.ok(row.notes.indexOf('20250110114113') !== -1, 'and which snapshot was read');
  assert.ok(row.notes.indexOf('no longer resolves') !== -1, 'and why the old address was dropped');
  assert.ok(row.notes.indexOf('support.huawei.com') !== -1,
    'and where the vendor hosts it, for the day the capture goes');
});

test('no figure moved when the citation did: the class B+ windows and their 2.60 dB', function () {
  const row = registry.get('ont', MODEL);
  const check = engine.parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + (check.errors || []).join('; '));
  assert.strictEqual(row.pon, 'gpon');
  assert.strictEqual(row.txPowerDbmMin, 0.5, 'Table 4-1: 0.5 dBm to 5.0 dBm launch');
  assert.strictEqual(row.txPowerDbmMax, 5);
  assert.strictEqual(row.rxSensitivityDbm, -27, 'Table 4-1: minimum receiver sensitivity');
  assert.strictEqual(row.rxOverloadDbm, -8, 'Table 4-1: maximum overload optical power');
  assert.deepStrictEqual(row.ports, { ge: 1 }, 'one GE port: a bridging ONT');

  const onRow = budget.opticalBudget(plant(MODEL), registry);
  close(onRow.odnLossDb, ODN, 0.01, 'ODN');
  assert.strictEqual(onRow.odnLossDb, 25.9, '4.40 + 20.50 + 0.40 + 0.60');
  close(onRow.headroomDb, 2.6, 0.01, 'headroom');
  assert.strictEqual(onRow.verdict, 'fail', '2.60 dB is under the 3 dB default margin');
  close(onRow.classHeadroomDb, 2.1, 0.01, 'class headroom');

  // The catalogue's C+ 4GE row is a different receiver and a different plant: 1.5 + 30 - 25.90.
  const onCPlus = budget.opticalBudget(plant('gpon-ont-4ge'), registry);
  close(onCPlus.headroomDb, 5.6, 0.01, 'C+ receiver headroom');
  assert.strictEqual(onCPlus.verdict, 'ok');
  // The class verdict is the OLT's, so it does not move with the ONT - the reason this row exists.
  close(onCPlus.classHeadroomDb, onRow.classHeadroomDb, 0.001, 'class headroom is the same on both');
});

done();
