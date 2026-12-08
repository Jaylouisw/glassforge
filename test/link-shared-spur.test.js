'use strict';
// The metres a protected pair shares at the building entry.
//
// docs/API.md says a circuit is diverse "except 180 m at the building entry" when its two legs are
// edge-disjoint along the streets: the two cables still enter each site through the same drop, so
// `legs[].spurM` is charged to both legs and `diversity.shared` carries it as a `site-spur` segment.
// SPEC section 9 and `engine/link.js`'s `spurM` comment say the same thing, and `protection.achieved`
// turns on it - the same grid answers `achieved: true` with both sites on the duct and `false` when
// each needs a 13.84 m drop. Nothing in `test/` drove that branch before: `link-design.test.js` puts
// both sites on the streets (spur 0), so the `site-spur` word and its arithmetic were read out of the
// code rather than measured. This suite is the measurement, on the same grid, with the sites moved
// off it.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

// The `test/link-design.test.js` grid: a block with no crossing, so the only routes are up to the
// north street or down to the south one. Two legs, edge-disjoint, 526.5 m and 637.7 m from the
// junction pair on the through-streets.
function grid() {
  return { edges: [
    { id: 'north', coords: [p(51.5010, -0.1020), p(51.5010, -0.0960)] },
    { id: 'south', coords: [p(51.4995, -0.1020), p(51.4995, -0.0960)] },
    { id: 'a-north', coords: [p(51.5000, -0.1020), p(51.5010, -0.1020)] },
    { id: 'a-south', coords: [p(51.5000, -0.1020), p(51.4995, -0.1020)] },
    { id: 'b-north', coords: [p(51.5000, -0.0960), p(51.5010, -0.0960)] },
    { id: 'b-south', coords: [p(51.5000, -0.0960), p(51.4995, -0.0960)] } ] };
}

// On the vertical stubs: the snap lands on a vertex, so no drop is measured.
const ON_STREET = { a: { name: 'DC-West', lat: 51.5000, lon: -0.1020 }, b: { name: 'DC-East', lat: 51.5000, lon: -0.0960 } };
// 0.0002 deg of longitude west of each stub - 13.84 m at 51.5002 (111,195 m/deg x cos(51.5002) x
// 0.0002), and inside the 250 m snap radius, so each site is placed with a drop rather than refused.
const OFF_STREET = { a: { name: 'DC-West', lat: 51.5002, lon: -0.1022 }, b: { name: 'DC-East', lat: 51.5002, lon: -0.0958 } };
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

function circuit(sites, extra) {
  return link.design(Object.assign({ sites: sites, network: grid(), optics: ER }, extra || {}), registry);
}

test('two edge-disjoint legs are still not achieved when each site needs a drop, and the shared metres say why', function () {
  const r = circuit(OFF_STREET);
  assert.strictEqual(r.legs.length, 2, 'the grid offers two routes');
  // Edge-disjoint duct and no shared chamber: on this fixture the drop is the only thing the two
  // legs have in common, which is why the sentence must name it.
  assert.deepStrictEqual(r.diversity.shared.filter(function (s) { return s.kind === 'duct'; }), []);
  assert.strictEqual(r.diversity.sharedNodes.length, 0);
  // Each leg pays both drops: ownM = routedM + spurM, and the spur is the same figure on both legs
  // because both cables reach both buildings (13.84 m each, so 27.68 m per leg).
  r.legs.forEach(function (leg, i) {
    close(leg.spurM, 27.68, 0.02, 'leg ' + i + ' spur');
    close(leg.ownM, leg.routedM + leg.spurM, 0.01, 'leg ' + i + ' ownM');
  });
  // The share is that figure once, not once per leg: 27.68 m of building entry, not 55.36 m.
  assert.strictEqual(r.diversity.sharedM, r.legs[0].spurM);
  close(r.diversity.sharedM, 27.68, 0.02, 'shared metres');
  const spurs = r.diversity.shared.filter(function (s) { return s.kind === 'site-spur'; });
  assert.strictEqual(spurs.length, 1, JSON.stringify(r.diversity.shared));
  assert.strictEqual(spurs[0].lengthM, r.diversity.sharedM);
  assert.strictEqual(r.diversity.achieved, false, 'a shared building entry is not diversity');
  assert.ok(r.diversity.sentence.indexOf('27.68 m of site drop shared by both legs') !== -1,
    r.diversity.sentence);
  assert.ok(r.diversity.sentence.indexOf('diverse except') === 0, r.diversity.sentence);
});

test('the same grid with both sites on the duct shares 0 m, achieves protection and invents no site drop', function () {
  const r = circuit(ON_STREET);
  assert.strictEqual(r.legs.length, 2);
  r.legs.forEach(function (leg) { assert.strictEqual(leg.spurM, 0, 'a site on the duct has no drop'); });
  assert.strictEqual(r.diversity.sharedM, 0);
  assert.deepStrictEqual(r.diversity.shared, []);
  assert.strictEqual(r.diversity.achieved, true);
  assert.ok(r.diversity.sentence.indexOf('0 m shared') !== -1, r.diversity.sentence);
});

test('protection "single" builds one leg, so a drop is bought but never reported as shared', function () {
  const r = circuit(OFF_STREET, { protection: 'single' });
  assert.strictEqual(r.legs.length, 1);
  // The drop is still cable somebody buys - it is in the one leg's ownM and in the BOM's route -
  // but there is no second leg for it to be shared with, so `sharedM` stays null rather than 27.68.
  close(r.legs[0].spurM, 27.68, 0.02, 'the single leg still carries both drops');
  close(r.legs[0].ownM, r.legs[0].routedM + r.legs[0].spurM, 0.01);
  assert.strictEqual(r.diversity.sharedM, null);
  assert.deepStrictEqual(r.diversity.shared, []);
  assert.strictEqual(r.diversity.achieved, false);
});

done();
