'use strict';
// A `network` that is present but cannot be read as geometry is refused by name, not answered as
// "no network supplied". Both design entry points normalised the option with `network: o.network ||
// null`, so every falsy *present* value - `""`, `0`, `false` - became the straight-line fallback the
// model reserves for "no network supplied": measured on the T-street fixture below with six houses up
// the side street, the plan quoted 2474 fibre-metres as `straight-line x1.2` where the same graph
// routed 2798.2 - 12% of the plant missing, and nothing in the answer said the graph was dropped
// (gh#803). The refusal was already inconsistent (`"   "` reached the KML parser, `[]` was refused
// as "no edges"); only the exactly-empty falsy values were silently dropped.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

const HEAD_END = { lat: 51.5, lon: -0.1010, name: 'PoP' };

// Six houses up the side street of the T fixture, the shape gh#803 measured.
function houses() {
  const points = [];
  for (let i = 0; i < 6; i++) {
    points.push({ label: 'House ' + (i + 1), lat: 51.5002 + i * 0.0004, lon: -0.0998 });
  }
  return points;
}

// The T from test/street-routing.test.js: a main road east-west, a side street north from the middle.
function graph() {
  const main = [];
  for (let i = 0; i <= 10; i++) main.push({ lat: 51.5, lon: -0.1010 + i * 0.0002 });
  const side = [];
  for (let i = 0; i <= 10; i++) side.push({ lat: 51.5 + i * 0.0002, lon: -0.1000 });
  return { edges: [{ id: 'main', coords: main }, { id: 'side', coords: side }] };
}

function design(extra) {
  return engine.design.synthesise(houses(), Object.assign({ headEnd: HEAD_END }, extra || {}), registry);
}

test('an empty network is refused by name, not read as no network at all', function () {
  const thrown = throws(function () { design({ network: '' }); }, 'reads "network" as',
    'a design with network: ""');
  // The value the caller sent, so the sentence can be matched against the request: `""`, not `empty`.
  assert.ok(thrown.message.indexOf('""') !== -1, 'the refusal shows the empty string: ' + thrown.message);
});

test('a zero or false network is refused by name, not read as no network at all', function () {
  throws(function () { design({ network: 0 }); }, 'reads "network" as', 'a design with network: 0');
  throws(function () { design({ network: false }); }, 'reads "network" as', 'a design with network: false');
});

test('the refusal says how to ask for the straight-line estimate', function () {
  const thrown = throws(function () { design({ network: '' }); }, 'reads "network" as');
  assert.ok(thrown.message.indexOf('null') !== -1,
    'the refusal names null as the way to ask for straight-line: ' + thrown.message);
});

test('an absent or null network is still the straight-line estimate', function () {
  ['absent', 'null'].forEach(function (how) {
    const r = how === 'absent' ? design() : design({ network: null });
    assert.ok(r.routeMethod.indexOf('straight-line') === 0,
      how + ' network answered routeMethod ' + r.routeMethod);
  });
});

test('a supplied graph is routed, so the dropped value was material', function () {
  const routed = design({ network: graph() });
  assert.ok(routed.routeMethod.indexOf('street-graph') === 0, routed.routeMethod);
  const straight = design();
  assert.notStrictEqual(routed.best.metrics.fibreMetres, straight.best.metrics.fibreMetres,
    'the fixture must detour, or the refusal above would be a refusal of a no-op');
});

test('the link design refuses the same present-but-empty network by name', function () {
  const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
  const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
  const opts = { sites: { a: A, b: B }, optics: { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' },
    protection: 'single' };
  const thrown = throws(function () {
    engine.link.design(Object.assign({ network: '' }, opts), registry);
  }, 'reads "network" as', 'a link with network: ""');
  assert.ok(thrown.message.indexOf('link design') !== -1, 'the refusal names the entry point: ' + thrown.message);
  const straight = engine.link.design(Object.assign({ network: null }, opts), registry);
  assert.strictEqual(straight.routeMethod, 'straight-line x1.2');
});

done();
