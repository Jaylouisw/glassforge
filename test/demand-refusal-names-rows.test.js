'use strict';
// A demand list whose every row was refused answered "2 row(s) rejected (latitude or longitude is
// empty)" - a count and the first row's reason, with every refused row unfindable. gh#1117. The
// partial case has named its rows since `rejectedRowsNote` ("row 2 - latitude or longitude is
// empty"), and `droppedDuplicates` names each folded point, because a count is not a name; this is
// the one surface that still answered one, on the sentence `POST /api/design/synthesise` returns as
// its 400. The documented head of the sentence (`no usable demand points: N row(s) rejected (reason)`)
// is unchanged - the rows are appended - so docs/API.md still quotes it verbatim.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');
const registry = engine.createRegistry();
const demand = engine.demand;

const HEAD_END = { lat: 51.499, lon: -0.1006 };

test('an all-rejected CSV list names each refused row, not only the first reason', function () {
  // Rows 2 and 3 of the file (line 1 is the header) are short of a coordinate: 51.5 N with no
  // longitude, and neither axis at all.
  const err = throws(function () {
    demand.prepare('label,lat,lon\nH1,51.5,\nH2,,\n');
  }, 'no usable demand points', 'an all-rejected list refuses');
  assert.ok(err.message.indexOf('2 row(s) rejected (latitude or longitude is empty)') !== -1,
    'the documented head of the sentence is unchanged: ' + err.message);
  assert.ok(err.message.indexOf('row 2 ("H1,51.5,")') !== -1,
    'the first refused row is named by line and by the text sent: ' + err.message);
  assert.ok(err.message.indexOf('row 3 ("H2,,")') !== -1,
    'so is the second: ' + err.message);
});

test('a row refused for a reason other than the first carries its own reason', function () {
  // Row 1 has one axis; row 2 sends `lat: "x"`, which is the numeric refusal. The parentheses quote
  // the first row's reason, so the second row must state its own - otherwise "latitude or longitude
  // is empty" would be read as this row's cause too, and it is not.
  const err = throws(function () {
    demand.prepare([
      { label: 'A', lat: 51.5 },
      { label: 'B', lat: 'x', lon: -0.1 }
    ]);
  }, 'no usable demand points', 'two causes, one sentence');
  assert.ok(err.message.indexOf('row 1 (') !== -1, 'the axis row is named: ' + err.message);
  assert.ok(/row 2 \("[^"]*"\) - latitude\/longitude are not numbers/.test(err.message),
    'the non-numeric row is named with its own reason: ' + err.message);
});

test('a row placed with the `name` spelling is quoted by that name', function () {
  // `name` is a label spelling (`parseArray` reads `label ?? name`, and demand-row-near-miss pins
  // that it reads). A refused row carrying only `name` used to answer `text: ""`, so the sentence
  // that names its rows could name this one only as "row 1" - the row unfindable on the very path
  // this change is about.
  const parsed = demand.parseArray([{ name: 'Casa 1', lat: 51.5 }]);
  assert.strictEqual(parsed.rejected.length, 1);
  assert.strictEqual(parsed.rejected[0].text, 'Casa 1', JSON.stringify(parsed.rejected[0]));
});

test('the named rows are capped, and the rest stay counted', function () {
  // Six rows, all short of a longitude. Three names is the cap here (`rejectedRowsNote` names five);
  // the remaining three are a count, so a 500-row file cannot print 500 lines into a 400 body.
  const csv = 'label,lat,lon\n' + [1, 2, 3, 4, 5, 6].map(function (n) {
    return 'H' + n + ',51.5,';
  }).join('\n') + '\n';
  const err = throws(function () { demand.prepare(csv); }, 'no usable demand points');
  assert.ok(err.message.indexOf('6 row(s) rejected') !== -1, 'the count is the whole list: ' + err.message);
  assert.ok(err.message.indexOf('row 2 (') !== -1 && err.message.indexOf('row 4 (') !== -1,
    'the first three rows are named: ' + err.message);
  assert.strictEqual(err.message.indexOf('row 5 ('), -1, 'the fourth is a count: ' + err.message);
  assert.ok(err.message.indexOf('and 3 more') !== -1, 'the tail is counted: ' + err.message);
});

test('a long row is quoted short, so the 400 stays a sentence', function () {
  // The text a caller sent can be a whole spreadsheet line; naming the row must not paste it in.
  const longValue = 'A'.repeat(300);
  const err = throws(function () {
    demand.prepare([{ lable: longValue, lat: 51.5, lon: -0.1 }]);
  }, 'no usable demand points');
  assert.ok(err.message.indexOf('...') !== -1, 'the quote is truncated: ' + err.message.slice(0, 200));
  assert.strictEqual(err.message.indexOf('A'.repeat(120)), -1,
    'the row is named, not reprinted: ' + err.message.slice(0, 200));
});

test('the design surface answers the same sentence', function () {
  // `POST /api/design/synthesise` maps this Error to a 400, so the names have to reach it too.
  const err = throws(function () {
    engine.design.synthesise([
      { name: 'Casa 1', lat: 51.5 },
      { name: 'Casa 2', lat: null, lon: null }
    ], { headEnd: HEAD_END }, registry);
  }, 'no usable demand points');
  assert.ok(err.message.indexOf('row 1 (') !== -1 && err.message.indexOf('row 2 (') !== -1,
    'both rows are named on the API surface: ' + err.message);
});

done();
