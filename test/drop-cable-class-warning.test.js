'use strict';
// A saved span over `DROP_CABLE_MAX_M` on a drop rung prices a product nobody pulls, and the plant
// said nothing (gh#456).
//
// Drop cable is the last leg - one cable, at or below 300 m (SPEC section 5, GLOSSARY) - and the
// engine has enforced that wherever it *chooses* a cable: `cableForSpan` sends a span over the
// limit to the ladder's 12-fibre floor, and `dropClassRefusals` refuses a candidate built otherwise
// (gh#127). A cable picked by hand never passes through the chooser, and the write gate did not
// read the class: measured on `main` at 58340b4, one OLT -> closure -> ONT plant with a 1 km
// `g657a2-drop-1` span validated clean (`errors: []`, `warnings: []`) and `/bom` answered
// `designM: 1040.3, drums: 2, purchaseM: 1600` - two 800 m drums of 1-fibre flat drop for a 1 km
// run. The fix is the reporting half, the shape gh#280 and gh#415 used: a warning naming the span,
// the length, the cable and the remedy. No number moves.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

/** The sentences this rule writes, picked out of a plant's other warnings by their own clause. */
function classWarnings(result) {
  return result.warnings.filter(function (w) { return w.indexOf('drop cable is the last leg') !== -1; });
}

/** OLT -> closure -> ONT; the first span is the one under test. */
function plant(cable, lengthM) {
  return {
    name: 'Drop class',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT' },
      { id: 'n2', type: 'closure', name: 'Box' },
      { id: 'n3', type: 'ont', model: 'gpon-ont-1ge', name: 'Casa' }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: cable, lengthM: lengthM },
      { id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 10 }
    ]
  };
}

test('a 1 km span on a drop rung warns, naming the span, the length, the cable and the remedy', function () {
  const result = engine.network.validate(plant('g657a2-drop-1', 1000), registry);
  assert.strictEqual(result.ok, true, 'a long drop is drawn, not refused: ' + result.errors.join('; '));
  assert.deepStrictEqual(classWarnings(result), [
    'span "s1" is 1000 m of g657a2-drop-1, a 1-fibre drop cable - drop cable is the last leg, one ' +
    'cable at most 300 m, so the bill of materials prices this run on a product that is not pulled ' +
    'that far; use a distribution cable of 12 fibres or more'
  ]);
});

test('the bill of materials really does buy the wrong cable, which is what the warning is about', function () {
  // 1000 m + 3% = 1030, plus the 10 m drop + 3% = 10.3 -> 1040.3 m of g657a2-drop-1 in total.
  // The part's drum is 800 m, so the purchase is two of them: 1600 m, 559.7 m spare.
  const bom = engine.length.billOfMaterials(plant('g657a2-drop-1', 1000), registry);
  const row = bom.byCable[0];
  assert.strictEqual(row.model, 'g657a2-drop-1');
  assert.strictEqual(row.designM, 1040.3, 'the design length: ' + row.designM);
  assert.strictEqual(row.drums, 2);
  assert.strictEqual(row.purchaseM, 1600, 'two 800 m drums: ' + row.purchaseM);
});

test('300 m is at the limit, not over it', function () {
  // SPEC's sentence is "at or below 300 m", so the boundary belongs to the class.
  assert.deepStrictEqual(classWarnings(engine.network.validate(plant('g657a2-drop-1', 300), registry)), []);
  assert.strictEqual(classWarnings(engine.network.validate(plant('g657a2-drop-1', 300.5), registry)).length, 1,
    'half a metre over the class is over the class');
});

test('a distribution cable of the same length is not in the class, and does not warn', function () {
  assert.deepStrictEqual(classWarnings(engine.network.validate(plant('g652d-loose-12', 1000), registry)), []);
});

test('a short drop is a drop, and a bundled short drop is two drops down one route', function () {
  assert.deepStrictEqual(classWarnings(engine.network.validate(plant('g657a2-drop-1', 40), registry)), []);
  // `bundles` is how many whole cables run the route: two 1-fibre drop cables sharing it are two
  // customer drops, not one span bundled out of drop cable. Design refuses a bundle only when it
  // was the ladder's answer to a fibre count it could not carry; a drawn plant that says two
  // cables is saying two drops, so the length is the one thing this rule can read here.
  const bundled = plant('g657a2-drop-1', 40);
  bundled.spans[0].bundles = 2;
  const result = engine.network.validate(bundled, registry);
  assert.strictEqual(result.ok, true, result.errors.join('; '));
  assert.deepStrictEqual(classWarnings(result), []);
});

test('an unknown cable model is the unknown-model error, not a class warning by a second name', function () {
  const result = engine.network.validate(plant('no-such-cable', 1000), registry);
  assert.ok(result.errors.some(function (e) { return e.indexOf('unknown cable model "no-such-cable"') !== -1; }),
    JSON.stringify(result.errors));
  assert.deepStrictEqual(classWarnings(result), []);
});

test('the 300 m figure has one definition, exported where the design path already reads it', function () {
  // engine/cable-class.ts is the source; design.js re-exports the name its tests and builders use.
  assert.strictEqual(engine.design.DROP_CABLE_MAX_M, 300);
});

done();
