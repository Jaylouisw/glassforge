'use strict';
// A node or a span field that is one edit from the field the model reads is a setting that never
// arrives - and `PUT` and a project file used to store it without a word while `/ops` refused it.
//
// Measured on main at 0fcbe88, driving the engine:
//
//   span { id:'s1', from:'olt', to:'o1', cable:'g652d-loose-12', lengthM:100, bundle: 3 }
//     network.validate          -> ok: true, errors: []
//     length.billOfMaterials    -> designM 103 m, drums 1
//
// 100 m x 1.03 overlength = 103 m: one cable, where `bundles: 3` is 309 m of design and three drums.
// The BOM is a purchase order, so the typo is not cosmetic. The gate now names the key and the field
// it meant, and the lists are `network.SPAN_FIELDS` / `network.NODE_FIELDS`, shared with the
// `add-node`/`add-span` op guard so the two write doors cannot drift apart (gh#667).
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const network = engine.network;
const registry = engine.createRegistry();

function plant(spanExtra, nodeExtra) {
  return {
    name: 'typo',
    nodes: [
      Object.assign({ id: 'olt', type: 'olt', model: 'gpon-c-plus-8', lat: null, lon: null },
        nodeExtra && nodeExtra.olt),
      Object.assign({ id: 'o1', type: 'ont', model: 'gpon-ont-4ge', lat: null, lon: null },
        nodeExtra && nodeExtra.ont)
    ],
    spans: [
      Object.assign({ id: 's1', from: 'olt', to: 'o1', cable: 'g652d-loose-12', lengthM: 100, purpose: 'drop' },
        spanExtra)
    ]
  };
}

function errorsOf(p) { return network.validate(p, registry).errors; }

test('a misspelt bundles is refused by name, with the field it meant', function () {
  const errors = errorsOf(plant({ bundle: 3 }));
  assert.strictEqual(errors.length, 1, 'one fault, one sentence');
  assert.ok(/span "s1" carries a field "bundle" this model does not read/.test(errors[0]), errors[0]);
  assert.ok(/did you mean "bundles"\?/.test(errors[0]), 'the remedy is the field that exists: ' + errors[0]);
  assert.ok(/a span carries id, from, to, cable/.test(errors[0]), 'the sentence lists what a span holds: ' + errors[0]);
});

test('a misspelt strands loses the fibre assignment, and is refused for it', function () {
  const errors = errorsOf(plant({ strand: [1] }));
  assert.strictEqual(errors.length, 1);
  assert.ok(/did you mean "strands"\?/.test(errors[0]), errors[0]);
});

test('a misspelt splices is a 30 m reserve per splice the BOM never priced', function () {
  // 4 splices x 30 m = 120 m of design length that `splice` would have dropped in silence.
  const errors = errorsOf(plant({ splice: 4 }));
  assert.strictEqual(errors.length, 1);
  assert.ok(/did you mean "splices"\?/.test(errors[0]), errors[0]);
});

test('a misspelt node name is refused - the printed plan titled the node by its id', function () {
  const errors = errorsOf(plant({}, { ont: { nmae: 'House 1' } }));
  assert.strictEqual(errors.length, 1);
  assert.ok(/node "o1" carries a field "nmae" this model does not read/.test(errors[0]), errors[0]);
  assert.ok(/did you mean "name"\?/.test(errors[0]), errors[0]);
  // The list is the model's own (`network.NODE_FIELDS`), so a field added to the node carries into
  // the sentence without a second copy of it here - `ratio` (a splitter's echo) is the latest.
  assert.ok(errors[0].indexOf('a node carries ' + network.NODE_FIELDS.join(', ') + '.') !== -1, errors[0]);
});

test('a key that is no near miss is a caller\'s own bookkeeping, and still passes', function () {
  // The narrow rule `designFields.assertKnownFields` documents: only one edit from a field the model
  // reads is a refusal. `note` is not, so a tool's own key is not made a contradiction.
  const result = network.validate(plant({ note: 'surveyed 2026-12-08' }), registry);
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
});

test('the annotations a designed plant writes are fields, not typos', function () {
  // design.js writes `feedsOnts` on every distribution/drop span and `feedsSplitters` on a feeder.
  const result = network.validate(plant({ feedsOnts: 0, feedsSplitters: 1 }), registry);
  assert.strictEqual(result.ok, true, JSON.stringify(result.errors));
});

test('the /ops guard reads the same list: add-span still refuses bundle', function () {
  const project = engine.project.createProject('p', { id: 'p1' });
  const a = engine.project.apply(project, { op: 'add-node', node: { type: 'olt', model: 'gpon-c-plus-8' } });
  const b = engine.project.apply(a.project, { op: 'add-node', node: { type: 'ont', model: 'gpon-ont-4ge' } });
  const applied = engine.project.apply(b.project, {
    op: 'add-span',
    span: { from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 100, bundle: 3 }
  });
  assert.ok(applied.error, 'the op refuses a field it cannot store');
  assert.ok(/did you mean "bundles"\?/.test(applied.error), applied.error);
});

done();
