'use strict';
// A link's two ends are `sites: { a, b }`, and `sites` was the only nested block in the link design
// read without a shape guard.
//
// `optics` has one (assertOpticPair, gh#…): a list, a bare model name or an unknown key is refused
// by the shape it arrived with, because a pair the engine cannot read is not a pair it may replace.
// `sites` was read as `o.sites || { a: o.a || o.from, b: o.b || o.to }` and then `sitesInput.a`, so
// a request that DID name both ends still answered as if one were missing:
//
//   POST /api/design/link {"sites":[A,B], "optics":{...}}
//     -> 400 "sites.a { lat, lon } is required - a link has two ends"
//
// A caller who sent two sites is told an end is missing; the fixed sentence has to name the shape
// the link reads ({ a: …, b: … }, or the top-level a/b/from/to shorthands) and the list that
// arrived, exactly as `optics` does one field over. `null` stays "not supplied" - a form that always
// sends the key still falls back to the top-level shorthands - and `{ a, b }` still designs.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const LR = { a: 'sfp-plus-10g-lr-10km', b: 'sfp-plus-10g-lr-10km' };

function body(extra) {
  return Object.assign({ sites: { a: A, b: B }, optics: LR }, extra || {});
}

test('a site pair sent as a list is refused by its shape, not as a missing end', function () {
  const err = throws(function () {
    link.design(body({ sites: [A, B] }), registry);
  }, 'the link design reads "sites"', 'link.design with sites as a list');
  assert.ok(/a list/.test(err.message),
    'the refusal should name the list it got: ' + err.message);
  assert.ok(err.message.indexOf('{ a: { lat, lon }, b: { lat, lon } }') !== -1,
    'the refusal should show the { a, b } shape it reads: ' + err.message);
  assert.ok(err.message.indexOf('sites.a { lat, lon } is required') === -1,
    'two sites are not a missing end - the old sentence must be gone: ' + err.message);
});

test('a site pair sent as a bare string is refused by the value it got', function () {
  const err = throws(function () {
    link.design(body({ sites: 'DC-West-DC-East' }), registry);
  }, 'the link design reads "sites"', 'link.design with sites as a string');
  assert.ok(err.message.indexOf('DC-West-DC-East') !== -1, err.message);
});

test('null is "not supplied", and the top-level shorthands still name the ends', function () {
  const out = link.design({
    sites: null, a: A, b: B, optics: LR
  }, registry);
  assert.ok(out && out.ok === true, 'a null sites block falls back to a/b');
});

test('a site pair object that names no ends keeps the ends-missing sentence', function () {
  const err = throws(function () {
    link.design(body({ sites: {} }), registry);
  }, 'sites.a', 'link.design with an empty sites block');
  assert.ok(/two ends/.test(err.message), err.message);
});

test('{ a, b } still designs', function () {
  const out = link.design(body({}), registry);
  assert.ok(out && out.ok === true, 'a well-shaped pair still builds a link');
});

done();
