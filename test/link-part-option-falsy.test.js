'use strict';
// A chord named for a family of one end. The link has no joints, so the closure is never sized
// for a joint - it is still the model the BOM orders, and it is still resolved from the caller's
// field. A present field that names no part is the caller's mistake; it used to be read as no
// opinion at all (`opts.cable ? ... : ladder`, `o.closure || DEFAULT`), so the answer was a
// complete BOM built on cable and a closure nobody chose (gh#425).
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

function design(extra) {
  return link.design(Object.assign({ sites: { a: A, b: B }, optics: ER, protection: 'single' }, extra || {}), registry);
}

test('an empty cable model is refused by name, not replaced by the default ladder', function () {
  // On main this answered ok: true, both legs on g652d-loose-12 - the ladder's drop rung - so the
  // purchase order named a cable the caller never chose.
  throws(function () { design({ cable: '' }); }, 'reads "cable" as a cable model name', 'an empty cable');
});

test('a zero cable model is refused by name, not read as no cable at all', function () {
  // `0` is present and names no part: `o.cable || null` read it as absent, and the ladder answered.
  throws(function () { design({ cable: 0 }); }, 'reads "cable" as a cable model name', 'a zero cable');
});

test('an empty closure is refused by name, not replaced by the default closure', function () {
  // On main this answered ok: true with bom.closures.model "mufa-inline-24" - a box on the order
  // for a joint the caller's field did not name.
  const thrown = throws(function () { design({ closure: '' }); }, 'reads "closure" as a model the closure catalogue carries', 'an empty closure');
  assert.ok(thrown.message.indexOf('mufa-inline-24') !== -1, 'the refusal names the closures that exist: ' + thrown.message);
});

test('an absent cable still buys from the default ladder, and an absent closure keeps the default', function () {
  const r = design();
  assert.strictEqual(r.ok, true);
  assert.ok(r.legs[0].cable, 'a leg still gets a cable');
  assert.strictEqual(r.bom.closures.model, link.DEFAULTS.closure);
});

done();
