"use strict";
// The microduct ladder stopped at 24 fibres: atlas-lite-airblown-12 and -24 were the only blown
// rows, so a duct plant whose trunk carries more than 24 strands was billed as parallel 24s (a
// "parallel cables" warning on a cable that a real product carries in one sheath), and a caller who
// stocks a blown ladder had no rung to add. The Mainframe blown micro-cable sheet publishes 48F and 96F
// over the same 8-12 mm microduct: 12-fibre loose tubes (4 tubes plus 2 fillers for 48F, 8 tubes for
// 96F), a 4 km standard reel, and maximum ATTENUATION AFTER CABLING of 0.36 dB/km at 1310 nm and
// 0.22 dB/km at 1550 nm. The sheet publishes no 1490 nm figure, so 1490 is the straight line
// between the two maxima: 0.22 + (0.36 - 0.22) x (1550 - 1490) / (1550 - 1310) = 0.22 + 0.035 =
// 0.255, rounded UP to 0.26 so a PON downstream budget errs high by 0.005 dB/km rather than low.
const { test, assert, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const BLOWN_12 = "atlas-lite-airblown-12";
const BLOWN_24 = "atlas-lite-airblown-24";
const MAINFRAME_48 = "mainframe-blown-48";
const MAINFRAME_96 = "mainframe-blown-96";

test("the blown family carries 48F and 96F on a 4 km reel, 12-fibre tubes", function () {
  const fortyEight = registry.get("cable", MAINFRAME_48);
  const ninetySix = registry.get("cable", MAINFRAME_96);
  assert.strictEqual(fortyEight.fiberCount, 48);
  assert.strictEqual(ninetySix.fiberCount, 96);
  // 4 loose tubes plus 2 fillers (48F) and 8 loose tubes (96F), 12 fibres in every tube.
  assert.strictEqual(fortyEight.fibersPerTube, 12, "12-fibre tube: " + fortyEight.fibersPerTube);
  assert.strictEqual(ninetySix.fibersPerTube, 12, "12-fibre tube: " + ninetySix.fibersPerTube);
  assert.strictEqual(fortyEight.construction, "loose-tube");
  assert.strictEqual(ninetySix.construction, "loose-tube");
  assert.strictEqual(fortyEight.fiberStandard, "G.657.A1");
  assert.strictEqual(ninetySix.fiberStandard, "G.657.A1");
  // "Standard reel length: 4 km", both counts.
  assert.strictEqual(fortyEight.drumM, 4000, "a 4 km reel: " + fortyEight.drumM);
  assert.strictEqual(ninetySix.drumM, 4000, "a 4 km reel: " + ninetySix.drumM);
  // Blown into a microduct, not hung and not a drop.
  assert.deepStrictEqual(fortyEight.use, ["feeder", "distribution"]);
  assert.deepStrictEqual(ninetySix.use, ["feeder"]);
  assert.ok(fortyEight.sourceUrl.indexOf("folan.net") !== -1, fortyEight.sourceUrl);
  assert.ok(ninetySix.sourceUrl.indexOf("folan.net") !== -1, ninetySix.sourceUrl);
});

test("the rows carry the after-cabling maxima, and 1490 nm is an interpolation that says so", function () {
  // 0.36 and 0.22 are the after-cable maxima, not typicals (before cable are 0.35/0.21): a blown
  // cable is budgeted worst case here. 1490 is published by neither window.
  for (const model of [MAINFRAME_48, MAINFRAME_96]) {
    assert.deepStrictEqual(registry.get("cable", model).attenuationDbPerKm,
      { "1270": 0.47, "1310": 0.36, "1330": 0.40, "1490": 0.26, "1550": 0.22 }, model);
  }
});

test("a kilometre of the 48F row budgets at the row attenuation, 1490 down and 1310 up", function () {
  const spans = [{ cable: MAINFRAME_48, lengthM: 1000 }];
  const down = engine.budget.opticalBudget({
    olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
    direction: "down", spans: spans, splices: 0, connectors: 0
  }, registry);
  assert.strictEqual(down.odnLossDb, 0.26, "1.0 km x 0.26 dB/km at 1490 nm");
  assert.strictEqual(down.wavelength, "1490");
  const up = engine.budget.opticalBudget({
    olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
    direction: "up", spans: spans, splices: 0, connectors: 0
  }, registry);
  assert.strictEqual(up.odnLossDb, 0.36, "1.0 km x 0.36 dB/km at 1310 nm");
  const overlay = engine.budget.opticalBudget({
    olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
    direction: "down", wavelength: "1550", spans: spans, splices: 0, connectors: 0
  }, registry);
  assert.strictEqual(overlay.odnLossDb, 0.22, "1.0 km x 0.22 dB/km at 1550 nm");
});

/**
 * count houses on a cols-wide grid, 15.6 m x 14.6 m apart, head-end just south-west of it: the same
 * estate shape the ladder-shortfall suite uses, where the minimum spanning tree rooted at the corner
 * makes the first trunk span carry every terminal below it.
 */
function estate(count, cols) {
  const points = [];
  for (let i = 0; i < count; i++) {
    const col = i % cols;
    const row = Math.floor(i / cols);
    points.push({ lat: 51.5 + row * 0.00014, lon: -0.1 + col * 0.00021 });
  }
  return points;
}

function treeOf(result) {
  return result.candidates.filter(function (c) { return c.technology === "active-tree"; })[0];
}

function widestSpan(plant) {
  return plant.spans.slice().sort(function (a, b) {
    return b.strands.length - a.strands.length || (a.id < b.id ? -1 : 1);
  })[0];
}

function parallelWarnings(candidate) {
  return (candidate.warnings || []).filter(function (w) { return w.indexOf("parallel cables") !== -1; });
}

// 22 houses x 2 fibres = 44 live strands on the trunk: above the 24F blown ceiling, inside 48F.
const RUN = { technology: "active", routeFactor: 1, headEnd: { lat: 51.4998, lon: -0.1002 } };

test("the 24F ceiling bills a 44-strand trunk as two 24s and says so", function () {
  const out = engine.design.synthesise(estate(22, 11), Object.assign({}, RUN,
    { ladder: [BLOWN_12, BLOWN_24] }), registry);
  const tree = treeOf(out);
  assert.ok(tree, "the active tree was not offered - the assertion would pass on an empty plant");
  const widest = widestSpan(tree.plant);
  assert.strictEqual(widest.strands.length, 44, "22 houses x 2 fibres = 44 strands: " + widest.strands.length);
  assert.strictEqual(widest.bundles, 2, "two 24s carry 48 fibres: " + widest.bundles);
  assert.strictEqual(widest.cable, BLOWN_24);
  assert.ok(parallelWarnings(tree).length > 0, "the design bought two cables and said nothing");
});

test("the 48F rung makes the same trunk one cable, and the warning goes", function () {
  const out = engine.design.synthesise(estate(22, 11), Object.assign({}, RUN,
    { ladder: [BLOWN_12, BLOWN_24, MAINFRAME_48] }), registry);
  const tree = treeOf(out);
  assert.ok(tree, "the active tree was not offered");
  const widest = widestSpan(tree.plant);
  assert.strictEqual(widest.strands.length, 44, "same estate, same trunk: " + widest.strands.length);
  assert.strictEqual(widest.cable, MAINFRAME_48, "the trunk is bought on the 48F rung: " + widest.cable);
  assert.strictEqual(widest.bundles, 1, "one 48F carries all 44 strands: " + widest.bundles);
  assert.strictEqual(parallelWarnings(tree).length, 0, "a single-cable trunk warned about parallel cables");
});

done();
