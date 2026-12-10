'use strict';
// `feedsOnts` and `feedsSplitters` are the two counts the designer writes onto a span so its run
// table can be read back (docs/AUTO-DESIGN.md: `feedsOnts` is the ONT count on a distribution, tree,
// home-run or drop span and `null` on a feeder or a splitter tail; `feedsSplitters` is the splitter
// count on a feeder). `engine/project.js` keeps both on `add-span` and on `PUT` so a designed span
// can be re-added unchanged.
//
// They were the only two fields on `SPAN_FIELDS` with no predicate: `bundles`, `strands`,
// `dropReserveM`, `splices`, `closures`, `lengthM`, `route` and `purpose` each have a rule, and these
// two had none. Measured on main at 5ed50e8 through the real server, `add-span` with
// `"feedsOnts": "many"` answered 200, the span was stored with the string, and `GET` reported
// `derived.errors: []` - a field whose only meaning is a whole count, saved with a value no reader
// can use and nothing said. That is the shape `dropReserveM` was fixed for (`isReserveM`: `-5` was
// stored with a 200 and every `/bom` for it answered 500).
//
// The rule in this suite is the shape, not the arithmetic: a whole number >= 0, or `null` for "not
// recorded on this span". Whether a declared count must agree with the strands (or the ONTs) under
// the span is a model question and is not decided here.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const NL = String.fromCharCode(10);

/** One OLT -> one ONT span, carrying the two counts under test. */
function plant(extra) {
  return {
    name: 'Feed counts',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.501, lon: -0.1 }
    ],
    spans: [Object.assign({
      id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 120, strands: [1]
    }, extra || {})]
  };
}

test('the counts a design writes validate clean: 0, a whole number, and null', function () {
  // A splitter tail records 0 ONTs, a drop records 1, and a feeder carries no ONT count (null) but
  // its site count; every one of these is a shape `engine/design.js` writes today.
  const shapes = [
    { feedsOnts: 0 },
    { feedsOnts: 1, feedsSplitters: 1 },
    { feedsOnts: null, feedsSplitters: 2 },
    { feedsOnts: 3 }
  ];
  shapes.forEach(function (extra) {
    const check = engine.network.validate(plant(extra), registry);
    assert.deepStrictEqual(check.errors, [], JSON.stringify(extra) + ' -> ' + JSON.stringify(check.errors));
  });
});

test('a feedsOnts that is not a whole count is refused by name, quoting the value', function () {
  // The value that arrived, as `showValue` renders it: text is quoted, so the quotes are the fault
  // and not a missing count.
  const check = engine.network.validate(plant({ feedsOnts: 'many' }), registry);
  assert.strictEqual(check.ok, false);
  assert.strictEqual(check.errors.length, 1, JSON.stringify(check.errors));
  assert.strictEqual(check.errors[0],
    'span "s1" has an invalid feedsOnts count "many" - feedsOnts records how many ONTs the span ' +
    'feeds, so it is a whole number or null');
});

test('a feedsSplitters that is negative, fractional or not a number is refused, one sentence each', function () {
  // Three values, three sentences: the rule is `isSpanCount`'s count shape, not "is truthy".
  const cases = [
    { value: -3, shown: '-3' },
    { value: 2.5, shown: '2.5' },
    { value: true, shown: 'true' }
  ];
  cases.forEach(function (c) {
    const check = engine.network.validate(plant({ feedsSplitters: c.value }), registry);
    assert.strictEqual(check.errors.length, 1, JSON.stringify(c) + ' -> ' + JSON.stringify(check.errors));
    assert.strictEqual(check.errors[0],
      'span "s1" has an invalid feedsSplitters count ' + c.shown + ' - feedsSplitters records how ' +
      'many splitter sites the span feeds, so it is a whole number or null');
  });
});

test('both counts wrong is both sentences, not one swallowed by the other', function () {
  const check = engine.network.validate(plant({ feedsOnts: 'many', feedsSplitters: -1 }), registry);
  assert.strictEqual(check.errors.length, 2, JSON.stringify(check.errors));
  assert.ok(check.errors[0].indexOf('feedsOnts') !== -1, check.errors[0]);
  assert.ok(check.errors[1].indexOf('feedsSplitters') !== -1, check.errors[1]);
});

test('the write door refuses the same value with the same sentence, and stores nothing', function () {
  // One rule, one sentence: `/ops` runs the plant through `validate` after the edit, so the refusal
  // a caller of the API reads is the validator's, not a second copy of it.
  const project = engine.project.createProject('Feed counts ops', { id: 'p-feed-ops' });
  const withOlt = engine.project.apply(project, {
    op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 }
  });
  assert.ok(!withOlt.error, withOlt.error);
  const withOnt = engine.project.apply(withOlt.project, {
    op: 'add-node', node: { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.501, lon: -0.1 }
  });
  assert.ok(!withOnt.error, withOnt.error);
  // `apply` stores the span; the gate the server runs over the result is `project.check`, and that is
  // what `/ops` answers 400 from (`server/index.js`: "the edit would leave the plant invalid").
  const stored = engine.project.apply(withOnt.project, {
    op: 'add-span',
    span: { from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 120, feedsOnts: 'many' }
  });
  assert.ok(!stored.error, stored.error);
  assert.strictEqual(stored.project.spans[0].feedsOnts, 'many', 'the edit did not carry the value');
  const check = engine.project.check(stored.project, registry);
  assert.strictEqual(check.ok, false, 'the gate accepted a feedsOnts that is not a count');
  assert.ok(check.errors.some(function (e) {
    return e.indexOf('has an invalid feedsOnts count "many"') !== -1;
  }), JSON.stringify(check.errors));
  // And the project the caller holds was not written: `apply` is pure, and the gate runs before the
  // store write, so `withOnt.project` never saw the span.
  assert.strictEqual(withOnt.project.spans.length, 0, 'the refused span reached the caller');
});

test('a plant auto-design builds still validates clean, so the designer writes what the gate reads', function () {
  // The regression this rule must not cause: the engine's own output is the busiest writer of these
  // two fields, and a rule it cannot satisfy would refuse every designed plant at apply time.
  const rows = ['label,lat,lon'];
  for (let i = 0; i < 6; i++) {
    rows.push('Casa ' + i + ',' + (51.5 + i * 0.0007).toFixed(6) + ',' + (-0.1 - i * 0.0004).toFixed(6));
  }
  const runs = [
    ['pon', { headEnd: { lat: 51.499, lon: -0.1005 }, technology: 'pon', pon: { ratios: [8], maxDropM: 900 } }],
    ['active', { headEnd: { lat: 51.499, lon: -0.1005 }, technology: 'active', active: { maxDropM: 900 } }]
  ];
  runs.forEach(function (run) {
    const design = engine.design.synthesise(rows.join(NL), run[1], registry);
    assert.ok(design.plant, run[0] + ': no plant to check');
    const check = engine.network.validate(design.plant, registry);
    assert.deepStrictEqual(check.errors, [], run[0] + ': ' + JSON.stringify(check.errors));
    // And the fields are actually present, so the pass is not "no field to check".
    const fed = design.plant.spans.filter(function (s) {
      return s.feedsOnts !== undefined || s.feedsSplitters !== undefined;
    });
    assert.ok(fed.length > 0, run[0] + ': the design wrote neither count, so this case checks nothing');
  });
});

done();
