'use strict';
// The demand rows that were dropped are named in the report, not only in the envelope.
//
// `design.synthesise` builds its plan from the rows `demand.prepare` could place and returns the
// rest in `demand.rejected`. The Auto tab prints `result.notes` beside the winner and never reads
// `rejected`, so a pasted list of six addresses with two blank coordinate cells designed four
// houses and read complete: measured on this engine, `demand.points` 4, `best.metrics.onts` 4,
// `designM` 295.5, and `notes` held only the routing and ladder lines. A two-house-short plan with
// nothing on screen accounting for the two rows the planner pasted is the third way a house goes
// missing - and the only one where the report read complete, because an address off the street
// network refuses the candidate by name (`design-unresolved-name.test.js`) and a folded duplicate
// is named in `droppedDuplicates`. The design itself does not change here: this is a report.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

const HEADER = 'label,address,lat,lon';
const HEAD_END = { lat: 0, lon: 0.001 };

function design(csv) {
  return engine.design.synthesise(csv, {
    headEnd: HEAD_END,
    technology: 'pon',
    pon: { ratios: [8] }
  }, registry);
}

/** The one note about unplaceable rows, or undefined when there is none. */
function rowNote(result) {
  return result.notes.filter(function (note) {
    return note.indexOf('of the demand list could not be placed') !== -1;
  })[0];
}

test('a row whose coordinate is blank is named in the notes, and the plan says what it is priced on', function () {
  const result = design([
    HEADER,
    'Casa 1,1 High St,0.0002,0.0020',
    'Casa 2,2 High St,,',
    'Casa 3,3 High St,0.0004,0.0022',
    'Casa 4,4 High St,0.0006,0.0024',
    'Casa 5,5 High St,,',
    'Casa 6,6 High St,0.0008,0.0026'
  ].join('\n'));
  // The envelope already carried these two rows; the design is still four houses and still `ok`.
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.demand.points, 4);
  assert.strictEqual(result.demand.rejected.length, 2);
  assert.strictEqual(result.best.metrics.onts, 4);
  const note = rowNote(result);
  assert.ok(note, 'a note naming the rows that were not placed: ' + JSON.stringify(result.notes));
  // The row's own text, not only its number: a count is not a name, and the mode is the CSV's.
  assert.ok(note.indexOf('2 row(s)') === 0, note);
  assert.ok(note.indexOf('row 3 ("Casa 2,2 High St,,")') !== -1, note);
  assert.ok(note.indexOf('row 6 ("Casa 5,5 High St,,")') !== -1, note);
  // And what the plan *is* priced on, so the two figures are read together.
  assert.ok(note.indexOf('priced on the 4 row(s) that carry a coordinate') !== -1, note);
  // No geocoder: the remedy is a coordinate in the list, not a second call.
  assert.ok(note.indexOf('does not geocode') !== -1, note);
});

test('the reason each row was refused is quoted, because they are not all the same', function () {
  const result = design([
    HEADER,
    'Casa 1,1 High St,0.0002,0.0020',
    'Casa 2,2 High St,abc,0.0022',
    'Casa 3,3 High St,91,0.0024'
  ].join('\n'));
  const note = rowNote(result);
  assert.ok(note, JSON.stringify(result.notes));
  assert.ok(note.indexOf('row 3 ("Casa 2,2 High St,abc,0.0022") - latitude/longitude are not numbers') !== -1, note);
  assert.ok(note.indexOf('row 4 ("Casa 3,3 High St,91,0.0024") - latitude/longitude out of range') !== -1, note);
});

test('an array row is named by its label, the text the importer kept for it', function () {
  const result = engine.design.synthesise([
    { label: 'Casa 1', lat: 0.0002, lon: 0.002 },
    { label: 'Casa 2' }
  ], { headEnd: HEAD_END, technology: 'pon', pon: { ratios: [8] } }, registry);
  const note = rowNote(result);
  assert.ok(note, JSON.stringify(result.notes));
  assert.ok(note.indexOf('row 2 ("Casa 2")') !== -1, note);
  assert.ok(note.indexOf('priced on the 1 row(s)') !== -1, note);
});

test('a list whose every row is placed carries no such note', function () {
  const result = design([
    HEADER,
    'Casa 1,1 High St,0.0002,0.0020',
    'Casa 2,2 High St,0.0004,0.0022'
  ].join('\n'));
  assert.strictEqual(result.ok, true);
  assert.strictEqual(rowNote(result), undefined, 'a complete list is not warned about: ' + JSON.stringify(result.notes));
});

test('more than five dropped rows are counted, the way the unreachable-address sentence elides', function () {
  const rows = [HEADER, 'Casa 1,1 High St,0.0002,0.0020'];
  for (let i = 2; i <= 9; i++) rows.push('Casa ' + i + ',' + i + ' High St,,');
  const result = design(rows.join('\n'));
  const note = rowNote(result);
  assert.ok(note, JSON.stringify(result.notes));
  assert.ok(note.indexOf('8 row(s)') === 0, note);
  assert.ok(note.indexOf('row 7 ("Casa 6,6 High St,,")') !== -1, 'the fifth named row is row 7: ' + note);
  assert.ok(note.indexOf('row 8 ') === -1, 'a sixth row may not be named once five are quoted: ' + note);
  assert.ok(note.indexOf('; and 3 more') !== -1, note);
  assert.ok(note.indexOf('priced on the 1 row(s)') !== -1, note);
});

done();
