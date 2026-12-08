'use strict';
// A ratio or an optic pair named twice in a design option is one search, not two.
//
// `pon.ratios: [8, 8]` built the 1:8 candidate twice and returned it twice. Measured on 71e5b41, an
// eight-house estate answers `candidates: 8` for `[8, 8]` where `[8]` answers 7, with two rows
// labelled "PON 1:8 with 1 splitter site(s)" and identical metrics side by side. The candidate table
// is the list a planner picks a design from, so a design listed twice is a second option that does
// not exist; beside `includeAllPlants` it also carries the same plant twice in the answer. The same
// holds for `active.optics` - `[{ pair }, { pair }]` searches the pair twice and builds two
// shared-tree candidates and two home-run candidates from it.
//
// The lists are searched once and the repeat is named in `notes`, the way `demand.prepare` counts a
// duplicate coordinate instead of planning a second ONT on it: nothing the caller said is dropped,
// and the answer says why it holds fewer rows than the request had entries.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

const HEAD_END = { lat: 51.499, lon: -0.1006 };

function estate(n) {
  const points = [];
  for (let i = 0; i < n; i++) {
    points.push({ label: 'House ' + (i + 1), lat: 51.5 + i * 0.0004, lon: -0.1 + Math.sin(i / 3) * 0.0004 });
  }
  return points;
}

function ponCandidates(result) {
  return result.candidates.filter(function (c) { return c.technology === 'pon'; });
}

function labels(list) {
  return list.map(function (c) { return c.label; });
}

test('a repeated split ratio is searched once, not twice', function () {
  const once = engine.design.synthesise(estate(8), { headEnd: HEAD_END, pon: { ratios: [8] } }, registry);
  const twice = engine.design.synthesise(estate(8), { headEnd: HEAD_END, pon: { ratios: [8, 8] } }, registry);
  // `[8]` builds one PON candidate per ratio; a second `8` is the same plant, not a second design.
  assert.strictEqual(ponCandidates(once).length, 1);
  assert.strictEqual(ponCandidates(twice).length, 1,
    'the candidate table holds one row per distinct ratio, not one per list entry');
  assert.deepStrictEqual(labels(ponCandidates(twice)), labels(ponCandidates(once)),
    'the repeated ratio must not change which design is offered');
});

test('the repeat is named in the notes, so fewer rows than entries is explained', function () {
  const result = engine.design.synthesise(estate(8), { headEnd: HEAD_END, pon: { ratios: [8, 16, 8] } }, registry);
  const named = result.notes.filter(function (note) {
    return note.indexOf('1:8') !== -1 && note.indexOf('once') !== -1;
  });
  assert.strictEqual(named.length, 1, 'one note says which ratio was repeated: ' + JSON.stringify(result.notes));
  // The ratios that were not repeated are still searched, in the caller's order.
  assert.deepStrictEqual(labels(ponCandidates(result)),
    ['PON 1:8 with 1 splitter site(s)', 'PON 1:16 with 1 splitter site(s)']);
});

test('a repeated optic pair is one search, for both active topologies', function () {
  const pair = { headEndOptic: 'sfp-1g-lx-10km', cpeOptic: 'sfp-1g-lx-10km' };
  const once = engine.design.synthesise(estate(6),
    { headEnd: HEAD_END, technology: 'active', active: { optics: [pair] } }, registry);
  const twice = engine.design.synthesise(estate(6),
    { headEnd: HEAD_END, technology: 'active', active: { optics: [pair, { headEndOptic: pair.headEndOptic, cpeOptic: pair.cpeOptic }] } }, registry);
  // Each pair builds a shared-tree candidate and a home-run candidate; the pair listed twice built
  // both of them twice.
  assert.strictEqual(twice.candidates.length, once.candidates.length);
  assert.deepStrictEqual(labels(twice.candidates), labels(once.candidates));
});

test('distinct ratios and pairs are all still searched', function () {
  const result = engine.design.synthesise(estate(8), { headEnd: HEAD_END, pon: { ratios: [8, 16] } }, registry);
  assert.strictEqual(ponCandidates(result).length, 2, 'a list of distinct ratios is not collapsed');
  const active = engine.design.synthesise(estate(6), {
    headEnd: HEAD_END,
    technology: 'active',
    active: { optics: [
      { headEndOptic: 'sfp-1g-lx-10km', cpeOptic: 'sfp-1g-lx-10km' },
      { headEndOptic: 'sfp-plus-10g-lr-10km', cpeOptic: 'sfp-plus-10g-lr-10km' }
    ] }
  }, registry);
  assert.strictEqual(active.candidates.length, 4, 'two distinct pairs build two topologies each');
});

done();
