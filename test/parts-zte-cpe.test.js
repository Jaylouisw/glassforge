'use strict';
// ZTE carried three OLT shelves and one customer end: a Wi-Fi 6 data gateway with no RJ-11, so a ZTE
// plant selling a phone line, or a plain Ethernet service, had to terminate on another vendor's CPE.
// The two rows added here are the F601 bridge and the F660 voice HGU. Both print -28 dBm for the
// receiver where f6201b prints -27, and 1 dB of CPE receiver is the difference between `ok` and
// `marginal` on a 10 km 1:64 class B+ estate - which is why this suite drives the budget instead of
// reading the files.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

// 10 km of g652d-loose-12 @ 1490 nm = 2.20; 4 fusion splices = 0.40; 2 SC/APC matings = 0.60;
// plc-1x64-sca = 18.06 split + 2.44 excess = 20.50  ->  ODN 23.70 dB.
// gpon-b-plus-8 launches at its +1.50 dBm floor, so receive = 1.50 - 23.70 = -22.20 dBm.
function estate(ont) {
  return {
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: ont },
    spans: [{ cable: 'g652d-loose-12', lengthM: 10000 }],
    splices: 4,
    connectors: 2,
    splitters: [{ model: 'plc-1x64-sca' }]
  };
}

test('both ZTE rows load as GPON customer ends with the vendor receiver', function () {
  for (const model of ['zte-f601', 'zte-f660']) {
    const ont = registry.get('ont', model);
    assert.strictEqual(ont.vendor, 'ZTE');
    assert.strictEqual(ont.pon, 'gpon');
    // ZTE's own sheets print 0.5~5 dBm launch and -28 dBm sensitivity for both units.
    assert.strictEqual(ont.txPowerDbmMin, 0.5);
    assert.strictEqual(ont.txPowerDbmMax, 5);
    assert.strictEqual(ont.rxSensitivityDbm, -28, model + ' carries the sheet figure, not the -27 class limit');
    assert.strictEqual(ont.rxOverloadDbm, -8);
    assert.ok(/^https:\/\//.test(ont.sourceUrl), model + ' must cite an https datasheet: ' + ont.sourceUrl);
  }
  // The port tables are the difference between the two rows: bridge vs voice gateway.
  const f601 = registry.get('ont', 'zte-f601');
  const f660 = registry.get('ont', 'zte-f660');
  assert.strictEqual(f601.ports.ge, 1);
  assert.strictEqual(f601.ports.pots, undefined, 'the F601 sheet lists no POTS port');
  assert.strictEqual(f660.ports.ge, 4);
  assert.strictEqual(f660.ports.pots, 2);
});

test('the F601 carries G.984.2 class overload and says so, because its sheet prints none', function () {
  const f601 = registry.get('ont', 'zte-f601');
  // The sheet this row cites prints sensitivity and launch power and no overload figure at all.
  assert.ok(f601.notes.indexOf('NOT on this sheet') !== -1, 'the row must label the -8 dBm as a class figure');
  assert.ok(f601.notes.indexOf('G.984.2') !== -1, f601.notes);
  const f660 = registry.get('ont', 'zte-f660');
  // The F660 sheet does print it, so there is nothing to attribute to the class there.
  assert.ok(f660.notes.indexOf('Overload Optical Power') !== -1, f660.notes);
});

test('1 dB of CPE receiver moves a 10 km 1:64 estate from marginal to ok', function () {
  const a = budget.opticalBudget(estate('zte-f601'), registry);
  const b = budget.opticalBudget(estate('zte-f660'), registry);
  const c = budget.opticalBudget(estate('zte-f6201b'), registry);
  close(a.odnLossDb, 23.7, 0.001, 'ODN: 2.20 + 0.40 + 0.60 + 20.50');
  close(a.rxPowerDbm, -22.2, 0.001, 'receive power at the +1.5 dBm launch floor');
  close(a.headroomDb, 5.8, 0.001, 'headroom against -28 dBm');
  close(a.classHeadroomDb, 4.3, 0.001, 'class headroom: 28 - 23.70');
  assert.strictEqual(a.verdict, 'ok');
  // Same row on the F660: the two ZTE sheets print the same receiver, so the budget cannot tell them apart.
  close(b.headroomDb, a.headroomDb, 0.001, 'F601 and F660 share the -28 dBm receiver');
  // f6201b prints -27 dBm and lands inside the marginal band (margin 3 dB + 2 dB).
  close(c.headroomDb, 4.8, 0.001, 'headroom against -27 dBm');
  assert.strictEqual(c.verdict, 'marginal');
  close(a.headroomDb - c.headroomDb, 1, 0.001, 'exactly the 1 dB between the two receiver prints');
  // The class verdict is the OLT end's and does not move with the CPE: three rows, one figure.
  close(b.classHeadroomDb, a.classHeadroomDb, 0.001, 'class headroom is set by the OLT');
  close(c.classHeadroomDb, a.classHeadroomDb, 0.001, 'class headroom is set by the OLT');
});

test('the F670L is not a row, because its sheet prints no optical figures', function () {
  // ZTE's F670L datasheet lists interfaces (4x RJ-45, 1x RJ-11, dual-band Wi-Fi) and not one dBm, so a
  // row for it would carry invented optics. Adding it later means citing a sheet that prints them.
  assert.strictEqual(registry.byKind.ont.has('zte-f670l'), false);
  const f6201b = registry.get('ont', 'zte-f6201b');
  assert.ok(f6201b.notes.indexOf('no optical figures') !== -1, 'f6201b records the exclusion: ' + f6201b.notes);
});

done();
