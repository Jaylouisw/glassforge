'use strict';
// A 0 m project span is no measured length to the validator, the BOM and the project page, so the
// project budget must refuse it too - not price it at 0 dB of fibre and answer a verdict.
//
// `network.measuredLengthProblem` calls an absent, `null` or **zero** length "no measured length":
// a span that covers no ground cannot be priced. `network.validate`, `length.billOfMaterials` and
// the `/bom` pre-scan all give that sentence for a 0 m span. The project reader did not: it built
// a design from the traced path and `budget.computeOdn` accepts `lengthM >= 0`, so `/budget` priced
// 0 m of fibre and returned a verdict row. Measured on main at b5849c8, one OLT -> ONT and one span
// `{ cable: g652d-loose-12, lengthM: 0 }`:
//
//   project.check / GET /bom          span "s1" has no measured length - measure the route in metres
//   POST /api/projects/<id>/budget    200 {"budgets":[{... "result":{..., "odnLossDb":0.6,
//                                         "verdict":"fail", ...}}]}          <- a verdict on 0 m
//
// The row error is what a planner reads to sign a plant off, so it has to be the refusal the rest
// of the engine gives, not a verdict on a route nobody measured. `POST /api/design/budget` is a
// different reader: its `lengthM` is a design figure, and a 0 m design span may be a measured zero,
// so `computeOdn` keeps accepting it - the change is the project reader's alone.
//
// The literal below is `measuredLengthProblem`'s sentence, the one place the wording lives, and the
// cross-reader assertions make the budget, the validator and the BOM agree on it instead of each
// quoting a memory of it. test/span-refusal-shows-value.test.js pins the same wording at the write
// gate, so a reword has to be a deliberate change to all of them.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const SENTENCE = 'span "s1" has no measured length - measure the route in metres';

/** OLT -> ONT, with exactly one span whose length is under test. */
function plant(lengthM) {
  const span = { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12' };
  if (lengthM !== undefined) span.lengthM = lengthM;
  return {
    name: 'Zero length',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-b-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5005, lon: -0.1 }
    ],
    spans: [span]
  };
}

test('a 0 m span is the missing-length fault to the budget, not a priced verdict', function () {
  const rows = engine.network.allOntBudgets(plant(0), registry, {});
  assert.strictEqual(rows.length, 1, JSON.stringify(rows).slice(0, 300));
  assert.strictEqual(rows[0].error, SENTENCE);
  // A row carries `result` or `error`, never both: a verdict beside the refusal would be the
  // optimistic answer the issue is about (0.6 dB of ODN loss with zero metres of cable).
  assert.strictEqual(rows[0].result, undefined,
    'the budget returned a verdict on 0 m of fibre: ' + String(JSON.stringify(rows[0].result)).slice(0, 200));
});

test('the same file gives the same sentence to the validator and the bill of materials', function () {
  // One fault, one name, one sentence across the three readers a planner sees.
  const check = engine.network.validate(plant(0), registry);
  assert.deepStrictEqual(check.errors, [SENTENCE]);
  let threw = null;
  try { engine.length.billOfMaterials(plant(0), registry, {}); } catch (err) { threw = err; }
  assert.ok(threw, 'the bill of materials priced a 0 m span');
  assert.strictEqual(threw.message, SENTENCE);
});

test('an absent length already refuses, and the zero takes the identical path', function () {
  // The issue notes the hole is the zero, not the unmeasured span in general: absent was refused.
  // Pinned here so a future change to the pre-scan cannot quietly let one spelling through.
  for (const lengthM of [undefined, null, 0]) {
    const rows = engine.network.allOntBudgets(plant(lengthM), registry, {});
    assert.strictEqual(rows[0].error, SENTENCE, 'lengthM=' + String(lengthM));
  }
});

test('an active plant refuses a 0 m span in the same sentence', function () {
  // The scan runs before the root picks PON or active, so a headend root does not get a priced link
  // either. `validate` calls a 0 m span "no measured length" under either technology; the budget now
  // says the same instead of handing the optic pair a span that covers no ground.
  const HEAD = 'qsfp28-100g-lr4-10km';
  const active = {
    name: 'Active zero',
    nodes: [
      { id: 'root', type: 'headend', model: HEAD, name: 'A' },
      { id: 'o1', type: 'ont', model: HEAD, name: 'B' }
    ],
    spans: [{ id: 's1', from: 'root', to: 'o1', cable: 'g652d-loose-12', lengthM: 0, strands: [1] }]
  };
  const rows = engine.network.allOntBudgets(active, registry, {});
  assert.strictEqual(rows[0].error, SENTENCE);
  assert.strictEqual(rows[0].result, undefined);
});

test('a span wrong twice still names its cable first, the order the BOM and validator use', function () {
  // `billOfMaterials` looks the cable up before it reads the length, so a span with both a typo in
  // its cable and a 0 m length is answered as the cable fault - the one a reader can act on. The
  // budget's scan mirrors that order rather than jumping to the length, or one file would be
  // described two ways depending on which reader asked.
  const broken = { id: 's1', from: 'n1', to: 'n2', cable: 'nope', lengthM: 0 };
  const candidate = plant(0);
  candidate.spans = [broken];
  const rows = engine.network.allOntBudgets(candidate, registry, {});
  assert.ok(rows[0].error.indexOf('unknown cable model "nope"') !== -1, rows[0].error);
  assert.strictEqual(rows[0].error.indexOf('no measured length'), -1, rows[0].error);
  // The validator lists both faults, the cable one first: the budget's single sentence is its head.
  assert.ok(engine.network.validate(candidate, registry).errors[0].indexOf('unknown cable model "nope"') !== -1);
});

test('the design endpoint still prices a 0 m span - that input is a design, not a project route', function () {
  // `POST /api/design/budget` sends a design, not a project file, and a 0 m design span may be a
  // measured zero. computeOdn's `lengthM >= 0` is left alone on purpose: the project reader is the
  // one that must refuse, or the two endpoints would answer one figure two ways.
  const design = {
    direction: 'down',
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 0 }],
    splices: 0,
    connectors: 2,
    olt: { model: 'gpon-b-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    splitters: []
  };
  const result = engine.budget.opticalBudget(design, registry);
  assert.strictEqual(result.fibreLengthM, 0);
  // 0 m of g652d at 0.22 dB/km is 0 dB, and the two connectors are 0.30 dB each: ODN 0.6 dB.
  assert.strictEqual(result.odnLossDb, 0.6);
});

done();
