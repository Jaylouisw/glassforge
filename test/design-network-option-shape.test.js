'use strict';
// A present `network` that holds no geometry is refused, not read as "no network supplied".
//
// `network` was normalised with `network: o.network || null` in `engine/design.js` and
// `engine/link.js`, so every falsy value - "", 0, false - became the straight-line fallback the
// model reserves for "no network supplied". Measured on the T-street fixture below with six houses
// up the side street: no network 2474 fibre-metres, `network: ""` the same 2474, the real graph
// 2798.2. The plan was 12% short and `routeMethod` said `straight-line x1.2` either way, so nothing
// in the answer said the graph had been dropped (gh#803).
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// The T-street fixture `test/street-routing.test.js` uses: a main road east-west at 51.5000 and a
// side street north from the junction at -0.1000. Every coordinate is 0.0002 deg apart.
function network() {
  const main = [];
  const side = [];
  for (let i = 0; i <= 10; i++) {
    main.push({ lat: 51.5, lon: -0.1010 + i * 0.0002 });
    side.push({ lat: 51.5 + i * 0.0002, lon: -0.1000 });
  }
  return { edges: [{ id: 'main', coords: main }, { id: 'side', coords: side }] };
}

const HEAD_END = { lat: 51.5, lon: -0.1010, name: 'PoP' };

function houses() {
  const points = [];
  for (let i = 1; i <= 6; i++) points.push({ lat: 51.501 + i * 0.0001, lon: -0.0998, name: 'H' + i });
  return points;
}

function synthesis(networkValue) {
  const opts = { headEnd: HEAD_END };
  if (networkValue !== undefined) opts.network = networkValue;
  return engine.design.synthesise(houses(), opts, registry);
}

test('an empty-string network is refused by name, not dropped for the straight-line fallback', function () {
  // Both surfaces read the same normalisation, and the sentence has to name the field the caller
  // wrote: "" is a network that holds nothing, not a plant with no graph.
  const err = throws(function () { synthesis(''); }, 'reads "network" as street/duct geometry', 'synthesise');
  assert.ok(err.message.indexOf('straight-line') !== -1,
    'the refusal should say what the silent fallback was: ' + err.message);
});

test('a numeric or boolean network is refused by name', function () {
  // 0 and false are the other falsy spellings; before the guard each answered a full plan on the
  // 1.2 route factor, and `network: 5` was already refused by the graph builder, so the shape was
  // refused when it was truthy and swallowed when it was not.
  throws(function () { synthesis(0); }, 'reads "network" as street/duct geometry', 'network: 0');
  throws(function () { synthesis(false); }, 'reads "network" as street/duct geometry', 'network: false');
});

test('whitespace is refused by the design, not by the KML parser it was handed to', function () {
  // "   " used to reach `street.buildGraph` and come back as `not a KML document` - the parser's
  // sentence, which names neither the field nor the fallback it replaces.
  throws(function () { synthesis('   '); }, 'reads "network" as street/duct geometry', 'network: spaces');
});

test('the link design refuses the same present-but-empty network', function () {
  // An L-shaped duct would answer 1804.16 m routed; a dropped graph answers 1571.81 m straight-line.
  const base = {
    sites: { a: { lat: 51.5, lon: -0.10 }, b: { lat: 51.49, lon: -0.09 } },
    optics: { a: 'sfp-plus-10g-lr-10km', b: 'sfp-plus-10g-lr-10km' }
  };
  [['', 'empty string'], [0, 'zero'], [false, 'false']].forEach(function (row) {
    throws(function () {
      engine.link.design(Object.assign({}, base, { network: row[0] }), registry);
    }, 'reads "network" as street/duct geometry', 'link network: ' + row[1]);
  });
});

test('absent and null still mean "no network supplied"', function () {
  const absent = synthesis(undefined);
  const explicitNull = synthesis(null);
  // 2474 fibre-metres is the straight-line x1.2 answer for the six houses; both spellings of
  // "no graph" keep it.
  assert.strictEqual(absent.routeMethod, 'straight-line x1.2');
  assert.strictEqual(explicitNull.routeMethod, 'straight-line x1.2');
  close(absent.best.metrics.fibreMetres, 2474, 0.5, 'absent network fibre-metres');
  close(explicitNull.best.metrics.fibreMetres, 2474, 0.5, 'null network fibre-metres');
});

test('a real graph still routes, and empty geometry is still the graph builder\'s refusal', function () {
  const routed = synthesis(network());
  assert.ok(/^street-graph/.test(routed.routeMethod), 'a supplied graph routes: ' + routed.routeMethod);
  // 2798.2 fibre-metres against the 2474 straight-line plan: the guard must not refuse a network
  // that is real.
  close(routed.best.metrics.fibreMetres, 2798.2, 1, 'routed fibre-metres');
  // `[]` and `{ edges: [] }` are geometry with no edges: `street.buildGraph` names that, and the
  // design's guard must not turn it into a "cannot read the field" sentence.
  throws(function () { synthesis([]); }, 'no edges', 'empty list');
  throws(function () { synthesis({ edges: [] }); }, 'no edges', 'empty edges');
});

done();
