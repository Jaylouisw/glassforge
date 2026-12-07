'use strict';
// The generic class rows stopped at 16 PON ports. A plant is a tree with exactly one root (SPEC 1) and
// `network.validate` refuses a second OLT, so an estate that needs 17 to 32 splitter sites cannot be
// drawn as two sixteen-port chassis - it is refused, and no ladder, ratio or cost model can help it:
//
//   needs 32 PON port(s) but gpon-c-plus-16 has 16
//
// Measured on this engine with 240 houses on a 15 x 16 grid at 0.001 deg lat and lon steps, technology
// pon, 1:32, maxDropM 500: the clustering finds 32 splitter sites and every candidate is refused
// against gpon-c-plus-16 (32 > 16) and xgs-pon-n2-16; a 20 x 10 grid at 0.0012 deg steps - 200 houses,
// 27 sites - is refused by gpon-b-plus-16. The 16 x 16 grid these rows were measured on before
// clustered into 28 sites and now finds 34 - one more than the row holds - after the coordinate
// tie-break behind gh#479 moved the clustering, so the estate is one column narrower. XG-PON1 had the same ceiling: its N1
// and N2 rows stopped at sixteen ports, so the same 256-house estate was refused by xg-pon-n1-16 and
// xg-pon-n2-16, and only class E1/E2 (33/35 dB) had the ports - 4 and 6 dB of ODN a 29/31 dB plan never
// buys. A 300-home estate needs 37 sites and is still a second OLT site: 32 is the rung that takes the
// ordinary 200-260 house estate, not a licence for an unbounded chassis.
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
  { model: 'gpon-c-plus-32', sibling: 'gpon-c-plus-16', cols: 15, rows: 16, dLat: 0.0015, dLon: 0.0015, ont: 'gpon-ont-4ge', sites: 19 },
  { model: 'gpon-b-plus-32', sibling: 'gpon-b-plus-16', cols: 20, rows: 10, dLat: 0.0018, dLon: 0.0018, ont: 'gpon-ont-4ge', sites: 22 },
  { model: 'xgs-pon-n2-32', sibling: 'xgs-pon-n2-16', cols: 15, rows: 16, dLat: 0.0015, dLon: 0.0015, ont: 'xgs-pon-ont-1xge', sites: 19 },
  { model: 'xg-pon-n2-32', sibling: 'xg-pon-n2-16', cols: 15, rows: 16, dLat: 0.0015, dLon: 0.0015, ont: 'xg-pon-ont-1xge', sites: 19 },
  { model: 'xg-pon-n1-32', sibling: 'xg-pon-n1-16', cols: 15, rows: 16, dLat: 0.0015, dLon: 0.0015, ont: 'xg-pon-ont-1xge', sites: 19 }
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
    assert.ok(reason.indexOf('needs ' + row.sites + ' PON port(s) but ' + row.sibling + ' has 16') !== -1,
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
