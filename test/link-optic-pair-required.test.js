'use strict';
// A circuit is two named sites and **an optic at each end** (GLOSSARY, "Circuit"; docs/SPEC.md §9;
// docs/AUTO-DESIGN.md). The optics are what the reach, the loss budget, the overload point and the
// verdict are computed from, so an end the caller never named is not a setting this design can
// default: the engine used to fall back to `sfp-plus-10g-lr-10km` at both ends, and a body of only
// `{ sites }` answered `ok: true` with a complete 10G-LR circuit - 10 km of reach and a 6.2 dB budget
// - nobody specified. `optic: ""` (0, false) took the same default because `||` reads an empty cell as
// no opinion, which is the silence gh#360 fixed for `spliceModel` one file over.
//
// The pair block's own guard already says why this matters: "The circuit is routed, budgeted and
// billed on optics nobody named - a 40 km ER pair replaced by a 10 km LR one is a different reach and
// a different loss budget, and the answer looked complete." That sentence describes the absent case
// exactly; this suite is the assertion behind it.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

// 415.3 m apart on one latitude, close enough that every pair below is inside its reach: what is
// under test is which optics are read, not whether the circuit lights.
const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const sites = { a: A, b: B };
const LX = { a: 'sfp-1g-lx-10km', b: 'sfp-1g-lx-10km' };

test('a link that names no optic is refused, not budgeted on a default pair', function () {
  // Measured before this guard: 200, ok: true, legs[0].optics { a: sfp-plus-10g-lr-10km, ... } - a
  // 10G-LR circuit on a request that named no optic at all.
  const err = throws(function () { link.design({ sites: sites }, registry); }, 'optic');
  assert.ok(/optic at each end/.test(err.message),
    'the refusal says the circuit needs an optic at each end: ' + err.message);
});

test('the refusal names every way an optic may be named', function () {
  const err = throws(function () { link.design({ sites: sites }, registry); }, 'optic');
  ['"optics"', '"optic"', '"opticA"', '"opticB"'].forEach(function (field) {
    assert.ok(err.message.indexOf(field) !== -1,
      'the refusal names ' + field + ': ' + err.message);
  });
});

test('one end named is not a pair: the missing end is refused by its own name', function () {
  // A partial block used to default the other end to LR at 10G; a caller pairing an ER optic with
  // an optic they never named gets a circuit with a reach and a budget half of it never asked for.
  throws(function () { link.design({ sites: sites, optics: { a: 'sfp-plus-10g-er-40km' } }, registry); },
    'optics.b');
  throws(function () { link.design({ sites: sites, optics: { b: 'sfp-plus-10g-er-40km' } }, registry); },
    'optics.a');
});

test('a present but unusable "optic" is refused, not read as the default model', function () {
  // `""`, 0 and false are present values that name no part; each used to become 10G-LR.
  ['', 0, false].forEach(function (value) {
    const err = throws(function () { link.design({ sites: sites, optic: value }, registry); }, '"optic"');
    assert.ok(err.message.indexOf(JSON.stringify(value)) !== -1,
      'the refusal quotes the value it was given (' + JSON.stringify(value) + '): ' + err.message);
  });
});

test('"optic" still names one model for both ends', function () {
  const r = link.design({ sites: sites, optic: 'sfp-1g-lx-10km' }, registry);
  assert.strictEqual(r.legs[0].optics.a, 'sfp-1g-lx-10km');
  assert.strictEqual(r.legs[0].optics.b, 'sfp-1g-lx-10km');
});

test('opticA and opticB still name one end each', function () {
  const r = link.design({ sites: sites, opticA: 'sfp-1g-lx-10km', opticB: 'sfp-1g-lx-10km' }, registry);
  assert.strictEqual(r.legs[0].optics.a, 'sfp-1g-lx-10km');
  assert.strictEqual(r.legs[0].optics.b, 'sfp-1g-lx-10km');
});

test('a complete pair is still read as the circuit it names', function () {
  const r = link.design({ sites: sites, optics: LX }, registry);
  assert.strictEqual(r.ok, true, JSON.stringify(r.reasons));
  assert.strictEqual(r.legs[0].optics.a, LX.a);
  assert.strictEqual(r.legs[0].optics.b, LX.b);
  assert.strictEqual(r.legs[0].budget.headEnd, LX.a);
});

done();
