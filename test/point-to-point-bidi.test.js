'use strict';
// A single-fibre (BiDi) circuit: one strand, two windows, one optic at each end (gh#1006).
//
// The rule is proved here with a fixture built from the shipped 10G-LR row - same launch, same
// sensitivity, same reach, only the window shape changes. That keeps the arithmetic comparable to
// `test/point-to-point.test.js` (1 km at 0.35 dB/km is 0.35 dB down and 0.22 dB/km is 0.22 dB up,
// two connectors 0.60 dB), which is what proves the *window* moved and nothing else did. The
// catalogue's own BX10 pair is covered by `test/parts-bidi-pair.test.js`; this suite does not depend
// on which catalogue rows exist.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const budget = engine.budget;

/**
 * Two mirror-image BiDi optics, plus the registries that hold them.
 *
 * `test-bx-u` launches at 1310 nm and hears at 1490; `test-bx-d` is the reverse. A -U beside a -D
 * is a working circuit on one strand; a -U beside another -U is two optics shouting the same way.
 */
const fixtures = (function () {
  const specs = engine.parts.loadSpecs().specs;
  const base = specs.filter(function (s) {
    return s.kind === 'transceiver' && s.model === 'sfp-plus-10g-lr-10km';
  })[0];
  function bidi(model, tx, rx) {
    const clone = Object.assign({}, base, { model: model, label: model });
    delete clone.wavelengthNm;
    delete clone._search;
    clone.txWavelengthNm = tx;
    clone.rxWavelengthNm = rx;
    return clone;
  }
  const u = bidi('test-bx-u', 1310, 1490);
  const d = bidi('test-bx-d', 1490, 1310);
  const u2 = bidi('test-bx-u2', 1310, 1490);
  return {
    u: u,
    d: d,
    registry: new engine.parts.Registry(specs.concat([u, d])),
    sameWay: new engine.parts.Registry(specs.concat([u, u2]))
  };
}());

function bidiLink(overrides) {
  return Object.assign({
    headEnd: { model: 'test-bx-u' },
    cpe: { model: 'test-bx-d' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }],
    splices: 0,
    connectors: 2
  }, overrides || {});
}

test('a mirror-image BiDi pair closes, and each direction is priced at its own window', function () {
  const down = budget.pointToPoint(bidiLink(), fixtures.registry);
  // Downstream the -U launches on 1310: 1.0 km x 0.35 = 0.35 dB, 2 connectors x 0.3 = 0.60 -> 0.95
  assert.strictEqual(down.wavelength, '1310');
  close(down.odnLossDb, 0.95, 0.001, 'downstream ODN loss at 1310 nm');
  // Rx = -8.2 - 0.95 = -9.15 dBm; headroom = -9.15 - (-14.4) = 5.25 dB
  close(down.rxPowerDbm, -9.15, 0.001, 'downstream receive power');
  close(down.headroomDb, 5.25, 0.001, 'downstream headroom');
  assert.strictEqual(down.verdict, 'ok');

  const up = budget.pointToPoint(bidiLink({ direction: 'up' }), fixtures.registry);
  // Upstream the -D launches on 1490: 1.0 km x 0.22 = 0.22 dB, plus 0.60 connectors -> 0.82 dB.
  // A budget that read the head-end optic in both directions would print 0.95 here as well, which is
  // the defect gh#1001 fixed for the launch, one field over.
  assert.strictEqual(up.wavelength, '1490');
  close(up.odnLossDb, 0.82, 0.001, 'upstream ODN loss at 1490 nm');
  close(up.rxPowerDbm, -9.02, 0.001, 'upstream receive power');
  close(up.headroomDb, 5.38, 0.001, 'upstream headroom');
  assert.strictEqual(up.verdict, 'ok');
});

test('two optics that launch the same way are refused, and the sentence names both ends', function () {
  // -U beside -U: identical rows, so "they are on different wavelengths" would be false - the pair
  // is refused because neither receives where the other transmits.
  throws(function () {
    budget.pointToPoint(bidiLink({ cpe: { model: 'test-bx-u2' } }), fixtures.sameWay);
  }, 'cannot hear each other', '-U beside -U');
  let message = '';
  try {
    budget.pointToPoint(bidiLink({ cpe: { model: 'test-bx-u2' } }), fixtures.sameWay);
  } catch (err) {
    message = err.message;
  }
  assert.ok(message.indexOf('different wavelengths') === -1,
    'the old sentence is false for this pair, so it must not be the one printed: ' + message);
  // Both ends' windows are printed, so the reader can see which half is crossed.
  assert.ok(message.indexOf('"test-bx-u" transmits at 1310 nm and hears at 1490 nm') !== -1, message);
  assert.ok(message.indexOf('"test-bx-u2" transmits at 1310 nm and hears at 1490 nm') !== -1, message);
  assert.ok(message.indexOf("other end's transmit window") !== -1, message);
});

test('a BiDi optic against a duplex one is refused on the half that does not meet', function () {
  // Head end duplex LR (1310 both ways), customer -D (tx 1490, rx 1310): the -D hears the LR, but the
  // LR does not hear the -D, so the link is half a link and is refused as a pair.
  throws(function () {
    budget.pointToPoint(bidiLink({ headEnd: { model: 'sfp-plus-10g-lr-10km' } }), fixtures.registry);
  }, 'cannot hear each other', 'duplex LR against -D');
});

test('a wavelength knob names the window of the direction being priced', function () {
  // Downstream the -U launches on 1310, so 1310 is read and nothing is refused.
  assert.strictEqual(budget.pointToPoint(bidiLink({ wavelength: '1310' }), fixtures.registry).wavelength, '1310');
  // Upstream the -D launches on 1490: naming the other direction's window is refused by the same
  // sentence a duplex optic already gets, because a link is budgeted where its launch travels.
  throws(function () {
    budget.pointToPoint(bidiLink({ direction: 'up', wavelength: '1310' }), fixtures.registry);
  }, 'cannot be budgeted at', 'upstream at the downstream window');
  assert.strictEqual(
    budget.pointToPoint(bidiLink({ direction: 'up', wavelength: '1490' }), fixtures.registry).wavelength,
    '1490');
});

test('a duplex pair still passes on one window, both ways', function () {
  // Nothing about the 42 existing rows changes: 1310 both ways passes the cross-handed test twice.
  const both = budget.pointToPoint({
    headEnd: { model: 'sfp-plus-10g-lr-10km' },
    cpe: { model: 'sfp-plus-10g-lr-10km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }],
    splices: 0,
    connectors: 2
  }, engine.createRegistry());
  assert.strictEqual(both.wavelength, '1310');
  close(both.odnLossDb, 0.95, 0.001, 'duplex ODN loss');
  assert.strictEqual(both.verdict, 'ok');
});

done();
