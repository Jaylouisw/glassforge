'use strict';
// The generic class rows stopped at 16 PON ports. A plant is a tree with exactly one root (SPEC 1) and
// `network.validate` refuses a second OLT, so an estate that needs 17 to 32 splitter sites cannot be
// drawn as two sixteen-port chassis - it is refused, and no ladder, ratio or cost model can help it:
//
//   the plant needs 32 PON port(s) ... but gpon-c-plus-16 has 16
//
// Measured on this engine at 1:32, maxDropM 500, after the merge-down behind gh#486 replaced the
// k-means escalation: 390 houses on a 15 x 26 grid at 0.0015 deg steps find 18 splitter sites and are
// refused by gpon-c-plus-16 and xgs-pon-n2-16 (18 > 16); 280 houses on a 20 x 14 grid at 0.0018 steps
// find 20 and are refused by gpon-b-plus-16. The counts have moved with each clustering fix and will
// move again; what these rows are claimed to take is the 17-to-32-site band, and the test reads the
// count off the design (`row.sites` in ROWS) rather than pinning a different estate's history.
// XG-PON1 had the same ceiling: its N1 and N2 rows stopped at sixteen ports, so the same estate was
// refused by xg-pon-n1-16 and xg-pon-n2-16, and only class E1/E2 (33/35 dB) had the ports - 4 and 6 dB
// of ODN a 29/31 dB plan never buys. A 32-port chassis takes the ordinary few-hundred-house estate, not
// a licence for an unbounded one.
//
// `ports` is the CHASSIS's PON-port capacity - two 16-port line cards, because no PON line card carries
// thirty-two ports - which is how uf-olt (8) and uf-olt-4 (4) already read. That is the one claim in
// these rows a future editor could quietly turn into a fabrication, so it is asserted here, and the
// optics are asserted equal to the 16-port sibling field for field: a bigger chassis buys slots, never
// a decibel.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;

const ROWS = [
  { model: 'gpon-c-plus-32', sibling: 'gpon-c-plus-16', cols: 15, rows: 26, dLat: 0.0015, dLon: 0.0015, ont: 'gpon-ont-4ge', sites: 18 },
  { model: 'gpon-b-plus-32', sibling: 'gpon-b-plus-16', cols: 20, rows: 14, dLat: 0.0018, dLon: 0.0018, ont: 'gpon-ont-4ge', sites: 20 },
  { model: 'xgs-pon-n2-32', sibling: 'xgs-pon-n2-16', cols: 15, rows: 26, dLat: 0.0015, dLon: 0.0015, ont: 'xgs-pon-ont-1xge', sites: 18 },
  { model: 'xg-pon-n2-32', sibling: 'xg-pon-n2-16', cols: 15, rows: 26, dLat: 0.0015, dLon: 0.0015, ont: 'xg-pon-ont-1xge', sites: 18 },
  { model: 'xg-pon-n1-32', sibling: 'xg-pon-n1-16', cols: 15, rows: 26, dLat: 0.0015, dLon: 0.0015, ont: 'xg-pon-ont-1xge', sites: 18 }
];

/** A rectangular estate: cols x rows houses on a lat/lon grid, the shape that makes sites add up. */
function estate(row) {
  const points = [];
  for (let i = 0; i < row.rows; i++) {
    for (let j = 0; j < row.cols; j++) {
      points.push({ id: 'h' + (points.length + 1), lat: 51.5 + i * row.dLat, lon: -0.1 + j * row.dLon });
    }
  }
  return points;
}
const HEAD_END = { lat: 51.498, lon: -0.102 };

function build(row, olt) {
  return design.synthesise(estate(row), {
    technology: 'pon',
    headEnd: HEAD_END,
    pon: { ratios: [32], olt: olt, ont: row.ont, maxDropM: 500 }
  }, registry);
}

test('a 32-port row is its 16-port sibling plus slots, not plus decibels', function () {
  for (const row of ROWS) {
    const part = registry.get('olt', row.model);
    const sibling = registry.get('olt', row.sibling);
    assert.strictEqual(part.ports, 32, row.model + ' carries 32 ports');
    // 16 -> 32 is the only difference the class allows: a bigger chassis does not buy launch power,
    // receiver sensitivity or class budget, which are the recommendation's figures for the class.
    for (const field of ['pon', 'class', 'txPowerDbmMin', 'txPowerDbmMax', 'rxSensitivityDbm',
      'rxOverloadDbm', 'budgetDb', 'maxSplitRatio', 'sourceUrl']) {
      assert.deepStrictEqual(part[field], sibling[field], row.model + '.' + field + ' must equal ' + row.sibling);
    }
    const key = part.pon + '-' + part.class.toLowerCase();
    assert.strictEqual(part.budgetDb, engine.parts.CLASS_BUDGET_DB[key],
      row.model + ' prints the published budget for ' + key);
    assert.notStrictEqual(part.label, sibling.label, 'the label says which count it is');
    assert.ok(part.tags.indexOf('32-port') !== -1, row.model + ' is findable as a 32-port row: ' + part.tags);
  }
});

test('the port count is a chassis capacity and the note says so, because no 32-port card exists', function () {
  // The fabrication this row could become: a reader takes `ports: 32` for a PON line card. It is two
  // sixteen-port cards in one chassis, and the row has to say it in the one place a reader looks.
  for (const row of ROWS) {
    const notes = registry.get('olt', row.model).notes;
    assert.ok(/32 (?:XGS-)?PON ports in one chassis/.test(notes),
      row.model + ' says what 32 ports are: ' + notes.slice(0, 160));
    assert.ok(/not a 32-port card/i.test(notes), row.model + ' refuses the card reading');
    assert.ok(/[Rr]eplace/.test(notes), row.model + ' still tells the buyer to replace it with the purchased card');
  }
});

test('the estate the 16-port rows refuse is designed on the 32-port rows', function () {
  for (const row of ROWS) {
    const before = build(row, row.sibling);
    assert.strictEqual(before.candidates[0].metrics.splitters, row.sites,
      row.sibling + ' finds ' + row.sites + ' sites');
    assert.strictEqual(before.ok, false, row.sibling + ' cannot hold ' + row.sites + ' PON ports');
    const reason = before.candidates[0].reasons.join('; ');
    assert.ok(reason.indexOf('the plant needs ' + row.sites + ' PON port(s) - ' + row.sites + ' splitter sites, one fibre each - but ' + row.sibling + ' has 16: feed one site from another splitter, which spends one port for the pair, or name an OLT with at least ' + row.sites + ' ports') !== -1,
      'refused by name and by count: ' + reason);

    // Same estate, same ratio, same ONT: the only change is the root's port capacity.
    const after = build(row, row.model);
    assert.strictEqual(after.ok, true, row.model + ' designs the estate: ' + after.notes.join(' | '));
    assert.strictEqual(after.candidates[0].metrics.splitters, row.sites, 'the same ' + row.sites + ' sites');
    assert.strictEqual(after.best.metrics.splitters, row.sites, 'the winner is the same tree');
    assert.strictEqual(after.best.settings.ponPortsNeeded, row.sites, 'the port ledger reads ' + row.sites);
  }
});

done();
