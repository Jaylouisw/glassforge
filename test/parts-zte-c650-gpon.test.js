'use strict';
// Every ZTE root in the catalogue stopped at 32 GPON ports (zte-c320-gtgh-bplus-32 and
// zte-c320-gtgh-cplus-32, two GTGH cards in one 2U shelf), while Nokia carries a 256-port C+ shelf and
// Huawei a 112-port one. So a ZTE estate past 32 splitter sites had no ZTE root at all: eight C320s is
// not a plant, because one plant is a tree with exactly one OLT.
//
// The figures are the ZTE ZXA10 C600/C650/C620 products datasheet: 13 slots in total, 7 for universal
// line cards, 2 switch and control, 2 power, 1 clock; "GPON card: 16 ports per card"; access capacity
// "112 GPON, 10G PON, Any-PON or Combo PON ports". 7 x 16 = 112. The optics are the class, as on every
// C+ row: ITU-T G.984.2 Amendment 2 Appendix V Table V.1.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');

const registry = parts.createRegistry();
const budget = engine.budget;
const network = engine.network;

const MODEL = 'zte-c650-gfgh-cplus-112';
const C320 = 'zte-c320-gtgh-cplus-32';

test('13 slots, 7 of them line cards, 7 x 16 = 112 ports, and the class optics unchanged', function () {
  const row = registry.get('olt', MODEL);
  const generic = registry.get('olt', 'gpon-c-plus-32');
  const c320 = registry.get('olt', C320);
  assert.strictEqual(row.vendor, 'ZTE');
  assert.strictEqual(row.pon, 'gpon');
  assert.strictEqual(row.class, 'C+');
  // G.984.2 Amd 2, Appendix V Table V.1: launch +3..+7 dBm, receiver -32 dBm, overload -12 dBm, 32 dB.
  ['txPowerDbmMin', 'txPowerDbmMax', 'rxSensitivityDbm', 'rxOverloadDbm', 'budgetDb'].forEach(function (key) {
    assert.strictEqual(row[key], generic[key], key + ' is the class figure, not a vendor figure');
    assert.strictEqual(row[key], c320[key], key + ' is the C320 C+ figure: same class, same decibels');
  });
  assert.strictEqual(row.ports, 7 * 16, '7 universal line-card slots x the 16-port GPON card');
  assert.strictEqual(row.maxSplitRatio, 128, 'the card publishes 1:128');
  assert.strictEqual(row.ports * row.maxSplitRatio, 14336);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, 'the row validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'budgetDb is the published class figure, not a variant');
  assert.ok(/ZXA10 C650 products datasheet/.test(row.notes), 'the note names the document');
  assert.ok(/replace[\s\S]{0,200}?purchased/i.test(row.notes), 'and tells the buyer to replace it');
});

test('capacity reads 112 ports and 14336 ONTs, not the C320 shelf', function () {
  const cap = network.capacity({ nodes: [{ id: 'n1', type: 'olt', model: MODEL, name: 'OLT' }], spans: [] }, registry);
  assert.strictEqual(cap.ports, 112);
  assert.strictEqual(cap.maxSplitRatio, 128);
  assert.strictEqual(cap.theoreticalMaxOnts, 112 * 128, 'ports x maxSplitRatio');
  assert.deepStrictEqual(cap.problems, []);
});

// 200 properties in a line, ~44 m apart, head end at the start. At 1:2 that is 100 splitter sites -
// three times the C320 32 ports and inside this shelf 112.
function estate(n) {
  const points = [];
  for (let i = 0; i < n; i++) points.push({ name: 'H' + i, lat: 51.5 + i * 0.0004, lon: -0.1 });
  return points;
}
const HEAD_END = { lat: 51.499, lon: -0.1006, name: 'PoP' };

function design(olt) {
  return engine.design.synthesise(estate(200), {
    headEnd: HEAD_END, technology: 'pon', pon: { olt: olt, ratios: [2] }
  }, registry).candidates[0];
}

test('a 100-site estate is refused by the C320 by name, and not by this row', function () {
  const small = design(C320);
  assert.strictEqual(small.metrics.splitters, 100, 'the plant the refusal is measured on');
  const refusal = small.reasons.filter(function (r) { return /PON port\(s\)/.test(r); });
  assert.strictEqual(refusal.length, 1, 'one port refusal: ' + small.reasons.join(' / '));
  assert.strictEqual(refusal[0], 'the plant needs 100 PON port(s) - 100 splitter sites, one fibre each - but zte-c320-gtgh-cplus-32 has 32: feed one site from another splitter, which spends one port for the pair, or name an OLT with at least 100 ports');
  const row = design(MODEL);
  assert.strictEqual(row.metrics.splitters, 100, 'the same plant, on the new row');
  assert.deepStrictEqual(row.reasons.filter(function (r) { return /PON port\(s\)/.test(r); }), [],
    'no port refusal on 112 ports: ' + row.reasons.join(' / '));
  // Every remaining reason is the 1:2 splitter overload on a ~50 m drop, which both roots answer alike.
  assert.strictEqual(row.reasons.length, small.reasons.length - 1, 'ports were the only difference');
});

test('the shelf buys no decibel: the 20 km plant answers the C320 four numbers', function () {
  // g652d-loose-12 at 20 km: 20 x 0.22 = 4.40; plc-1x64-sca 18.06 + 2.44 = 20.50;
  // 4 splices x 0.10 = 0.40; 2 matings x 0.30 = 0.60  ->  ODN 25.90 dB at 1490 nm.
  function plant(olt) {
    return budget.opticalBudget({
      olt: { model: olt }, ont: { model: 'zte-f6201b' }, wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
      splitters: [{ model: 'plc-1x64-sca' }], splices: 4, connectors: 2
    }, registry);
  }
  const row = plant(MODEL);
  close(row.odnLossDb, 25.9, 0.001, 'ODN loss');
  close(row.rxPowerDbm, 3 - 25.9, 0.001, 'receive power at the C+ launch floor');
  close(row.headroomDb, -22.9 + 27, 0.001, 'headroom above the -27 dBm zte-f6201b receiver');
  close(row.classHeadroomDb, 32 - 25.9, 0.001, 'class headroom against the 32 dB budget');
  assert.strictEqual(row.verdict, 'marginal');
  const c320 = plant(C320);
  ['odnLossDb', 'rxPowerDbm', 'headroomDb', 'classHeadroomDb', 'verdict'].forEach(function (key) {
    assert.strictEqual(row[key], c320[key], key + ': 112 ports is capacity, not a decibel');
  });
});

done();
