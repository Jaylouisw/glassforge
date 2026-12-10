'use strict';
// The catalogue's GPON roots stopped at 64 ports on a Nokia shelf (nokia-fx4-fglt-bplus/-cplus), and
// class B+ stopped at 64 anywhere in the catalogue, while C+ reached 112 on a Huawei shelf. A B+ estate
// of 65 to 128 splitter sites therefore had no root of its own class: it had to buy a C+ optic for a
// port count - 4 dB of ODN the purchased B+ pluggable does not have - or split the plant in two.
//
// The FX-8 rows are the same shelf as nokia-fx8-fwlt-c-xgs-n2 and the same card as the FX-4 GPON rows:
// Lightspan Access Node FX data sheet (CID 206446) gives FX-8 as "8 slots for line termination cards"
// and "8x16 = 128 PON ports"; Nokia ISAM FGLT-D (CID 210119) is the 16-port GPON card, available in
// FX-16/FX-8/FX-4, with pluggable B+/C+/C++ optics at 28/32/34 dB. So this suite holds two things the
// rows can get wrong: claiming a decibel the class does not publish, and claiming a port rung that is
// not the arithmetic (8 x 16).
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const budget = engine.budget;

const BPLUS = 'nokia-fx8-fglt-bplus';
const CPLUS = 'nokia-fx8-fglt-cplus';

test('the B+ row carries the class field for field, and buys no decibel of its own', function () {
  const row = registry.get('olt', BPLUS);
  const generic = registry.get('olt', 'gpon-b-plus-32');
  const fx4 = registry.get('olt', 'nokia-fx4-fglt-bplus');
  assert.strictEqual(row.vendor, 'Nokia');
  assert.strictEqual(row.pon, 'gpon');
  assert.strictEqual(row.class, 'B+');
  // ITU-T G.984.2 Table III.1 / Table A.1: launch +1.5..+5 dBm, receiver -28 dBm, overload -8 dBm, 28 dB.
  ['txPowerDbmMin', 'txPowerDbmMax', 'rxSensitivityDbm', 'rxOverloadDbm', 'budgetDb'].forEach(function (key) {
    assert.strictEqual(row[key], generic[key], key + ' is the class figure, not a vendor figure');
    assert.strictEqual(row[key], fx4[key], key + ' is the FX-4 B+ figure: same pluggable, same class');
  });
  // maxSplitRatio 64 is the class B+ limit the FX-4 row publishes, not the card's 1:128.
  assert.strictEqual(row.maxSplitRatio, fx4.maxSplitRatio);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a variant');
  assert.ok(/replace[\s\S]{0,200}?purchased/i.test(row.notes), 'the note tells the buyer to replace it');
});

test('the C+ row is the same card and shelf, and only the class and the split limit move', function () {
  const row = registry.get('olt', CPLUS);
  const b = registry.get('olt', BPLUS);
  const fx4 = registry.get('olt', 'nokia-fx4-fglt-cplus');
  assert.strictEqual(row.class, 'C+');
  // G.984.2 Amendment 2, Appendix V Table V.1: launch +3..+7 dBm, receiver -32 dBm, overload -12 dBm.
  ['txPowerDbmMin', 'txPowerDbmMax', 'rxSensitivityDbm', 'rxOverloadDbm', 'budgetDb'].forEach(function (key) {
    assert.strictEqual(row[key], fx4[key], key + ' is the FX-4 C+ figure, not a vendor figure');
  });
  assert.strictEqual(row.maxSplitRatio, 128, 'class C+ carries 1:128, as the FX-4 C+ row does');
  assert.strictEqual(row.ports, b.ports, 'same shelf, same 8 x 16 = 128 ports');
  // A C+ shelf with a 1:128 cascade is 16384 ONTs; the capacity check reads ports x maxSplitRatio.
  assert.strictEqual(row.ports * row.maxSplitRatio, 16384);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a variant');
});

test('128 ports is 8 slots x 16 card ports, and no B+ rung repeats another capacity', function () {
  const rows = registry.all('olt');
  assert.strictEqual(registry.get('olt', BPLUS).ports, 8 * 16, 'the arithmetic the shelf sheet prints');
  // This assertion used to read 'one B+ root above 64 ports, not a duplicate rung' - 128 was the only
  // one when it was written. nokia-fx16-fglt-bplus added a second rung on purpose (16 slots x 16 = 256,
  // test/parts-nokia-fx16-gpon.test.js), so the claim that still has teeth is the one below it: every
  // B+ rung above 64 sells a different capacity, and the list is exact so a third rung cannot slip in
  // without this assertion being edited on purpose.
  const bplusBig = rows.filter(function (r) { return r.pon === 'gpon' && r.class === 'B+' && r.ports > 64; });
  assert.deepStrictEqual(bplusBig.map(function (r) { return r.ports; }).sort(function (a, b) { return a - b; }),
    [128, 256], 'the B+ rungs above 64 ports: one per capacity, nothing duplicated');
  bplusBig.forEach(function (r) {
    assert.strictEqual(r.ports % 16, 0, r.model + ' is a whole number of 16-port cards');
  });
  // The C+ ladder this row joins: the FX-4 at 64 and the Huawei X7 at 112 were its neighbours.
  assert.ok(registry.get('olt', 'nokia-fx4-fglt-bplus').ports === 64);
  assert.ok(rows.some(function (r) { return r.model === 'huawei-ma5800-x7-gphf-cplus' && r.ports === 112; }));
});

