"use strict";
// The universal (indoor/outdoor) family stopped at 72, so a 73-96 strand building entry was two
// g657a2-universal-72 and a 97-144 strand entry was two 72s as well - one sheath too many in a duct,
// and for 73 live strands 144 fibres bought. These are Belden's 96F GCRIF96 and 144F GCRUF44, the
// family's own members, and the suite drives the sizing, the tie-break and the design cost rather
// than restating the note.
const { test, assert, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const design = engine.design;
const budget = engine.budget;
const fiber = engine.fiber;

const T_72 = ["g657a2-universal-72", "g657a2-universal-48", "g657a2-universal-36", "g657a2-universal-24", "g657a2-universal-12"];
const T_96 = ["g657a2-universal-96"].concat(T_72);
const T_BOTH = ["g657a2-universal-144", "g657a2-universal-96"].concat(T_72);

function estate(count, cols) {
  const points = [];
  for (let i = 0; i < count; i++) {
    points.push({ lat: 51.5 + Math.floor(i / cols) * 0.00014, lon: -0.1 + (i % cols) * 0.00021 });
  }
  return points;
}
function runHouses(count, ladder) {
  return design.synthesise(estate(count, 8), {
    headEnd: { lat: 51.4998, lon: -0.1002 }, technology: "active", ladder: ladder
  }, registry);
}
function bundled(out) {
  return out.plant.spans.filter(function (s) { return (s.bundles || 1) > 1; }).length;
}

test("the two rows are the family's 96F and 144F cables, not a scaled third", function () {
  // Belden GCRIF96 rev 0.81: 96F OS2 G.657.A2, 8 tubes x 12, 12.9 mm LSZH jacket, 163 kg/km,
  // 258/194 mm bend, 6000/2000 N, Eca, no putup. Belden GCRUF44: 144F, 12 gel-free tubes x 12,
  // 15.6 mm, 252 kg/km, 312/234 mm, Eca, no putup either.
  const p96 = registry.get("cable", "g657a2-universal-96");
  assert.strictEqual(p96.fiberCount, 96, "96 fibres");
  assert.strictEqual(p96.fibersPerTube, 12, "twelve a tube");
  assert.strictEqual(fiber.tubeCount(96, p96), 8, "96 / 12 = 8 tubes");
  assert.strictEqual(p96.construction, "loose-tube", "multi loose tube");
  assert.deepStrictEqual(p96.use, ["distribution", "indoor"], "both sides of the wall");
  assert.strictEqual(p96.use.indexOf("drop"), -1, "not a drop cable");
  assert.strictEqual(p96.drumM, undefined, "the sheet prints no putup, so the row states none");
  assert.ok(/GCRIF96/.test(p96.sourceUrl), "cites its own sheet: " + p96.sourceUrl);

  const p144 = registry.get("cable", "g657a2-universal-144");
  assert.strictEqual(p144.fiberCount, 144, "144 fibres");
  assert.strictEqual(fiber.tubeCount(144, p144), 12, "144 / 12 = 12 tubes");
  assert.strictEqual(p144.drumM, undefined, "no putup on the sheet either");
  assert.ok(/GCRUF44/.test(p144.sourceUrl), "Belden truncates the count to ...44: " + p144.sourceUrl);

  ["g657a2-universal-96", "g657a2-universal-144"].forEach(function (model) {
    const part = registry.get("cable", model);
    assert.deepStrictEqual(part.attenuationDbPerKm, { "1270": 0.47, "1310": 0.35, "1330": 0.40, "1490": 0.22, "1550": 0.21 },
      model + ": catalogue typical installed, maxima 0.40/0.30/0.30 on the sheet");
    const check = engine.parts.validateSpec(part);
    assert.ok(check.ok, model + " validates: " + check.errors.join("; "));
  });
});

test("a 73-96 strand entry is ONE cable, and 97-144 is one 144", function () {
  // cableForSpan answers the SMALLEST cable that fits; above it, bundles = ceil(fibres / fiberCount).
  assert.strictEqual(design.cableForSpan(72, 200, T_96, registry).model, "g657a2-universal-72",
    "72 strands stay on the 72");
  assert.strictEqual(design.cableForSpan(73, 200, T_96, registry).model, "g657a2-universal-96",
    "73 strands do not fit 72, so the 96 answers");
  assert.strictEqual(design.cableForSpan(96, 200, T_96, registry).model, "g657a2-universal-96",
    "96 strands are exactly the rung");
  // Without the 96 the same span is two 72s: 144 fibres for 73 live.
  const old73 = design.cableForSpan(73, 200, T_72, registry);
  assert.strictEqual(old73.model, "g657a2-universal-72", "the old answer for 73 strands");
  assert.strictEqual(Math.max(1, Math.ceil(73 / old73.fiberCount)), 2, "two 72s = 144 fibres");
  // 97 strands: the 96 bundles twice (192) unless the 144 is named, which fits once.
  const only96 = design.cableForSpan(97, 200, T_96, registry);
  assert.strictEqual(Math.max(1, Math.ceil(97 / only96.fiberCount)), 2,
    "97 strands on the 96 rung alone are two 96s");
  assert.strictEqual(design.cableForSpan(97, 200, T_BOTH, registry).model, "g657a2-universal-144",
    "with the 144 present, 97 strands are one 144");
  assert.strictEqual(design.cableForSpan(144, 200, T_BOTH, registry).model, "g657a2-universal-144",
    "144 strands are exactly the rung");
  const over = design.cableForSpan(145, 200, T_BOTH, registry);
  assert.strictEqual(Math.max(1, Math.ceil(145 / over.fiberCount)), 2,
    "145 strands still resolve on the 144 and are bundled two up (288 fibres)");
});

test("naming a same-count outdoor tube beside either row hands the span to g652d-", function () {
  // cableFor breaks ties on model id, and g652d- sorts before g657a2-: a ladder that names both buys
  // the outdoor loose tube with no reaction-to-fire class for every entry span.
  assert.strictEqual(design.cableForSpan(90, 200, ["g652d-loose-96", "g657a2-universal-96"], registry).model,
    "g652d-loose-96", "the tie at 96 drops the fire rating");
  assert.strictEqual(design.cableForSpan(120, 200, ["g652d-loose-144", "g657a2-universal-144"], registry).model,
    "g652d-loose-144", "the tie at 144 does too");
  assert.strictEqual(design.cableForSpan(120, 200, ["g657a2-indoor-72", "g657a2-universal-96"], registry).model,
    "g657a2-universal-96", "indoor stops at 72, so 120 strands are the universal rung");
});

test("the rows budget at the catalogue windows: 300 m is 0.066 dB down, 0.105 dB up", function () {
  // 300 m x 0.22 dB/km = 0.066 dB at 1490; 300 m x 0.35 = 0.105 dB at 1310.
  ["g657a2-universal-96", "g657a2-universal-144"].forEach(function (model) {
    const down = budget.opticalBudget({
      direction: "down", wavelength: "1490", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
      spans: [{ cable: model, lengthM: 300 }], splices: 0
    }, registry);
    assert.strictEqual(down.odnLossDb, 0.066, model + " at 1490 nm");
    const up = budget.opticalBudget({
      direction: "up", wavelength: "1310", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
      spans: [{ cable: model, lengthM: 300 }], splices: 0
    }, registry);
    assert.strictEqual(up.odnLossDb, 0.105, model + " at 1310 nm");
  });
});

test("sixty flats: one sheath per trunk instead of two, and 897.6 fewer fibre-metres", function () {
  // Measured on this engine: 60 flats, 8-column grid, active over a shared tree, straight-line x 1.2,
  // 3% overlength. The 72-only ladder bills 27,210.0 fibre-metres and 1,195.9 m of cable with 3
  // bundled spans; naming the 96 and 144 bills 26,312.4 and 1,127.1 m with none. (Before the
  // coordinate tie-break behind gh#479 the same estate was 31,386.0 -> 29,653.2 with 5 bundled spans;
  // the one-sheath move and the "no span bundled" claim are the same.)
  const before = runHouses(60, T_72);
  const after = runHouses(60, T_BOTH);
  assert.strictEqual(before.best.metrics.fibreMetres, 27210.0, "before: coarse rungs only");
  assert.strictEqual(after.best.metrics.fibreMetres, 26312.4, "after: 27,210.0 - 897.6");
  assert.strictEqual(before.best.metrics.cableM, 1195.9, "before cable metres");
  assert.strictEqual(after.best.metrics.cableM, 1127.1, "after: one sheath where there were two");
  assert.ok(bundled(before) > 0, "the old ladder pulled parallel 72s");
  assert.strictEqual(bundled(after), 0, "no span is bundled once 96 and 144 are named");
});

test("eighty flats over-buys 465.6 fibre-metres: the rung pays up to 192 strands, not every plant", function () {
  // 160 strands: 3 x 72 = 216 fibres before, 2 x 144 = 288 after. Cable metres still fall by 124.9
  // and bundled spans from 6 to 1, but the fibre-metres objective the design ranks on rises by 465.6.
  // Pinned so nobody "fixes" the ranking by hiding the trade. (Before the coordinate tie-break behind
  // gh#479 the estate was 45,452.4 -> 45,918.0, the same +465.6 on a different plant.)
  const before = runHouses(80, T_72);
  const after = runHouses(80, T_BOTH);
  assert.strictEqual(before.best.metrics.fibreMetres, 41276.4, "before at 160 strands");
  assert.strictEqual(after.best.metrics.fibreMetres, 41742.0, "after: 41,276.4 + 465.6");
  assert.strictEqual(before.best.metrics.cableM, 1654.0, "before cable metres");
  assert.strictEqual(after.best.metrics.cableM, 1529.1, "after cable metres");
});

done();
