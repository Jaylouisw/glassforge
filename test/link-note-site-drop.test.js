'use strict';
// The route note is true about the site drops, not only about the duct.
//
// `ownM` is the cable a leg buys: the routed duct length plus both site drops (AUTO-DESIGN.md, the
// section on a link's three lengths). The two drops are the straight-line gap from each building to
// the centreline it snaps to - `link.design` says so in its own comment ("the site drops are measured
// into ownM and paid for by the BOM, so leaving them out of the route drew a circuit that ended at a
// manhole 44.5 m from the building") - and they are drawn into `leg.route`. The note printed beside
// that leg nevertheless read "no length in this result is a straight-line estimate", which is false
// for every site that is set back from the duct: on the fixture below it is false for 44.48 m of the
// 459.80 m the cable line bills, the two site drops each site is told about in `sites[].spurM`.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

// One straight duct along latitude 51.5 from lon -0.102 to -0.096 (415.32 m at this latitude).
// Both sites sit 0.0002 deg north of it (22.24 m), so each snaps by 22.24 m and `spurM` is 44.48 m.
const DUCT = { edges: [{ id: 'main', coords: [p(51.5000, -0.1020), p(51.5000, -0.0960)] }] };
const ON_DUCT_A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const ON_DUCT_B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const SET_BACK_A = { name: 'DC-West', lat: 51.5002, lon: -0.1020 };
const SET_BACK_B = { name: 'DC-East', lat: 51.5002, lon: -0.0960 };
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

function routed(a, b) {
  return link.design({ sites: { a: a, b: b }, network: DUCT, optics: ER, protection: 'single' }, registry);
}

test('a set-back site makes the note name the site drop it bills', function () {
  const r = routed(SET_BACK_A, SET_BACK_B);
  assert.strictEqual(r.ok, true);
  const leg = r.legs[0];
  // 2 x 22.24 m of drop, and 415.32 m of duct: 459.80 m of cable.
  close(leg.spurM, 44.48, 0.02, 'spurM');
  close(leg.routedM, 415.32, 0.05, 'routedM');
  close(leg.ownM, 459.80, 0.05, 'ownM');
  assert.ok(leg.ownM > leg.routedM, 'ownM carries the drops, routedM does not');
  const note = r.notes[0];
  // The note may not claim a routed-only answer beside a leg that bills a straight-line drop.
  assert.ok(note.indexOf('no length in this result is a straight-line estimate') === -1, note);
  assert.ok(note.indexOf('44.48 m') !== -1, 'the note names the drop it bills: ' + note);
  assert.ok(note.indexOf('straight-line') !== -1, note);
  // Still the routed sentence, with the graph's own figures.
  assert.ok(note.indexOf('1-edge duct/street graph') !== -1, note);
  assert.ok(note.indexOf('0.415 km of network') !== -1, note);
});

test('a site on the duct still gets the routed-only sentence', function () {
  const r = routed(ON_DUCT_A, ON_DUCT_B);
  const leg = r.legs[0];
  close(leg.spurM, 0, 0.0001, 'spurM');
  close(leg.ownM, leg.routedM, 0.02, 'ownM equals routedM with no drop');
  const note = r.notes[0];
  assert.ok(note.indexOf('no length in this result is a straight-line estimate') !== -1, note);
  assert.ok(note.indexOf('44') === -1, note);
});

test('the note states how the leg was measured, even when only one site is set back', function () {
  const r = routed(ON_DUCT_A, SET_BACK_B);
  const leg = r.legs[0];
  // One 22.24 m drop, billed once.
  close(leg.spurM, 22.24, 0.02, 'spurM');
  const note = r.notes[0];
  assert.ok(note.indexOf('22.24 m') !== -1, note);
  assert.ok(note.indexOf('no length in this result is a straight-line estimate') === -1, note);
});

test('a link with no graph keeps its straight-line sentence and names the factor', function () {
  const r = link.design({ sites: { a: SET_BACK_A, b: SET_BACK_B }, optics: ER, protection: 'single' }, registry);
  assert.strictEqual(r.ok, true);
  const note = r.notes[0];
  assert.ok(note.indexOf('No duct/street network supplied') === 0, note);
  assert.ok(note.indexOf('straight-line x1.2') !== -1, note);
});

done();
