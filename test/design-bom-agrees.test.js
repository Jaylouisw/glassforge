'use strict';
// The design's purchase quote and the BOM of the plant it hands back are one calculation.
//
// `design.bomOf` used to price its own per-model totals - `cableToBuy` on a route rounded to a
// tenth of a metre - while `/bom` and the print page price the same plant span by span through
// `length.billOfMaterials`. Two arithmetics for one purchase order disagree at the margins:
// measured on `main` before this change, the 4 x 4 grid below answered `metrics.designM` **1028.4**
// where the BOM of its own plant answered **1028.3**, and a 40-house estate 2526.4 against 2526.27.
// A caller reads the design length before applying the design and orders the BOM afterwards, so the
// two numbers have to be one number - and a tenth of a metre is enough to buy a second drum when
// the total lands on a boundary.
//
// The test is an equality, not a literal: any arithmetic the BOM grows (splice and closure reserves,
// #157) is the design's arithmetic too, because the design no longer has its own.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const HEAD = { lat: 51.499, lon: -0.1006, name: 'PoP' };

function grid(n, step) {
  const points = [];
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      points.push({ label: 'H' + i + '-' + j, lat: 51.5 + i * step, lon: -0.1 + j * step });
    }
  }
  return points;
}

function bomOfPlant(plant, overlengthPct) {
  const opts = overlengthPct === undefined ? {} : { overlengthPct: overlengthPct };
  const bom = engine.length.billOfMaterials(plant, registry, opts);
  const sum = function (pick) {
    return Math.round(bom.byCable.reduce(function (n, row) { return n + pick(row); }, 0) * 100) / 100;
  };
  return { bom: bom, designM: sum(function (r) { return r.designM; }), drums: sum(function (r) { return r.drums; }) };
}

test('the design length is the BOM length of the plant the design returns', function () {
  // Four estates with different cable mixes: a 3 x 3 (one feeder, drops), the 4 x 4 whose two
  // answers disagreed before this change, a 5 x 5 and a 6 x 6. Every one is exact, not close.
  [[3, 0.0004], [4, 0.0005], [5, 0.0006], [6, 0.0004]].forEach(function (shape) {
    const out = engine.design.synthesise(grid(shape[0], shape[1]), { headEnd: HEAD }, registry);
    const project = bomOfPlant(out.plant);
    assert.strictEqual(out.best.metrics.designM, project.designM,
      shape[0] + ' x ' + shape[0] + ': design quotes ' + out.best.metrics.designM +
      ' m, the BOM of its plant quotes ' + project.designM + ' m');
    assert.strictEqual(out.best.metrics.drums, project.drums,
      shape[0] + ' x ' + shape[0] + ': design quotes ' + out.best.metrics.drums +
      ' drum(s), the BOM of its plant buys ' + project.drums);
  });
});

test('the overlength knob reaches both surfaces together', function () {
  // 8 houses, one 1:8 site. The 3% total is the cable route x 1.03 with every span at 1 m or more;
  // the 10% total is the same route x 1.10. The two must move together: a design quoted at 10% and a
  // BOM at the 3% default is the drum-short order issue #98 records, and this test fails if the
  // design ever quotes a percentage the BOM will not repeat.
  const demand = grid(3, 0.0004);
  const at3 = engine.design.synthesise(demand, { headEnd: HEAD }, registry);
  const at10 = engine.design.synthesise(demand, { headEnd: HEAD, overlengthPct: 10 }, registry);
  close(at10.best.metrics.designM, bomOfPlant(at10.plant, 10).designM, 0.001,
    'the design at 10% and the BOM at 10%');
  assert.ok(at10.best.metrics.designM > at3.best.metrics.designM,
    '10% overlength buys more cable than 3%: ' + at10.best.metrics.designM + ' vs ' + at3.best.metrics.designM);
  // The 3% default is the BOM's default too, so an absent knob is the same request on both sides.
  assert.strictEqual(at3.best.metrics.designM, bomOfPlant(at3.plant).designM,
    'an absent overlengthPct is the BOM default on both surfaces');
});

test('every candidate is priced by the BOM, not only the winner', function () {
  // The runner-up is quoted in the candidate table, so its numbers have to hold the same way. Its
  // plant is the one the API hands back under `includeAllPlants`.
  const out = engine.design.synthesise(grid(4, 0.0004), { headEnd: HEAD, includeAllPlants: true }, registry);
  assert.ok(out.candidates.length > 1, 'the technology search has more than one candidate');
  out.candidates.forEach(function (candidate) {
    assert.ok(candidate.plant, candidate.label + ' is returned with its plant');
    const project = bomOfPlant(candidate.plant);
    assert.strictEqual(candidate.metrics.designM, project.designM, candidate.label + ': design length');
    assert.strictEqual(candidate.metrics.drums, project.drums, candidate.label + ': drums');
  });
});

test('the design BOM rows are the BOM rows: same models, same reels, drums on the total', function () {
  const out = engine.design.synthesise(grid(5, 0.0004), { headEnd: HEAD }, registry);
  const project = bomOfPlant(out.plant);
  // `best` is the reduced copy the API publishes; the winning candidate is the one carrying the
  // plant the run returns, and that is where `bom` lives.
  const winner = out.candidates.filter(function (c) { return c.plant === out.plant; })[0];
  assert.ok(winner && winner.bom, 'the winning candidate carries its BOM');
  const designed = winner.bom.lines;
  assert.deepStrictEqual(designed.map(function (l) { return l.model; }),
    project.bom.byCable.map(function (r) { return r.model; }), 'the models bought');
  designed.forEach(function (line) {
    const row = project.bom.byCable.filter(function (r) { return r.model === line.model; })[0];
    assert.strictEqual(line.designM, row.designM, line.model + ' design length');
    assert.strictEqual(line.drumM, row.drumM, line.model + ' drum');
    assert.strictEqual(line.drums, row.drums, line.model + ' drums');
    assert.strictEqual(line.drums, Math.ceil(line.designM / line.drumM),
      line.model + ': ' + line.designM + ' m on a ' + line.drumM + ' m drum is ' + line.drums);
  });
});

done();
