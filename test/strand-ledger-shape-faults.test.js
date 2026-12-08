'use strict';
// The strand ledger is the Strands tab's data, and the gate is `network.validate`. They must name a
// span's shape faults in the same words.
//
// The ledger read `spans[].strands` and `spans[].bundles` through their number paths only:
//
//   strands: "1,2"   `Array.isArray` was false, so the row read 0 of 12 used, 12 spare, no `error`,
//                    while `validate` refused the same plant. A planner reading the tab saw an idle
//                    cable for a span that will not save.
//   bundles: 2.5     `spanFibreCapacity` read it as one cable, so the row printed `bundles: 1` -
//                    a cable count the span does not say - again with no fault on the row.
//
// Both sentences are now written once (`strandsListProblem`, `bundlesCountProblem`) and `validate`
// and the ledger both print them, the rule `reserveProblem` already keeps for `dropReserveM` and
// `closureSpliceOverload` keeps for a box's capacity. Neither number moves: the row still counts
// the strands it can read, because a read surface must not invent the capacity the file does not
// state - it names the field that has to be fixed.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** One OLT -> ONT span of 12-fibre loose tube, with the fields under test laid over it. */
function plant(spanFields) {
  return {
    name: 'ledger',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge' }
    ],
    spans: [Object.assign({ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100 }, spanFields || {})]
  };
}

function ledgerRow(spanFields) {
  return engine.network.strandLedger(plant(spanFields), registry).rows[0];
}

function gateErrors(spanFields) {
  return engine.network.validate(plant(spanFields), registry).errors;
}

test('a strand list that arrived as text is named on the row, in the gate\'s own words', function () {
  const row = ledgerRow({ strands: '1,2' });
  const errors = gateErrors({ strands: '1,2' });
  assert.strictEqual(errors.length, 1, 'the gate refuses the list: ' + JSON.stringify(errors));
  assert.strictEqual(row.error, errors[0],
    'the tab prints the sentence the gate refuses with, not a second reading of the same field');
  // The numbers stay the ones the row has always read - nothing is counted from a value that is not
  // a list, and nothing is invented in its place.
  assert.strictEqual(row.used, 0, 'a list the row cannot read counts no strands');
  assert.strictEqual(row.spare, 12, '12-fibre cable, nothing counted');
});

test('a bundle count that is not a cable count is named on the row', function () {
  [0, 2.5, '2'].forEach(function (value) {
    const row = ledgerRow({ bundles: value });
    const errors = gateErrors({ bundles: value });
    assert.strictEqual(errors.length, 1, 'the gate refuses ' + JSON.stringify(value) + ': ' + JSON.stringify(errors));
    assert.strictEqual(row.error, errors[0],
      'bundles ' + JSON.stringify(value) + ' is named on the row the way the gate names it');
    assert.ok(row.error.indexOf('bundles') !== -1, 'the field is named: ' + row.error);
    // A capacity read from a count the span does not state is a figure nobody can act on: the row
    // reports the count as `null` and leaves spare/utilisation null, the reading a missing cable
    // figure already gets, instead of quoting the 12 spare one cable would hold.
    assert.strictEqual(row.bundles, null, 'the count is not answered as one cable');
    assert.strictEqual(row.spare, null, 'no capacity is quoted from an unreadable count');
    assert.strictEqual(row.utilisation, null);
    assert.strictEqual(row.overbooked, false, 'a span with unknown capacity is not called overbooked');
  });
});

test('both shape faults on one span are joined, bundles first', function () {
  const row = ledgerRow({ bundles: 0, strands: 'x' });
  const errors = gateErrors({ bundles: 0, strands: 'x' });
  assert.strictEqual(errors.length, 2, JSON.stringify(errors));
  // Capacity decides what a strand list means, so the cause comes first: a reader fixes the cable
  // count and then reads the list against it.
  assert.strictEqual(row.error, errors[0] + '; ' + errors[1]);
});

test('a readable span carries no error, and an overbooked one still does', function () {
  const quiet = ledgerRow({ strands: [1, 2] });
  assert.strictEqual(quiet.error, undefined, 'a readable span is not flagged');
  assert.strictEqual(quiet.used, 2);
  assert.strictEqual(quiet.spare, 10);
  // 3.0 strands over a 12-fibre cable: 14 listed entries, 12 fibres.
  const over = ledgerRow({ strands: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] });
  assert.strictEqual(over.overbooked, true, 'more entries than fibres is still overbooked');
  assert.ok(over.error.indexOf('uses 14 strands of a 12-fibre cable') !== -1, over.error);
});

test('the shape faults do not move the plant totals', function () {
  const bad = engine.network.strandLedger(plant({ strands: '1,2', bundles: 2 }), registry);
  assert.strictEqual(bad.totalUsed, 0, 'nothing readable was counted');
  // bundles 2 is a readable count, so the 24-fibre capacity is counted even though the list is not:
  // the fault is the list, and the cable is still a 2 x 12.
  assert.strictEqual(bad.totalStrands, 24, '2 x 12-fibre cable reads 24 strands of capacity');
  // An unreadable bundle count has no capacity to add: 0 strands of denominator, and no ratio -
  // a percentage over a plant whose capacity is partly unknown is a figure the plant cannot support
  // (the same `null` an unknown cable model already produces).
  const unknown = engine.network.strandLedger(plant({ bundles: 2.5, strands: [1, 2] }), registry);
  assert.strictEqual(unknown.totalStrands, 0, 'no capacity is counted from an unreadable count');
  assert.strictEqual(unknown.totalUsed, 2, 'the strands it can read are still counted');
  assert.strictEqual(unknown.utilisation, null, 'no percentage without a denominator');
});

done();
