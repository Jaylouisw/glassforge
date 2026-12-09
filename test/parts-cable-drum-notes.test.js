'use strict';
// A drum length is a property of the CABLE, and the BOM rounds once per cable model on the
// aggregated design length (docs/SPEC.md, invariant 4). `drumM` therefore decides how many reels
// go on the order and how many joints the crew makes, which makes it the one cable figure that
// must have an owner in `notes` - docs/PARTS.md asks every figure to say what kind it is.
//
// The five rungs engine/design.js's DEFAULT_LADDER names (144, 96, 48, 24, 12) carried
// `drumM: 2000` with nothing in their notes saying where the number came from, while the family's
// 36, 60, 72, 216 and 288 rows each said so - "2000 m is a typical putup for stranded loose tube,
// not a standard". That is the same defect test/parts-ribbon-288-drum.test.js fixed on one row:
// the ladder is where every auto-design's reels are counted, so the rungs nobody explained were
// the five rows that mattered most. Their sourceUrl is ITU-T G.652, a fibre recommendation that
// publishes no cable, no jacket and no reel at all, so 2,000 m is a purchasing decision the note
// has to name as one rather than a figure the citation covers.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const length = engine.length;

const DRUM_WORD = /drum|reel|put-?up|spool/i;

test('every cable row that states a drum says in notes what that drum is', function () {
  const silent = [];
  for (const part of registry.byKind.cable.values()) {
    if (typeof part.drumM !== 'number') continue; // no drum: the engine's own drumM option applies
    if (!DRUM_WORD.test(part.notes || '')) silent.push(part.model + ' (' + part.drumM + ' m)');
  }
  assert.deepStrictEqual(silent, [], 'cable rows whose drumM no note explains');
});

test('every model the default ladder names is a cable row with a stated drum', function () {
  assert.ok(design.DEFAULT_LADDER.length > 0);
  for (const model of design.DEFAULT_LADDER) {
    assert.ok(registry.has('cable', model), 'DEFAULT_LADDER names a cable the catalogue holds: ' + model);
    const part = registry.get('cable', model);
    assert.strictEqual(typeof part.drumM, 'number', model + ' states its own drum, not the engine default');
    assert.ok(part.drumM > 0, model + ' drumM: ' + part.drumM);
    assert.ok(DRUM_WORD.test(part.notes || ''), model + ' notes name the drum figure');
  }
});

test('the stated drum is what the BOM bills: 2,500 m of a 2 km rung buys two reels', function () {
  // 2,500 m x 1.03 overlength = 2,575 m for the model; one 2,000 m drum cannot cover it, so two
  // reels (4,000 m bought). A 1,500 m span (1,545 m designed) stays inside one drum.
  function bomFor(lengthM) {
    const plant = {
      name: 'Drum rung',
      nodes: [
        { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' },
        { id: 'nap1', type: 'closure', model: 'nap-8', name: 'NAP' }
      ],
      spans: [{ id: 's1', from: 'olt1', to: 'nap1', cable: 'g652d-loose-12', lengthM: lengthM }]
    };
    return length.billOfMaterials(plant, registry).byCable.filter(function (r) {
      return r.model === 'g652d-loose-12';
    })[0];
  }
  const short = bomFor(1500);
  assert.strictEqual(short.drumM, 2000, 'the drum comes from the part');
  assert.strictEqual(short.designM, 1545, '1500 x 1.03 = 1545 m designed');
  assert.strictEqual(short.drums, 1, 'one drum covers 1545 m');
  assert.strictEqual(short.purchaseM, 2000, 'purchase is one whole drum');

  const long = bomFor(2500);
  assert.strictEqual(long.designM, 2575, '2500 x 1.03 = 2575 m designed');
  assert.strictEqual(long.drums, 2, '2575 m needs two 2000 m reels');
  assert.strictEqual(long.purchaseM, 4000, 'purchase is two whole drums');
});

done();
