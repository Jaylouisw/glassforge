'use strict';
// A reserve stated as `null` is "no reserve" to the purchase, and the write gate must read it the
// same way.
//
// `cableToBuy`'s `nonNegative` reads absent and `null` alike as the fallback (`engine/length.js`), so
// `/bom` prices a span with `dropReserveM: null` at the overlength only: 1000 m x 1.03 = 1030 m. The
// write gate refused that same span as `an invalid additional reserve null ... refused rather than
// priced as zero`, so a project a tool exported with `null` for an unset reserve could not be saved
// while its own BOM priced it - two readers of one field disagreeing about whether the file is
// readable. The gate's contract is "accept exactly what the purchase reads", so it accepts `null`.
//
// A reserve the purchase cannot add is still refused by name: text, a negative and a missing model
// are the three cases `cableToBuy` has its own sentence for.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function plantWithReserve(value) {
  return {
    name: 'reserve probe',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' },
      { id: 'n2', type: 'closure', model: 'nap-8' }
    ],
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 1000, dropReserveM: value }]
  };
}

test('a null reserve is no reserve to the purchase: 1000 m x 1.03 = 1030 m', function () {
  const bom = engine.length.billOfMaterials(plantWithReserve(null), registry, {});
  assert.strictEqual(bom.lines[0].designM, 1030, 'the BOM should price null as the absent reserve it is');
});

test('the validator refuses what the purchase cannot add, and not a null that it can', function () {
  const nullCheck = engine.project.check(plantWithReserve(null), registry);
  assert.strictEqual(nullCheck.ok, true, 'a null reserve was refused: ' + JSON.stringify(nullCheck.errors));

  const textCheck = engine.project.check(plantWithReserve('50'), registry);
  assert.strictEqual(textCheck.ok, false, 'a text reserve passed the write gate');
  assert.ok(textCheck.errors.some(function (e) { return e.indexOf('dropReserveM') !== -1; }),
    'the refusal should name dropReserveM: ' + JSON.stringify(textCheck.errors));

  const negativeCheck = engine.project.check(plantWithReserve(-5), registry);
  assert.strictEqual(negativeCheck.ok, false, 'a negative reserve passed the write gate');
});

test('add-span stores a null reserve instead of refusing it, and the BOM prices it as zero', function () {
  const project = engine.project.createProject('reserve ops', { id: 'p-reserve-null' });
  const olt = engine.project.apply(project, { op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' } });
  assert.ok(!olt.error, olt.error);
  const closure = engine.project.apply(olt.project, { op: 'add-node', node: { id: 'n2', type: 'closure', model: 'nap-8' } });
  assert.ok(!closure.error, closure.error);

  const applied = engine.project.apply(closure.project, {
    op: 'add-span',
    span: { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 1000, dropReserveM: null }
  });
  assert.ok(!applied.error, 'add-span refused a null reserve the BOM prices as zero: ' + applied.error);
  assert.strictEqual(applied.project.spans[0].dropReserveM, null, 'the stated null was dropped from the span');

  // 1000 m + 3% overlength, no reserve.
  const bom = engine.length.billOfMaterials(applied.project, registry, {});
  assert.strictEqual(bom.lines[0].designM, 1030, 'a null reserve must not become a reserve');
});

test('a reserve the purchase cannot add is still refused by both writers', function () {
  const project = engine.project.createProject('reserve ops bad', { id: 'p-reserve-bad' });
  const olt = engine.project.apply(project, { op: 'add-node', node: { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' } });
  const closure = engine.project.apply(olt.project, { op: 'add-node', node: { id: 'n2', type: 'closure', model: 'nap-8' } });
  const text = engine.project.apply(closure.project, {
    op: 'add-span',
    span: { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 1000, dropReserveM: '50' }
  });
  assert.ok(text.error, 'add-span stored a text reserve');
  assert.ok(text.error.indexOf('dropReserveM') !== -1, text.error);

  const negative = engine.project.check(plantWithReserve(-5), registry);
  assert.ok(negative.errors.some(function (e) { return e.indexOf('dropReserveM') !== -1; }),
    'the validator should name dropReserveM: ' + JSON.stringify(negative.errors));
});

done();
