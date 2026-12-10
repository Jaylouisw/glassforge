'use strict';
// The catalogue's only Fiberhome row was an ONT (fiberhome-an5506-04-fa), so an order had to be
// rooted on a Huawei, Nokia, ZTE or generic shelf, and the design's default PON root is
// gpon-c-plus-8 - eight ports - so the shape a village box has (sixteen ports, one outdoor cabinet)
// had no row to stand on. This suite holds parts/olt/fiberhome-an6001-gf16-cplus.json to the claims
// its notes make: the optics are class C+ and not a measured card, the split limit is the vendor's
// 2048 ONUs over 16 ports, and sixteen ports is what a twelve-site village needs and an estate does
// not fit. A future editor who moves a figure here should have to disagree with arithmetic.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const BOX = 'fiberhome-an6001-gf16-cplus';

// Everything about a C+ card except the vendor's own facts. A port-count variant that moved any of
// these would be a different class wearing a C+ name.
const CLASS_FIELDS = ['pon', 'class', 'txPowerDbmMin', 'txPowerDbmMax', 'rxSensitivityDbm',
  'rxOverloadDbm', 'budgetDb', 'maxSplitRatio'];

test('the row is class C+ field for field, sixteen ports', function () {
  const row = registry.get('olt', BOX);
  const eight = registry.get('olt', 'gpon-c-plus-8');
  for (const field of CLASS_FIELDS) {
    assert.deepStrictEqual(row[field], eight[field], field + ' must not drift from the 8-port C+ card');
  }
  assert.strictEqual(row.kind, 'olt');
  assert.strictEqual(row.model, BOX, 'model equals the filename');
  assert.strictEqual(row.ports, 16);
  assert.strictEqual(engine.parts.classBudgetDb('gpon', 'C+'), 32);
  assert.strictEqual(row.budgetDb, 32, 'the class verdict reads this one');
  assert.ok(/^https:\/\//.test(row.sourceUrl || ''), 'an OLT row that sets a class budget names its source');
  assert.ok(/G\.984\.2/.test(row.notes), 'notes name the recommendation the class figures come from');
  assert.ok(/Fiberhome/.test(row.notes), 'the notes name the sheet the port facts came from');
  assert.ok(/replace/i.test(row.notes),
    'the caveat that a class figure is not the bought card travels with the row');
});

test('the split limit is the vendor ceiling over the ports: 2048 ONUs, 16 x 128', function () {
  // The datasheet prints "Connection to 2048 ONUs" and 16 Agile-PON ports, and no ratio; the family's
  // GPON table prints 1:32/64/128. 2048 / 16 = 128 is the ratio the two vendor numbers agree on, and
  // network.capacity is what a plan is checked against, so it must answer the sheet's 2048 and not a
  // bigger number the box never published (16 x 256 would be 4096).
  const row = registry.get('olt', BOX);
  assert.strictEqual(row.maxSplitRatio, 128);
  assert.strictEqual(row.ports * row.maxSplitRatio, 2048);
  const cap = engine.network.capacity({
    nodes: [{ id: 'olt-1', type: 'olt', model: BOX }],
    spans: []
  }, registry);
  assert.deepStrictEqual(cap.problems, []);
  assert.strictEqual(cap.ports, 16);
  assert.strictEqual(cap.theoreticalMaxOnts, 2048, 'the vendor ONU ceiling, not ports x a deeper ratio');
});

test('the same plant reads the same decibels as the generic 16-port C+ row', function () {
  // The point of a vendor row is the shelf, not the optics: 20 km of g652d-loose-12 at 0.22 dB/km is
  // 4.40 dB, one 1:64 spliced PLC is 18.06 + 2.44 = 20.50, four fusion splices 0.40, two SC/APC
  // matings 0.60 -> ODN 25.90 dB. With zte-f6201b at the far end: -22.90 dBm against -27 dBm is
  // 4.10 dB of headroom, and 32 - 25.90 = 6.10 dB of class headroom: marginal at the 3 dB margin.
  const plant = function (olt) {
    return {
      olt: { model: olt },
      ont: { model: 'zte-f6201b' },
      wavelength: '1490',
      spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
      splitters: [{ model: 'plc-1x64-sca' }],
      splices: 4,
      connectors: { count: 2, model: 'sc-apc' }
    };
  };
  const box = budget.opticalBudget(plant(BOX), registry);
  close(box.odnLossDb, 25.9, 0.001, '4.40 + 20.50 + 0.40 + 0.60');
  close(box.rxPowerDbm, -22.9, 0.01, '3 dBm launch floor minus the ODN');
  close(box.headroomDb, 4.1, 0.001, 'against the ONT -27 dBm receiver');
  close(box.classHeadroomDb, 6.1, 0.001, 'against the C+ 32 dB budget');
  assert.strictEqual(box.verdict, 'marginal');

  // Identical to the generic row and to the Huawei chassis: only `ports` moved between the three.
  for (const other of ['gpon-c-plus-16', 'huawei-ma5800-x7-gphf-cplus']) {
    const row = budget.opticalBudget(plant(other), registry);
    assert.deepStrictEqual(
      [row.odnLossDb, row.headroomDb, row.classHeadroomDb, row.verdict],
      [box.odnLossDb, box.headroomDb, box.classHeadroomDb, box.verdict],
      other + ' must budget the same plant identically');
  }
});

/** A grid of houses, the shape the Huawei row's note measured. */
function grid(nLat, nLon) {
  const demand = [];
  for (let i = 0; i < nLat; i++) {
    for (let j = 0; j < nLon; j++) {
      demand.push({ id: 'h' + demand.length, lat: 51.5 + i * 0.0009, lon: -0.1 + j * 0.0013 });
    }
  }
  return demand;
}

function designOn(oltModel, demand) {
  return engine.design.synthesise(demand, {
    headEnd: { id: 'he', lat: 51.4985, lon: -0.1004 },
    technology: 'pon',
    pon: { ratios: [8], olt: oltModel, ont: 'gpon-ont-4ge', maxDropM: 400 }
  }, registry);
}

test('a twelve-site village is refused by name on the eight-port default and designed on this box', function () {
  // 96 houses on a 12 x 8 grid at 1:8 is between eight and sixteen splitter sites - the rung this row
  // fills. The site count moves with each clustering fix, so the test reads it off the design and
  // asserts the relation to the port counts, not a remembered number.
  const village = grid(12, 8);
  const box = designOn(BOX, village);
  assert.ok(box.best, 'the box must design a village of eight to sixteen sites: ' + (box.notes || []).join('; '));
  const sites = box.best.metrics.splitters;
  assert.ok(sites > 8 && sites <= 16, 'a site count between the two rows, got ' + sites);
  assert.strictEqual(box.best.metrics.onts, 96);

  const eight = designOn('gpon-c-plus-8', village);
  assert.strictEqual(eight.best, null, '8 ports cannot serve ' + sites + ' splitter sites');
  assert.ok((eight.notes || []).join(' ').indexOf('the plant needs ' + sites + ' PON port(s) - ' + sites + ' splitter sites, one fibre each - but gpon-c-plus-8 has 8: feed one site from another splitter, which spends one port for the pair, or name an OLT with at least ' + sites + ' ports') !== -1,
    'the refusal names the port shortage: ' + (eight.notes || []).join('; '));
});

test('an estate past sixteen sites is refused by name, not dropped onto the tree', function () {
  // 200 houses on a 20 x 10 grid is more splitter sites than the box has ports. A design that quietly
  // attached the surplus sites would bill a plant this shelf cannot light, so the candidate is
  // infeasible and the reason names the row and its port count.
  const estate = designOn(BOX, grid(20, 10));
  assert.strictEqual(estate.best, null, 'sixteen ports cannot root this estate');
  const candidate = estate.candidates[0];
  assert.strictEqual(candidate.feasible, false);
  const sites = candidate.metrics.splitters;
  assert.ok(sites > 16, 'the estate must need more sites than the box has ports, got ' + sites);
  assert.ok(candidate.reasons.indexOf('the plant needs ' + sites + ' PON port(s) - ' + sites + ' splitter sites, one fibre each - but ' + BOX + ' has 16: feed one site from another splitter, which spends one port for the pair, or name an OLT with at least ' + sites + ' ports') !== -1,
    JSON.stringify(candidate.reasons));
});

done();
