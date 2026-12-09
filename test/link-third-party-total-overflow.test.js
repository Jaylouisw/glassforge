'use strict';
// A lease is finite; a sum of leases need not be. `budget.computeOdn` already refuses a non-finite
// leased sum by name ("the leased length on this path is beyond what this budget can price"), and it
// does so per leg. But `thirdPartyReport` re-sums the same segments across both legs for its own
// totals, and that sum is the one reader that still printed `null`: two leases of 1e308 m, one per
// leg, are each priced by their leg's budget and the circuit's `thirdParty.totalM` came back as
// `Infinity`, which JSON writes as `null`. Worse for `cost`, which carries a completeness flag: two
// leases priced 1e308 each answered `cost: null` beside `costComplete: true` - a circuit reported as
// fully priced with no price at all. gh#900.
//
// The rule is the module's own: a total that cannot be printed is refused by name, and the one
// legitimate null - a cost that is null because a segment is unpriced - keeps its
// `costComplete: false` meaning.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

function grid() {
  return { edges: [
    { id: 'north', coords: [p(51.5010, -0.1020), p(51.5010, -0.0960)] },
    { id: 'south', coords: [p(51.4995, -0.1020), p(51.4995, -0.0960)] },
    { id: 'a-north', coords: [p(51.5000, -0.1020), p(51.5010, -0.1020)] },
    { id: 'a-south', coords: [p(51.5000, -0.1020), p(51.4995, -0.1020)] },
    { id: 'b-north', coords: [p(51.5000, -0.0960), p(51.5010, -0.0960)] },
    { id: 'b-south', coords: [p(51.5000, -0.0960), p(51.4995, -0.0960)] }
  ] };
}

function gridLink(thirdParty, opts) {
  return link.design(Object.assign({ sites: { a: A, b: B }, network: grid(), optics: ER,
    thirdParty: thirdParty }, opts || {}), registry);
}

test('two finite leases that sum past a double are refused by the total, not answered as null', function () {
  const error = throws(function () {
    gridLink([
      { provider: 'ALT-NET', lengthM: 1e308, lossDb: 1, leg: 'a' },
      { provider: 'METRO-FIBRE', lengthM: 1e308, lossDb: 1, leg: 'b' }
    ]);
  }, 'the leased length on this circuit sums to Infinity', 'the summed lease');
  assert.ok(error instanceof TypeError, 'a client-caused refusal is a TypeError (400): ' + error.name);
  assert.ok(error.message.indexOf('null') !== -1,
    'the refusal says what it is not answering: ' + error.message);
});

test('a leased loss that sums past a double is refused by name', function () {
  const error = throws(function () {
    gridLink([
      { provider: 'ALT-NET', lengthM: 100, lossDb: 1e308, leg: 'a' },
      { provider: 'METRO-FIBRE', lengthM: 100, lossDb: 1e308, leg: 'b' }
    ]);
  }, 'the leased loss on this circuit sums to Infinity', 'the summed loss');
  assert.ok(error instanceof TypeError, 'a client-caused refusal is a TypeError (400): ' + error.name);
});

test('a fully priced lease whose cost sums past a double is refused, not called complete at null', function () {
  const error = throws(function () {
    gridLink([
      { provider: 'ALT-NET', lengthM: 100, lossDb: 1, cost: 1e308, leg: 'a' },
      { provider: 'METRO-FIBRE', lengthM: 100, lossDb: 1, cost: 1e308, leg: 'b' }
    ]);
  }, 'the leased cost on this circuit sums to Infinity', 'the summed cost');
  assert.ok(error instanceof TypeError, 'a client-caused refusal is a TypeError (400): ' + error.name);
});

test('an unpriced lease still answers cost null with costComplete false', function () {
  const r = gridLink([
    { provider: 'ALT-NET', lengthM: 100, lossDb: 1, cost: 50, leg: 'a' },
    { provider: 'METRO-FIBRE', lengthM: 100, lossDb: 1, leg: 'b' }
  ]);
  assert.strictEqual(r.thirdParty.cost, null, 'got ' + r.thirdParty.cost);
  assert.strictEqual(r.thirdParty.costComplete, false);
  assert.strictEqual(r.bom.leasedTotalM, 200);
});

test('a finite total is still answered, with its completeness flag', function () {
  const r = gridLink([
    { provider: 'ALT-NET', lengthM: 100.126, lossDb: 0.1236666, cost: 50, leg: 'a' },
    { provider: 'METRO-FIBRE', lengthM: 100.126, lossDb: 0.1236666, cost: 25.5, leg: 'b' }
  ]);
  // Each segment is rounded to 2 dp first (100.126 -> 100.13), so the total is 200.26.
  assert.strictEqual(r.thirdParty.totalM, 200.26, 'got ' + r.thirdParty.totalM);
  assert.strictEqual(r.thirdParty.lossDb, 0.248, 'got ' + r.thirdParty.lossDb);
  assert.strictEqual(r.thirdParty.cost, 75.5, 'got ' + r.thirdParty.cost);
  assert.strictEqual(r.thirdParty.costComplete, true);
});

test('an unattached lease total that overflows is refused by the same rule', function () {
  const error = throws(function () {
    gridLink([
      { provider: 'ALT-NET', lengthM: 1e308, lossDb: 1, leg: 'b' },
      { provider: 'METRO-FIBRE', lengthM: 1e308, lossDb: 1, leg: 'b' }
    ], { protection: 'single' });
  }, 'the leased length not on this circuit sums to Infinity', 'the summed unattached lease');
  assert.ok(error instanceof TypeError, 'a client-caused refusal is a TypeError (400): ' + error.name);
});

done();
