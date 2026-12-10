'use strict';
// A downstream box's drops are fibres of their own the whole way back, so they load the feeder of
// every box above them - not only the box they land on.
//
// `capacity` bounds a closure's drops by the fibre count of its feeder: "K drops and fewer than K
// fibres into the box cannot be built" (test/validate-closure-fanout.test.js). The walk that counts
// those drops stopped at a second closure ("a second box fans its own drops"), which is true of the
// box that terminates them and false of the cable above it: a 4-fibre spine feeding a 12-fibre box
// with twelve drops carries twelve fibres it does not have. Measured on this engine before the fix -
// OLT -> g657a2-drop-4 (200 m) -> Box A -> g652d-loose-12 (150 m) -> Box B -> twelve 40 m drops -
// the plant answered `errors: []`, because Box A was charged 0 drops and Box B was checked against
// its own 12-fibre feeder. A splitter still ends the walk: its outputs share the one fibre that
// feeds it, so a box feeding a splitter carries one fibre, not the splitter's customer count.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** OLT -> `spine` -> box A -> `inner` -> box B -> `drops` single-fibre drops (plus optional splitter). */
function nested(spine, inner, drops, opts) {
  const o = opts || {};
  const nodes = [
    { id: 'olt', type: 'olt', model: 'gpon-c-plus-8', name: 'PoP', lat: 51.5, lon: -0.1 },
    { id: 'A', type: 'closure', model: 'nap-16', name: 'Box A', lat: 51.501, lon: -0.1 },
    { id: 'B', type: 'closure', model: 'nap-16', name: 'Box B', lat: 51.502, lon: -0.1 }
  ];
  const spans = [
    { id: 'oA', from: 'olt', to: 'A', cable: spine, lengthM: 200 },
    { id: 'AB', from: 'A', to: 'B', cable: inner, lengthM: 150 }
  ];
  if (o.splitter) {
    // A cassette on a 1 m tail from Box B: its customers share one fibre, so Box B (and Box A above
    // it) carry one fibre for the branch, whatever the splitter fans out.
    nodes.push({ id: 'sp', type: 'splitter', model: 'plc-1x8-sca', name: 'Site', lat: 51.503, lon: -0.1 });
    spans.push({ id: 'tail', from: 'B', to: 'sp', cable: 'g657a2-drop-2', lengthM: 1 });
    for (let i = 1; i <= drops; i++) {
      nodes.push({ id: 's' + i, type: 'ont', model: 'gpon-ont-1ge', name: 'Flat ' + i, lat: 51.504, lon: -0.1 + i * 0.00005 });
      spans.push({ id: 'sd' + i, from: 'sp', to: 's' + i, cable: 'g657a2-drop-1', lengthM: 40 });
    }
    return { name: 'nested-split', nodes: nodes, spans: spans };
  }
  for (let i = 1; i <= drops; i++) {
    nodes.push({ id: 'o' + i, type: 'ont', model: 'gpon-ont-1ge', name: 'House ' + i, lat: 51.503, lon: -0.1 + i * 0.00005 });
    spans.push({ id: 'd' + i, from: 'B', to: 'o' + i, cable: 'g657a2-drop-1', lengthM: 40 });
  }
  return { name: 'nested', nodes: nodes, spans: spans };
}

function fanErrors(plant) {
  return engine.network.validate(plant, registry).errors.filter(function (e) {
    return e.indexOf('with no splitter on the path') !== -1;
  });
}

test('a 4-fibre spine cannot feed a box with twelve drops behind it', function () {
  // 12 drops behind Box B are 12 fibres through Box A's feeder; the spine carries 4.
  const errors = fanErrors(nested('g657a2-drop-4', 'g652d-loose-12', 12));
  assert.strictEqual(errors.length, 1, JSON.stringify(errors));
  const sentence = errors[0];
  // The upstream box is the one that cannot carry them, and both figures are named.
  assert.ok(sentence.indexOf('closure "Box A" (A)') === 0, sentence);
  assert.ok(sentence.indexOf('fans 12 customers onto a 4-fibre feeder') !== -1, sentence);
  assert.ok(sentence.indexOf('(g657a2-drop-4)') !== -1, sentence);
  assert.ok(sentence.indexOf('12 drops need 12 fibres from the OLT and the cable carries 4') !== -1, sentence);
  assert.strictEqual(engine.network.validate(nested('g657a2-drop-4', 'g652d-loose-12', 12), registry).ok, false);
});

test('four drops behind the downstream box fit the 4-fibre spine', function () {
  // The boundary: 4 drops are 4 fibres, and the spine carries 4.
  assert.deepStrictEqual(fanErrors(nested('g657a2-drop-4', 'g652d-loose-12', 4)), []);
});

test('a twelve-fibre spine carries twelve drops behind the downstream box', function () {
  // Both boxes are within their own feeder, and the spine is wide enough for the chain's drops.
  assert.deepStrictEqual(fanErrors(nested('g652d-loose-12', 'g652d-loose-12', 12)), []);
});

test('a splitter below the downstream box shares its fibre, so it ends the walk', function () {
  // Box B feeds a 1:8 splitter on a 1 m tail; its customers share one fibre, so Box A carries one
  // fibre for the branch, not the splitter's eight. A 2-fibre spine is enough.
  assert.deepStrictEqual(fanErrors(nested('g657a2-drop-2', 'g652d-loose-12', 8, { splitter: true })), []);
});

test('the downstream box is still checked against its own feeder', function () {
  // Box B's feeder is the 1 m span from Box A: four drops on a one-fibre inner cable are four fibres
  // into one, refused by the same rule at the box that terminates them.
  const errors = fanErrors(nested('g657a2-drop-4', 'g657a2-drop-1', 4));
  assert.strictEqual(errors.length, 1, JSON.stringify(errors));
  assert.ok(errors[0].indexOf('closure "Box B" (B)') === 0, errors[0]);
  assert.ok(errors[0].indexOf('fans 4 customers onto a 1-fibre feeder') !== -1, errors[0]);
});

done();
