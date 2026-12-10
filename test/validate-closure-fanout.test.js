'use strict';
// A box is not a splitter: a closure that fans more customers than its feeder carries has no light
// path to them, and nothing used to say so.
//
// `capacity` ends its walks at an enclosure ("a customer behind an enclosure is the enclosure's"),
// which is true of the cable a NAP terminates and false of the light. Measured on main at 8a5a5ba -
// OLT, 12 km of g652d-loose-12, a nap-16 and 16 x 40 m g657a2-drop-1, with no `splitter` node
// anywhere - the plant answered `errors: []`, `warnings: []`, `capacity().ponPorts: 0` and an ODN of
// 3.349 dB: sixteen customers on twelve fibres at 1:1, priced without the cassette it needs (10.5 dB
// at 1:8). The gate added here is the fibre count, because it is arithmetic: K drops and fewer than K
// fibres into the box cannot be built, whatever chassis the plant is drawn on.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** OLT -> `feederModel` -> one closure -> `drops` single-fibre drops, no splitter unless asked. */
function fan(drops, feederModel, opts) {
  const o = opts || {};
  const nodes = [{ id: 'olt', type: 'olt', model: 'gpon-c-plus-8', name: 'PoP', lat: 51.5, lon: -0.1 }];
  const spans = [];
  if (o.splitter) {
    // The modelled splitter site: a closure holding the cassette on a 1 m tail, then the box.
    nodes.push({ id: 'site', type: 'splitter', model: 'plc-1x64-sca', name: 'Site', lat: 51.5, lon: -0.0995 });
    nodes.push({ id: 'sbox', type: 'closure', model: 'nap-8', name: 'Site box', lat: 51.5, lon: -0.0995 });
    spans.push({ id: 'f0', from: 'olt', to: 'sbox', cable: 'g652d-loose-12', lengthM: 500 });
    spans.push({ id: 'tail', from: 'sbox', to: 'site', cable: 'g657a2-drop-2', lengthM: 1 });
    // The distribution box hangs off one splitter output: its 16 drops are the cassette's, and not
    // 16 fibres of the feeder the site was built with.
    spans.push({ id: 'f1', from: 'site', to: 'box', cable: feederModel, lengthM: 1200 });
  } else {
    spans.push({ id: 'f1', from: 'olt', to: 'box', cable: feederModel, lengthM: 1200, bundles: o.bundles });
  }
  nodes.push({ id: 'box', type: 'closure', model: 'nap-16', name: 'NAP 16', lat: 51.5, lon: -0.099 });
  for (let i = 0; i < drops; i++) {
    nodes.push({ id: 'o' + i, type: 'ont', model: 'gpon-ont-4ge', name: 'House ' + (i + 1), lat: 51.501, lon: -0.099 + i * 0.00005 });
    spans.push({ id: 'd' + i, from: 'box', to: 'o' + i, cable: 'g657a2-drop-1', lengthM: 40 });
  }
  return { id: 'fan', name: 'Closure fan', nodes: nodes, spans: spans };
}

function fanErrors(plant) {
  return engine.network.validate(plant, registry).errors.filter(function (e) {
    return e.indexOf(' with no splitter on the path') !== -1;
  });
}

test('16 drops on a 12-fibre feeder with no splitter is refused, naming both numbers', function () {
  const errors = fanErrors(fan(16, 'g652d-loose-12'));
  assert.strictEqual(errors.length, 1, JSON.stringify(errors));
  const sentence = errors[0];
  // The box, the two figures that cannot both be true, the cable, and both ways out.
  assert.ok(sentence.indexOf('closure "NAP 16" (box)') === 0, sentence);
  assert.ok(sentence.indexOf('fans 16 customers onto a 12-fibre feeder') !== -1, sentence);
  assert.ok(sentence.indexOf('(g652d-loose-12)') !== -1, sentence);
  assert.ok(sentence.indexOf('16 drops need 16 fibres from the OLT and the cable carries 12') !== -1, sentence);
  assert.ok(sentence.indexOf('draw the splitter as its own node') !== -1, sentence);
  assert.ok(sentence.indexOf('at least 16 fibres') !== -1, sentence);
  // It is an error, not a warning: a saveable plant whose printed plan looks reviewed is the fault
  // gh#636 was filed for, one box over.
  assert.strictEqual(engine.network.validate(fan(16, 'g652d-loose-12'), registry).ok, false);
  assert.ok(engine.network.capacity(fan(16, 'g652d-loose-12'), registry).problems.some(function (p) {
    return p.indexOf('fans 16 customers') !== -1;
  }), 'the capacity view carries the same sentence');
});

test('12 drops on a 12-fibre feeder are 12 direct fibres and are not refused', function () {
  // The boundary: the cable carries every drop, so the plant is buildable as drawn. Whether the
  // chassis has the ports for twelve direct fibres is `ponPorts`' question, not this one's.
  assert.deepStrictEqual(fanErrors(fan(12, 'g652d-loose-12')), []);
  // One short of that, and it is over: 13 drops on 12 fibres.
  assert.strictEqual(fanErrors(fan(13, 'g652d-loose-12')).length, 1);
});

test('a splitter on the path shares the fibre, so the box is not over its feeder', function () {
  // 16 customers behind a 1:64 cassette on a 12-fibre feeder: the drops are the splitter's outputs,
  // counted at its site, and each one is not a fibre from the OLT.
  assert.deepStrictEqual(fanErrors(fan(16, 'g652d-loose-12', { splitter: true })), []);
});

test('a one-fibre feeder carries one drop, and two are refused', function () {
  assert.deepStrictEqual(fanErrors(fan(1, 'g657a2-drop-1')), []);
  const errors = fanErrors(fan(2, 'g657a2-drop-1'));
  assert.strictEqual(errors.length, 1, JSON.stringify(errors));
  assert.ok(errors[0].indexOf('fans 2 customers onto a 1-fibre feeder') !== -1, errors[0]);
});

test('bundles are cables: two 1-fibre cables into the box carry two fibres', function () {
  // `bundles: 2` on a g657a2-drop-1 span is two cables, so two drops are two fibres - the same
  // reading the closure port count takes (docs/PARTS.md).
  assert.deepStrictEqual(fanErrors(fan(2, 'g657a2-drop-1', { bundles: 2 })), []);
  assert.strictEqual(fanErrors(fan(3, 'g657a2-drop-1', { bundles: 2 })).length, 1);
});

test('an auto-designed estate draws its splitter, so the gate never fires on synthesis', function () {
  const demand = [];
  for (let i = 0; i < 24; i++) {
    demand.push({ label: 'House ' + (i + 1), lat: 51.5 + i * 0.0003, lon: -0.1 + Math.sin(i / 5) * 0.0004 });
  }
  const out = engine.design.synthesise(demand, { headEnd: { lat: 51.499, lon: -0.1006, name: 'PoP' } }, registry);
  assert.strictEqual(out.ok, true, JSON.stringify(out.rationale));
  assert.deepStrictEqual(engine.network.validate(out.plant, registry).errors.filter(function (e) {
    return e.indexOf(' with no splitter on the path') !== -1;
  }), []);
});

done();