// 200 properties on a 20 x 10 grid, ~85 m pitch, head-end at the first corner. At 1:2 the design
// clusters them into 100 splitter sites, which is the plant this row exists for.
function estate() {
  const points = [];
  for (let i = 0; i < 200; i++) {
    points.push({ name: 'H' + i, lat: 51.5 + Math.floor(i / 10) * 0.0012, lon: -0.1 + (i % 10) * 0.0012 });
  }
  return points;
}
const HEAD_END = { lat: 51.4990, lon: -0.1010, name: 'PoP' };

function design(olt) {
  return engine.design.synthesise(estate(), {
    headEnd: HEAD_END, technology: 'pon', pon: { olt: olt, ratios: [2] }
  }, registry);
}

test('a 100-site plant is refused by the 64-port root by name, and not by this one', function () {
  const fx4 = design('nokia-fx4-fglt-bplus').candidates[0];
  assert.strictEqual(fx4.metrics.splitters, 100, 'the plant the refusal is measured on');
  const refusal = fx4.reasons.filter(function (r) { return /PON port\(s\)/.test(r); });
  assert.strictEqual(refusal.length, 1, 'one port refusal: ' + fx4.reasons.join(' / '));
  // engine/network.js `capacity` answers a port shortfall by naming the row and its ports, and
  // engine/design.js copies that sentence into the candidate instead of writing a second one.
  assert.strictEqual(refusal[0], 'the plant needs 100 PON port(s) - 100 splitter sites, one fibre each - but nokia-fx4-fglt-bplus has 64: feed one site from another splitter, which spends one port for the pair, or name an OLT with at least 100 ports');
  const row = design(BPLUS).candidates[0];
  assert.strictEqual(row.metrics.splitters, 100, 'the same plant, on the new row');
  assert.deepStrictEqual(row.reasons.filter(function (r) { return /PON port\(s\)/.test(r); }), [],
    'no port refusal on 128 ports: ' + row.reasons.join(' / '));
  // Every other reason is the 1:2 splitter's overload at ~1 km, which both roots answer identically.
  assert.strictEqual(row.reasons.length, fx4.reasons.length - 1, 'ports were the only difference');
});

test('the shelf buys no decibel: the 20 km plant budgets the FX-4 row\'s four numbers', function () {
  // g652d-loose-12 at 20 km: fibre 20 x 0.22 = 4.40; plc-1x64-sca 18.06 + 2.44 = 20.50;
  // 4 splices x 0.10 = 0.40; 2 matings x 0.30 = 0.60  ->  ODN 25.90 dB at 1490 nm.
  function plant(olt) {
    return budget.opticalBudget({
      olt: { model: olt }, ont: { model: 'gpon-ont-4ge' }, wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
      splitters: [{ model: 'plc-1x64-sca' }], splices: 4, connectors: 2
    }, registry);
  }
  const b = plant(BPLUS);
  close(b.odnLossDb, 25.9, 0.001, 'ODN loss');
  close(b.rxPowerDbm, 1.5 - 25.9, 0.001, 'receive power at the 1.5 dBm B+ launch floor');
  close(b.headroomDb, -24.4 + 30, 0.001, 'headroom above the -30 dBm ONT receiver');
  close(b.classHeadroomDb, 28 - 25.9, 0.001, 'class headroom against the 28 dB B+ budget');
  assert.strictEqual(b.verdict, 'ok');
  const fx4 = plant('nokia-fx4-fglt-bplus');
  ['odnLossDb', 'rxPowerDbm', 'headroomDb', 'classHeadroomDb', 'verdict'].forEach(function (key) {
    assert.strictEqual(b[key], fx4[key], key + ': 128 ports is capacity, not a decibel');
  });
  const c = plant(CPLUS);
  close(c.rxPowerDbm, 3 - 25.9, 0.001, 'the C+ row launches at 3 dBm');
  close(c.classHeadroomDb, 32 - 25.9, 0.001, 'class headroom against the 32 dB C+ budget');
  // The 4 dB between the twins is the pluggable, not the shelf.
  close(c.classHeadroomDb - b.classHeadroomDb, 4, 0.001);
});
