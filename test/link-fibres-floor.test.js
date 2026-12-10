'use strict';
// A circuit cannot be bought with fewer strands than it crosses. `fibres` is the caller's spare-
// strand knob, and it was also a way to quote a purchase order the site cannot use: two duplex
// 1310 nm optics each launch one way on their own fibre, so `{"fibres": 1}` billed ONE splice at a
// joint that crosses two strands (30 m of splice reserve short) and, on a short run, bought
// `g657a2-drop-1` - a one-fibre drop cable - for two-way traffic, answering `ok: true`.
//
// The floor is read from the pair, not from a model list (`engine/optic-strands.ts`), and it is
// refused only when the pair *states* it: both ends readable and duplex. A pair the budget is about
// to refuse - two -U BiDi optics, an unknown model, a mixed duplex/single-fibre pair - keeps the
// budget's own sentence rather than being re-reported here as a fibre count.
//
// Asking for MORE than the pair crosses stays allowed: pulling a spare strand beside the working
// one is a real purchase order (test/link-bidi-strands.test.js pins `fibres: 2` on a BiDi pair).
const { test, assert, close, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const NEAR = { name: 'near', lat: 51.5015, lon: -0.1020 };

// The grid from test/link-bidi-strands.test.js: the side street turns the corner into a degree-3
// junction, so the south leg crosses exactly one joint.
function grid() {
  return { edges: [
    { id: 'north', coords: [p(51.5010, -0.1020), p(51.5010, -0.0960)] },
    { id: 'south', coords: [p(51.4995, -0.1020), p(51.4995, -0.0960)] },
    { id: 'a-north', coords: [p(51.5000, -0.1020), p(51.5010, -0.1020)] },
    { id: 'a-south', coords: [p(51.5000, -0.1020), p(51.4995, -0.1020)] },
    { id: 'b-north', coords: [p(51.5000, -0.0960), p(51.5010, -0.0960)] },
    { id: 'b-south', coords: [p(51.5000, -0.0960), p(51.4995, -0.0960)] },
    { id: 'side', coords: [p(51.4995, -0.1020), p(51.4950, -0.1025)] }
  ] };
}

const BIDI = { a: 'sfp-1g-bx10-u', b: 'sfp-1g-bx10-d' };
const DUPLEX = { a: 'sfp-1g-lx-10km', b: 'sfp-1g-lx-10km' };

function design(optics, extra, sites) {
  return link.design(Object.assign({
    sites: sites || { a: A, b: B }, network: grid(), optics: optics, protection: 'single'
  }, extra || {}), registry);
}

test('one strand is refused on a duplex pair, naming the pair and the count', function () {
  // Measured before the floor: ok: true, 1 splice at a joint that crosses 2 strands, designM 592.32
  // against the 622.32 the two strands reserve. A purchase order 30 m of splice reserve short.
  throws(function () { design(DUPLEX, { fibres: 1 }); }, 'two-strand',
    'fibres: 1 on a duplex pair');
});

test('the refusal is a TypeError, so the API answers 400 and not 500', function () {
  // `server/index.js` maps a TypeError to a 400 (`asBadRequest`): this is the caller's number, not
  // a server fault, and the sentence must survive that mapping.
  let err = null;
  try { design(DUPLEX, { fibres: 1 }); } catch (e) { err = e; }
  assert.ok(err instanceof TypeError, 'expected a TypeError, got ' + (err && err.constructor && err.constructor.name));
});

test('two strands on a duplex pair is unchanged: two splices, 622.32 m', function () {
  const r = design(DUPLEX, { fibres: 2 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.legs[0].splices, 2);
  // 526.52 m x 1.03 = 542.32, plus 2 x 30 m splice reserve and 1 x 20 m closure reserve.
  close(r.bom.designM, 622.32, 0.01, 'BOM design length');
});

test('a spare strand on a duplex pair is still the caller\'s to buy', function () {
  const r = design(DUPLEX, { fibres: 4 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.legs[0].splices, 4, 'splicesPerJoint follows the count the caller bought');
});

test('one strand on a single-fibre pair is exactly right, and stays allowed', function () {
  const r = design(BIDI, { fibres: 1 });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.legs[0].splices, 1);
  close(r.bom.designM, 592.32, 0.01, 'one strand through one joint');
});

test('a short duplex run cannot buy a one-fibre drop cable', function () {
  // 166.8 m, inside the 300 m drop ceiling: this bought g657a2-drop-1 for two-way 1310 nm traffic.
  // The refusal fires before the ladder is walked - no BOM is quoted at all - so it names the cable
  // such a run would buy rather than a model it had not chosen yet.
  throws(function () { design(DUPLEX, { fibres: 1 }, { a: A, b: NEAR }); }, 'one-fibre drop cable',
    'fibres: 1 on a short duplex run');
});

test('an unreadable model keeps the budget\'s sentence, not a fibre count', function () {
  // A model the catalogue does not carry is named by `pointToPoint` and the catalogue's own tail;
  // a fibres floor must not pre-empt it with "two strands".
  let err = null;
  try {
    design({ a: 'no-such-optic', b: 'no-such-optic' }, { fibres: 1 });
  } catch (e) { err = e; }
  assert.ok(err, 'an unknown optic should still be refused');
  assert.ok(err.message.indexOf('two-strand') === -1, 'the refusal must not be about fibres: ' + err.message);
});

done();
