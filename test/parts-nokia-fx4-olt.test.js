'use strict';
// The catalogue carried five Nokia customer ends (nokia-g-010g-q, g-440g-a, xs-010s-q, xs-010x-q,
// xs-2426g-b) and no Nokia root at all, so a Nokia ONT could only be planned under another vendor's
// OLT - the mirror of the uf-olt row, which was added because the UFiber ONUs had no chassis to plug
// into. The second gap is the port rung: a plant is a tree with exactly one root, so an estate needing
// more splitter sites than the largest row of its class has ports is refused by name. The B+ ladder
// stopped at 32 ports (gpon-b-plus-32) and so did C+ (gpon-c-plus-32), so a 33-to-64-site estate could
// only be drawn by buying a class it does not need - C+ (4 dB more than B+) or C++ (7 dB more).
//
// Measured on this engine with 360 houses on a 20 x 18 grid at 0.0012 deg lat and lon steps (about
// 200 m x 125 m), technology pon, 1:32, maxDropM 500, straight-line x1.2: the clustering finds 40
// splitter sites, gpon-b-plus-32 answers "the plant needs 40 PON port(s) ... gpon-b-plus-32 has 32" and
// gpon-c-plus-32 the same, and both Nokia rows design it at 40 sites with 360 ONTs. The estate was
// 300 houses on 15 rows (41 sites) before the coordinate tie-break behind gh#479 moved the clustering;
// the claim - a 33-to-64-site estate is the rung these rows exist for - is the site count, not the
// house count.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

const BPLUS = 'nokia-fx4-fglt-bplus';
const CPLUS = 'nokia-fx4-fglt-cplus';

// Everything about a class that a port rung must not move. maxSplitRatio is not here: B+ carries 1:64
// and C+ 1:128, and that difference is the class, not the shelf.
const CLASS_FIELDS = ['pon', 'class', 'txPowerDbmMin', 'txPowerDbmMax', 'rxSensitivityDbm',
  'rxOverloadDbm', 'budgetDb'];

