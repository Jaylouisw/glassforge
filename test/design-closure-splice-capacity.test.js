'use strict';
// The box a design buys has to hold the joint it will make, not only the cables that reach it.
//
// closureForCables chose the enclosure by ports alone. An active tree of eight houses chains
// 24-fibre trunk cable through each house's closure, so the through-joint at the first one is
// (24 + 24 + 2) / 2 = 25 splices - and nap-8, the box the ladder picked for three cables,
// publishes spliceCapacity: 24. The design put eight nap-8s on the bill of materials, ranked the
// candidate feasible, and network.validate then warned on the very plant it had just returned:
// closure "H1" would carry 25 splices, capacity 24. A nap-12 (48 splices, 13 ports) is in the
// same ladder and takes the joint, so this is a box chosen one rung too small - the rule cableFor
// already follows for fibre count (the smallest rung that fits, where fits means capacity).
//
// These tests drive design.synthesise and read the closures it actually bought.
const { test, assert } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const HEAD_END = { lat: 51.499, lon: -0.1006, name: 'PoP' };

// Eight houses 0.0004 deg apart on a north-south line - the 8-house estate the defect was measured
// on. 0.0004 deg of latitude is about 44 m, so every run is a short distribution span.
function street(n) {
  const points = [];
  for (let i = 0; i < n; i++) {
    points.push({ label: 'H' + (i + 1), lat: 51.5 + i * 0.0004, lon: -0.1 });
  }
  return points;
}

function cablesAt(plant) {
  const cables = new Map();
  for (const span of plant.spans) {
    const count = span.bundles || 1;
    cables.set(span.from, (cables.get(span.from) || 0) + count);
    cables.set(span.to, (cables.get(span.to) || 0) + count);
  }
  return cables;
}

function treeCandidate(result) {
  return result.candidates.filter(function (c) {
    return /over a shared cable tree/.test(c.label);
  })[0];
}

function closureRows(plant) {
  const cables = cablesAt(plant);
  return plant.nodes.filter(function (n) { return n.type === 'closure'; }).map(function (n) {
    const part = registry.get('closure', n.model);
    return {
      id: n.id,
      name: n.name,
      model: n.model,
      ports: part.ports,
      capacity: part.spliceCapacity,
      cables: cables.get(n.id) || 0
    };
  });
}

test('an active tree buys a closure that holds its own through-joint', function () {
  const out = engine.design.synthesise(street(8), {
    headEnd: HEAD_END, technology: 'active', includeAllPlants: true
  }, registry);
  assert.strictEqual(out.ok, true, 'the design ran');
  const candidate = treeCandidate(out);
  assert.ok(candidate && candidate.plant, 'the shared-tree candidate carries its plant');

  // The design must not hand back a plant its own validator warns about.
  const warnings = (candidate.warnings || []).filter(function (w) {
    return w.indexOf('would carry') !== -1;
  });
  assert.deepStrictEqual(warnings, [], 'no over-capacity closure: ' + JSON.stringify(warnings));

  // The first house on the chain is where 24F trunk meets 24F trunk and a 2F drop: 25 splices at a
  // 24-splice box. The next box up the ladder that takes three cables and 25 splices is nap-12.
  const rows = closureRows(candidate.plant);
  const first = rows.filter(function (r) { return r.name === 'H1'; })[0];
  assert.ok(first, 'the first house has a closure: ' + rows.map(function (r) { return r.name; }).join(', '));
  assert.strictEqual(first.cables, 3, 'two trunk cables and the drop: ' + JSON.stringify(first));
  assert.strictEqual(first.model, 'nap-12', 'the 25-splice box: ' + first.model);
  assert.ok(first.ports >= first.cables, first.ports + ' ports for ' + first.cables + ' cables');
});

test('every closure the design buys can hold its joint', function () {
  const out = engine.design.synthesise(street(12), {
    headEnd: HEAD_END, technology: 'active', includeAllPlants: true
  }, registry);
  assert.strictEqual(out.ok, true, 'the design ran');
  const candidate = treeCandidate(out);
  const over = (candidate.warnings || []).filter(function (w) {
    return w.indexOf('would carry') !== -1;
  });
  assert.deepStrictEqual(over, []);
});

test('a small active tree still buys the nap-8 it always did', function () {
  // Four houses: the trunk joint is (12 + 12 + 2) / 2 = 13 splices, inside nap-8's 24, so the
  // smallest box that takes three cables is still the answer.
  const out = engine.design.synthesise(street(4), {
    headEnd: HEAD_END, technology: 'active', includeAllPlants: true
  }, registry);
  const candidate = treeCandidate(out);
  const rows = closureRows(candidate.plant);
  const first = rows.filter(function (r) { return r.name === 'H1'; })[0];
  assert.strictEqual(first.model, 'nap-8', 'the 13-splice box: ' + first.model);
});

test('a joint past every box in the ladder is still named by validate', function () {
  // 20 houses on a 144-fibre ladder: each trunk joint is about (144 + 144 + 2) / 2 = 145 splices,
  // past the 48 the NAP family holds. There is no box to buy, so the design buys the one with the
  // most splice capacity that still takes the cables and validate names the shortfall - the rule
  // the over-port warning already follows.
  const out = engine.design.synthesise(street(20), {
    headEnd: HEAD_END, technology: 'active', includeAllPlants: true,
    ladder: ['g652d-loose-144']
  }, registry);
  const candidate = treeCandidate(out);
  const warnings = (candidate.warnings || []).filter(function (w) {
    return w.indexOf('would carry') !== -1;
  });
  const rows = closureRows(candidate.plant);
  assert.strictEqual(warnings.length, rows.length, 'every box is named: ' + JSON.stringify(warnings));
  const small = warnings.filter(function (w) { return !/capacity 48$/.test(w); });
  assert.deepStrictEqual(small, [], 'the biggest tray the family holds: ' + JSON.stringify(small));
});
