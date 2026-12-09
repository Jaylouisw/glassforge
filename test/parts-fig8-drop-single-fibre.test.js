'use strict';
// `g657a2-fig8-drop-1`'s note used to justify the one-fibre rung with "engine/design.js buys active
// home-run drops at cableForSpan(1,...)". There is no such call: the PON terminal tree is the one
// emitted with `terminalFibres: 1` (design.js, the `emitTerminalTree` config carrying
// `fibresPerTerminal: 1` and `strands: [1]`), and the active terminal tree is emitted with
// `terminalFibres: 2`, `fibresPerTerminal: 2`, `minFibres: 2` and `strands: [1, 2]` - an active ONT is
// a duplex transceiver, so both strands carry light and a one-fibre cable there strands the return
// path. Read as written, the note told a planner that a 1F cable is the normal active home run.
//
// The correction is a note, so this suite is what stops the note drifting again: it pins which fibre
// count each builder buys, and the refusal a hand-named 1F cable gets on a two-strand circuit.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

const HEAD_END = { lat: 51.499, lon: -0.1006, name: 'PoP' };
const FIG8_LADDER = ['g657a2-fig8-drop-1', 'g657a2-fig8-drop-2', 'g657a2-fig8-drop-4', 'g657a2-fig8-drop-6'];

function street(n) {
  const points = [];
  for (let i = 0; i < n; i++) {
    points.push({
      label: 'House ' + (i + 1),
      lat: 51.5 + i * 0.0004,
      lon: -0.1 + Math.sin(i / 5) * 0.0004
    });
  }
  return points;
}

function spine(candidates, technology) {
  const hit = candidates.filter(function (c) { return c.technology === technology && c.feasible; })[0];
  assert.ok(hit, 'no feasible ' + technology + ' candidate to read');
  return hit;
}

function drops(plant) {
  return plant.spans.filter(function (s) { return s.purpose === 'drop'; });
}

test('cableForSpan buys one fibre for a PON drop and two for an active one', function () {
  // This is the chooser both builders call for the terminal span; the fibre count is the caller's
  // (`cfg.terminalFibres`), so the rung it answers is the whole argument for this row's existence.
  const one = engine.design.cableForSpan(1, 40, FIG8_LADDER, registry);
  const two = engine.design.cableForSpan(2, 40, FIG8_LADDER, registry);
  assert.strictEqual(one.model, 'g657a2-fig8-drop-1', 'a one-fibre drop is this row');
  assert.strictEqual(one.fiberCount, 1, 'the row carries one fibre');
  assert.strictEqual(two.model, 'g657a2-fig8-drop-2', 'a two-fibre drop is the 2F sibling');
  assert.strictEqual(two.fiberCount, 2, 'the sibling carries two fibres');
});

test('a PON plant drops one fibre per ONT and an active plant drops two', function () {
  // Eight houses on a 400 m street, the default ladder plus the four figure-8 rungs, measured on
  // this engine: the PON candidate bills 8 drops at 4,591.8 fibre-metres, the active tree 8 drops
  // at 7,298.6 - the same eight services, and every active drop is one strand wider.
  const ladder = engine.design.DEFAULT_LADDER.concat(FIG8_LADDER);
  const pon = spine(engine.design.synthesise(street(8), { headEnd: HEAD_END, technology: 'pon', ladder: ladder }, registry).candidates, 'pon');
  const active = spine(engine.design.synthesise(street(8), { headEnd: HEAD_END, technology: 'active', ladder: ladder }, registry).candidates, 'active-tree');

  const ponDrops = drops(pon.plant);
  const activeDrops = drops(active.plant);
  assert.strictEqual(ponDrops.length, 8, 'every house is one PON drop');
  assert.strictEqual(activeDrops.length, 8, 'every house is one active drop');

  ponDrops.forEach(function (span) {
    const cable = registry.get('cable', span.cable);
    assert.strictEqual(cable.fiberCount, 1, span.id + ' is a one-fibre drop: ' + span.cable);
    assert.deepStrictEqual(span.strands, [1], span.id + ' strands');
  });
  activeDrops.forEach(function (span) {
    const cable = registry.get('cable', span.cable);
    assert.strictEqual(cable.fiberCount, 2, span.id + ' is a two-fibre drop: ' + span.cable);
    assert.deepStrictEqual(span.strands, [1, 2], span.id + ' strands, both lit by a duplex pair');
  });

  assert.ok(active.metrics.fibreMetres > pon.metrics.fibreMetres,
    'the active tree buys more glass for the same eight services');
  close(pon.metrics.fibreMetres, 4591.8, 0.5, 'PON fibre-metres');
  close(active.metrics.fibreMetres, 7298.6, 0.5, 'active-tree fibre-metres');
});

test('a two-strand circuit named onto this cable is refused, not priced', function () {
  // The sentence the corrected note quotes: 200.74 m is 0.0029 deg of longitude at 51.5, a drop-
  // length corridor, so the refusal is the fibre count and not the 300 m class.
  const network = { edges: [{ id: 'duct', coords: [{ lat: 51.5, lon: -0.1020 }, { lat: 51.5, lon: -0.0991 }] }] };
  const err = throws(function () {
    engine.link.design({
      sites: { a: { name: 'DC-West', lat: 51.5, lon: -0.1020 }, b: { name: 'Casa', lat: 51.5, lon: -0.0991 } },
      network: network,
      optics: { a: 'sfp-plus-10g-lr-10km', b: 'sfp-plus-10g-lr-10km' },
      protection: 'single',
      cable: 'g657a2-fig8-drop-1',
      fibres: 2
    }, registry);
  }, 'carries 1 fibres but this link asks for 2 per leg', 'a 2-strand circuit on a 1F cable');
  assert.ok(String(err.message).indexOf('g657a2-fig8-drop-1') !== -1, err.message);
});

done();
