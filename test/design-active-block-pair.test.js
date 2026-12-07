'use strict';
// One optic pair named once for the whole `active` block is the pair that is built.
//
// `options()` merged the block with `Object.assign({}, DEFAULTS.active, o.active)`, so `optics` stayed
// the three-pair default list whenever the caller named no list - and the block-level
// `headEndOptic`/`cpeOptic` were then read by nothing at all. The documented signature
// (`active?: { headEndOptic, cpeOptic, optics }`) and AUTO-DESIGN's own example
// (`{"headEndOptic":"10G-LR-10KM","cpeOptic":"10G-LR-10KM"}` "builds both active candidates") both say
// what the caller expects: one pair, two candidates, both refused for that one unknown model. Measured
// on this estate before the fix: six candidates, three default pairs, and a 1G LX-10KM plant for a
// caller who named ER-40KM - the pair was not replaced by a default, it was never looked at.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function estate(n) {
  const points = [];
  for (let i = 0; i < n; i++) {
    points.push({ label: 'House ' + (i + 1), lat: 51.5 + i * 0.0004, lon: -0.1 + Math.sin(i / 5) * 0.0004 });
  }
  return points;
}
const NEAR = { lat: 51.499, lon: -0.1006, name: 'PoP' };

const ER = 'sfp-plus-10g-er-40km';
const LX = 'sfp-1g-lx-10km';

function active(extra) {
  return engine.design.synthesise(estate(8), Object.assign({ headEnd: NEAR, technology: 'active' }, extra), registry);
}

test('a pair named once for the block is the search, not the three defaults', function () {
  const out = active({ active: { headEndOptic: ER, cpeOptic: ER } });
  // Two shapes (over a tree, one cable per customer) for the one pair, not six for three pairs.
  assert.strictEqual(out.candidates.length, 2, 'candidate count: ' + out.candidates.map(function (c) { return c.label; }).join(' | '));
  for (const candidate of out.candidates) {
    assert.strictEqual(candidate.settings.headEndOptic, ER, 'head-end optic of ' + candidate.label);
    assert.strictEqual(candidate.settings.optic, ER, 'CPE optic of ' + candidate.label);
  }
  assert.strictEqual(out.best.settings.headEndOptic, ER, 'the winner was built from the pair the caller named');
});

test('no active block still searches the three default pairs', function () {
  // The default must not move: nine candidates for the whole design (three PON ratios, two shapes x
  // three optic pairs). This is the control for the assertion above.
  const out = engine.design.synthesise(estate(8), { headEnd: NEAR, technology: 'active' }, registry);
  assert.strictEqual(out.candidates.length, 6, 'three pairs x two shapes: ' + out.candidates.length);
});

test('an optics list still wins over the pair named for the block', function () {
  // The documented shape: the block names one end once, the list names the other. The list is the
  // search, so a block pair beside it does not add a candidate the caller did not list.
  const out = active({ active: { headEndOptic: ER, cpeOptic: ER, optics: [{ headEndOptic: LX, cpeOptic: LX }] } });
  assert.strictEqual(out.candidates.length, 2, 'the list is the search');
  for (const candidate of out.candidates) {
    assert.strictEqual(candidate.settings.headEndOptic, LX, 'the listed pair is built, not the block pair');
  }
});

test('half a pair named for the block is refused, naming the end it needs', function () {
  // One end alone used to be ignored with the pair: the default three pairs were searched. A pair is
  // two optics, and the other end cannot be filled from the default (that is the substitution the
  // optics guard already refuses for an entry).
  const headOnly = throws(function () { active({ active: { headEndOptic: ER } }); }, 'cpeOptic',
    'a block that names only the head-end optic');
  assert.ok(headOnly instanceof TypeError, 'a TypeError, so /api/design/synthesise answers 400');
  const cpeOnly = throws(function () { active({ active: { cpeOptic: ER } }); }, 'headEndOptic',
    'a block that names only the CPE optic');
  assert.ok(cpeOnly.message.indexOf('optics') !== -1, 'says the list is the other way to name a pair: ' + cpeOnly.message);
});

test('an empty optic model named for the block is refused, not read as absent', function () {
  // `''` is what an empty form field sends, and gh#425 settled that a present value this design cannot
  // read is refused rather than replaced by a default optic.
  const empty = throws(function () { active({ active: { headEndOptic: '', cpeOptic: ER } }); }, 'headEndOptic',
    'an empty head-end optic');
  assert.ok(empty.message.indexOf('""') !== -1, 'quotes the value it read: ' + empty.message);
  throws(function () { active({ active: { headEndOptic: ER, cpeOptic: 5 } }); }, 'cpeOptic',
    'a numeric CPE optic');
});

test('an active block beside technology pon is not narrowed and not refused', function () {
  // The block is opened only by the technology the design reads, so a form that always sends both
  // blocks is not refused here - and the pair guard above must not fire on the block nobody reads.
  const out = engine.design.synthesise(estate(8), {
    headEnd: NEAR, technology: 'pon', active: { headEndOptic: '', cpeOptic: ER }
  }, registry);
  assert.ok(out.ok, 'a PON design beside an unread active block');
  assert.strictEqual(out.best.label.indexOf('PON'), 0, 'a PON candidate won: ' + out.best.label);
});

test('a block-level end beside an optics list is still only a fill-in', function () {
  // The list names its own ends, so the block value is not read: an unused block field is not a
  // setting, and refusing it would refuse a form that always sends the block.
  const out = active({ active: { headEndOptic: '', optics: [{ headEndOptic: LX, cpeOptic: LX }] } });
  assert.strictEqual(out.candidates.length, 2);
  assert.strictEqual(out.best.settings.headEndOptic, LX);
});

done();
