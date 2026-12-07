'use strict';
// What a planner is told to fix has to be the name of a box, not the name of the word.
//
// `emitTerminalTree` named every branch-point closure `'<id> closure '` and left the bare noun when
// no house hung off it, so `network.validate` - which already prefixes `closure "…"` - read
//
//   closure "closure " has 34 cables into 26 ports
//
// on an auto-designed junction (gh#347). The quote pair is unbalanced, the noun is printed twice and
// the string is what reaches `/api/plan` warnings, synthesis candidates and the printed plan. The id
// it borrowed was also the internal `dN` demand id, not the address label, so the site closures read
// `d1 closure ` rather than after the house they stand on.
//
// The contract these tests hold: a closure's `name` is a name (the house it stands on), never a noun
// and never trailing whitespace, and a box with no name of its own is identified by its node id -
// in the port warning and in the splice-capacity note alike.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const LAT_M = 111132.95;

const HUB = { lat: 51.5, lon: 0 };
const HEAD_END = { lat: 51.5, lon: -0.004 };

function bearingOf(edgeIndex, spokeCount) {
  return ((edgeIndex + 0.5) / spokeCount) * 2 * Math.PI;
}

function offset(metres, bearing) {
  return {
    lat: HUB.lat + (Math.cos(bearing) * metres) / LAT_M,
    lon: HUB.lon + (Math.sin(bearing) * metres) / (LAT_M * Math.cos((HUB.lat * Math.PI) / 180))
  };
}

function star(spokeCount) {
  const edges = [{
    id: 'spine',
    coords: [{ lat: HEAD_END.lat, lon: HEAD_END.lon }, { lat: HUB.lat, lon: HUB.lon }]
  }];
  for (let i = 0; i < spokeCount; i++) {
    edges.push({ id: 'spoke' + i, coords: [{ lat: HUB.lat, lon: HUB.lon }, offset(200, bearingOf(i, spokeCount))] });
  }
  return { edges: edges };
}

function houseOn(edgeIndex, spokeCount, label) {
  const point = offset(200, bearingOf(edgeIndex, spokeCount));
  return { id: 'p' + edgeIndex, label: label, lat: point.lat, lon: point.lon };
}

function treeCandidate(result) {
  const found = result.candidates.filter(function (c) { return /over a shared cable tree/.test(c.label); })[0];
  assert.ok(found, 'the shared-tree candidate is in the comparison');
  assert.ok(found.plant, 'its plant is carried (includeAllPlants)');
  return found;
}

function closuresOf(plant) {
  return plant.nodes.filter(function (n) { return n.type === 'closure'; });
}

function cablesAt(plant) {
  const count = new Map();
  for (const span of plant.spans) {
    const n = span.bundles || 1;
    count.set(span.from, (count.get(span.from) || 0) + n);
    count.set(span.to, (count.get(span.to) || 0) + n);
  }
  return count;
}

test('an auto-designed junction is named by its node id, so the port warning reads once', function () {
  // 33 spokes carry one house each, so the hub sees 34 cables - past the 33 ports of the largest
  // NAP row either side of gh#344's ladder change (26 ports on nap-24 before it), so the warning
  // is reachable without depending on that merge.
  const demand = [];
  for (let i = 0; i < 33; i++) demand.push(houseOn(i, 33, 'House ' + i));
  const out = engine.design.synthesise(demand, {
    headEnd: HEAD_END, network: star(33), technology: 'active', includeAllPlants: true
  }, registry);
  assert.strictEqual(out.ok, true, 'the design ran');
  const plant = treeCandidate(out).plant;

  const hub = closuresOf(plant).map(function (n) {
    return { node: n, cables: cablesAt(plant).get(n.id) || 0 };
  }).sort(function (a, b) { return b.cables - a.cables; })[0];
  assert.strictEqual(hub.node.name, undefined,
    'a junction with no house borrows no name: ' + JSON.stringify(hub.node.name));

  const v = engine.network.validate(plant, registry);
  const over = v.warnings.filter(function (w) { return w.indexOf('cables into') !== -1; });
  assert.strictEqual(over.length, 1, JSON.stringify(v.warnings));
  // The sentence the planner acts on: one noun, a balanced quote pair, and the box the engine means.
  assert.strictEqual(over[0], 'closure "' + hub.node.id + '" has ' + hub.cables + ' cables into ' +
    registry.get('closure', hub.node.model).ports + ' ports');
});

test('a site closure is named after the house it stands on, not the internal demand id', function () {
  const demand = [];
  for (let i = 0; i < 4; i++) demand.push(houseOn(i, 4, 'Site ' + i));
  const out = engine.design.synthesise(demand, {
    headEnd: HEAD_END, network: star(4), technology: 'active', includeAllPlants: true
  }, registry);
  const closures = closuresOf(treeCandidate(out).plant);
  const named = closures.filter(function (n) { return n.name !== undefined; });
  assert.strictEqual(named.length, 4,
    'four spoke-end closures: ' + JSON.stringify(closures.map(function (n) { return n.name; })));
  assert.deepStrictEqual(named.map(function (n) { return n.name; }).sort(),
    ['Site 0', 'Site 1', 'Site 2', 'Site 3']);
  for (const closure of closures) {
    if (closure.name === undefined) continue;
    assert.ok(!/\s$/.test(closure.name), 'no trailing space: ' + JSON.stringify(closure.name));
    assert.ok(!/^d\d+$/.test(closure.name), 'the label, not the dN id: ' + JSON.stringify(closure.name));
  }
});

test('an unnamed closure in a splice note is identified by its node id, not "undefined"', function () {
  // A 48-fibre feeder through a 12-splice handhole is over capacity at both mid-path boxes (see
  // test/closure-capacity.test.js). With no names, the note must fall back to the id it validates
  // under - `closure "undefined"` is a sentence nobody can act on.
  const nodes = [{ id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' }];
  const spans = [{ id: 's1', from: 'olt1', to: 'hh1', cable: 'g652d-loose-48', lengthM: 30 }];
  nodes.push({ id: 'hh1', type: 'closure', model: 'handhole-4' });
  spans.push({ id: 's2', from: 'hh1', to: 'hh2', cable: 'g652d-loose-48', lengthM: 30 });
  nodes.push({ id: 'hh2', type: 'closure', model: 'handhole-4' });
  spans.push({ id: 's3', from: 'hh2', to: 'hh3', cable: 'g652d-loose-48', lengthM: 30 });
  nodes.push({ id: 'hh3', type: 'closure', model: 'handhole-4' });
  nodes.push({ id: 'ont1', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa 1' });
  spans.push({ id: 's4', from: 'hh3', to: 'ont1', cable: 'g657a2-drop-1', lengthM: 40 });

  const r = engine.network.designForOnt({ name: 'Unnamed feeder', nodes: nodes, spans: spans }, 'ont1', registry);
  assert.strictEqual(r.notes.length, 2, JSON.stringify(r.notes));
  assert.ok(r.notes[0].indexOf('closure "hh1" would carry') === 0, r.notes[0]);
  assert.ok(r.notes[1].indexOf('closure "hh2" would carry') === 0, r.notes[1]);
  for (const note of r.notes) assert.ok(note.indexOf('undefined') === -1, note);
});

done();