test('the two Nokia rows are one shelf and one card, and only the optics differ', function () {
  const b = registry.get('olt', BPLUS);
  const c = registry.get('olt', CPLUS);
  for (const row of [b, c]) {
    assert.strictEqual(row.kind, 'olt');
    assert.strictEqual(row.vendor, 'Nokia');
    assert.strictEqual(row.ports, 64, row.model + ' is 4 card slots x 16 ports');
    assert.ok(/^https:\/\//.test(row.sourceUrl || ''), row.model + ' names the sheet its figures came from');
    assert.ok(row.tags.indexOf('64-port') !== -1, row.model + ' is findable as a 64-port row: ' + row.tags);
  }
  assert.strictEqual(b.ports, c.ports, 'same chassis, same port count');
  assert.strictEqual(b.sourceUrl, c.sourceUrl, 'same line card sheet');
  assert.strictEqual(b.maxSplitRatio, 64, 'B+ is the 1:64 class');
  assert.strictEqual(c.maxSplitRatio, 128, 'C+ is the 1:128 class');
  assert.notStrictEqual(b.label, c.label, 'the label says which optics are fitted');
});

test('the optics are the published class, field for field with the generic 32-port sibling', function () {
  // 1.5 - (-27) = 28.5 dB downstream and 0.5 - (-28) = 28.5 dB upstream against a 28 dB class, so the
  // class verdict is the tighter one and a rung that bought decibels would show here first.
  for (const pair of [{ model: BPLUS, sibling: 'gpon-b-plus-32', key: 'gpon-b+' },
    { model: CPLUS, sibling: 'gpon-c-plus-32', key: 'gpon-c+' }]) {
    const row = registry.get('olt', pair.model);
    const sibling = registry.get('olt', pair.sibling);
    for (const field of CLASS_FIELDS) {
      assert.deepStrictEqual(row[field], sibling[field], pair.model + '.' + field + ' must equal ' + pair.sibling);
    }
    assert.strictEqual(row.budgetDb, engine.parts.CLASS_BUDGET_DB[pair.key],
      pair.model + ' prints the published budget for ' + pair.key);
    assert.ok(/G\.984\.2/.test(row.notes), pair.model + ' names the recommendation its class figures come from');
    assert.ok(/[Rr]eplace/.test(row.notes), pair.model + ' still tells the buyer to replace it with the purchased card');
  }
});

test('64 is four 16-port FGLT-D cards in an FX-4, not a 64-port card, and the note says so', function () {
  // The fabrication this row could become: a reader takes `ports: 64` for one line card. No PON card
  // has sixty-four ports; the FX-4 has four slots and FGLT-D is sixteen ports each.
  for (const model of [BPLUS, CPLUS]) {
    const notes = registry.get('olt', model).notes;
    assert.ok(/4 x 16 = 64/.test(notes), model + ' shows the arithmetic: ' + notes.slice(0, 200));
    assert.ok(/not a 64-port card/i.test(notes), model + ' refuses the card reading');
    assert.ok(/FX-4/.test(notes) && /FGLT-D/.test(notes), model + ' names the shelf and the card');
  }
});

test('there is no Nokia C++ row, and the C+ note says why: 34 dB printed against the standard 35', function () {
  // Nokia's FGLT-D sheet prints its C++ optic at a 34 dB link loss budget; G.984.2 Amendment 2 Table
  // V.2 publishes 35 dB for class C++. A row called C++ that carries 34 dB is the trap gh#230 records
  // for a C+ SFP sold 2 dB short of the class, so this vendor contributes no C++ rung and says so.
  const cpp = registry.all('olt').filter(function (o) {
    return o.vendor === 'Nokia' && o.class === 'C++';
  });
  assert.strictEqual(cpp.length, 0, 'no Nokia C++ row: ' + cpp.map(function (o) { return o.model; }).join(', '));
  const notes = registry.get('olt', CPLUS).notes;
  assert.ok(/34 dB/.test(notes) && /35 dB/.test(notes), 'the C+ note carries both figures');
  assert.ok(/gh#230/.test(notes), 'and points at the open question it shares');
});

/** 520 addresses on a 20 x 26 grid at 0.0018 deg steps - 36 splitter sites at 1:32. */
function estate() {
  const demand = [];
  for (let i = 0; i < 26; i++) {
    for (let j = 0; j < 20; j++) {
      demand.push({ id: 'h' + demand.length, lat: 51.5 + i * 0.0018, lon: -0.1 + j * 0.0018 });
    }
  }
  return demand;
}
const HEAD_END = { lat: 51.498, lon: -0.102 };

function designOn(olt) {
  return engine.design.synthesise(estate(), {
    technology: 'pon',
    headEnd: HEAD_END,
    pon: { ratios: [32], olt: olt, ont: 'nokia-g-010g-q', maxDropM: 500 }
  }, registry);
}

test('the 520-house estate the 32-port rows refuse is designed on both Nokia rows', function () {
  for (const row of [{ model: BPLUS, sibling: 'gpon-b-plus-32' },
    { model: CPLUS, sibling: 'gpon-c-plus-32' }]) {
    const before = designOn(row.sibling);
    assert.strictEqual(before.candidates[0].metrics.splitters, 36, row.sibling + ' finds 40 sites');
    assert.strictEqual(before.ok, false, row.sibling + ' cannot hold 40 PON ports');
    assert.ok(before.candidates[0].reasons.join('; ').indexOf(
      'the plant needs 36 PON port(s) - 36 splitter sites, one fibre each - but ' + row.sibling + ' has 32: feed one site from another splitter, which spends one port for the pair, or name an OLT with at least 36 ports') !== -1,
    'refused by name and by count: ' + before.candidates[0].reasons.join('; '));

    const after = designOn(row.model);
    assert.strictEqual(after.ok, true, row.model + ' designs the estate: ' + after.notes.join(' | '));
    assert.strictEqual(after.best.metrics.splitters, 36, 'the same 36 sites');
    assert.strictEqual(after.best.metrics.onts, 520, '360 ONTs served');
    assert.strictEqual(after.best.settings.ponPortsNeeded, 36, 'the port ledger reads 36 of 64');
    assert.strictEqual(after.candidates[0].reasons.length, 0, 'no reason left to refuse it');
  }
});

test('C+ buys 4 dB of class but only 1.5 dB of headroom on this tree', function () {
  // Worst downstream ONT is the same address on both rows: 23.83 dB is the worst ODN loss this
  // estate's own splitter sites give it, so B+ reads 1.5 - 23.83 = -22.33 dBm against -28 dBm
  // sensitivity, 5.67 dB of headroom, and C+ reads 3 - 23.83 = -20.83 dBm against the same receiver,
  // 7.17 dB. The 1.5 dB is the launch floor moving (3 - 1.5), not the class's 4 dB: a C+ card on a
  // short B+ tree buys ports and a pad window, not reach.
  const b = designOn(BPLUS).best.metrics;
  const c = designOn(CPLUS).best.metrics;
  close(b.worstHeadroomDb, 5.67, 0.01, 'B+ worst headroom');
  close(c.worstHeadroomDb, 7.17, 0.01, 'C+ worst headroom');
  close(c.worstHeadroomDb - b.worstHeadroomDb, 1.5, 0.01, 'the launch floor, not the class');
  assert.ok(engine.parts.CLASS_BUDGET_DB['gpon-c+'] - engine.parts.CLASS_BUDGET_DB['gpon-b+'] === 4,
    'the class gap the headroom does not get');
  close(b.designM, c.designM, 0.001, 'same tree, same design length: the optics do not change the route');
  assert.strictEqual(b.drums, c.drums, 'same cable to buy');
});

done();
