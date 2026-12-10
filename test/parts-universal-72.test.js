"use strict";
// The universal (indoor/outdoor) family shipped at 12, 24, 36 and 48 fibres and stopped there, so a
// 49-72 strand building entry that is both inside and outside the wall had no row of its own: cableFor
// answers with the largest rung when nothing fits, and g657a2-universal-48 then becomes TWO cables of
// 48 - 96 fibres bought for as few as 49 live. This is the 72-fibre rung of Belden's GUMTF family, and
// the suite is the driven evidence for its note rather than a second reading of the prose.
const { test, assert, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const design = engine.design;
const length = engine.length;
const budget = engine.budget;
const fiber = engine.fiber;

const UNIVERSAL = ["g657a2-universal-72", "g657a2-universal-48", "g657a2-universal-36", "g657a2-universal-24", "g657a2-universal-12"];
const TO_48 = ["g657a2-universal-48", "g657a2-universal-36", "g657a2-universal-24", "g657a2-universal-12"];

test("the universal 72 F row is six subunits of twelve, rated for both sides of the wall", function () {
  // Belden GUMTF72 technical data sheet, revision 0.55: 72 fibres OS2 G.657.A2, 6 active subunits x 12,
  // 0.9 mm LSZH buffer, LSZH jacket, waterblocking aramid yarns in every subunit, GRP central member,
  // 20.9 mm jacket, 384 kg/km, 2700 N / 900 N, bend radius 418 mm / 209 mm, maxima 0.40 / 0.30 / 0.30
  // dB/km at 1310 / 1550 / 1625 nm. The row charges the catalogue typical installed 0.35 / 0.22 / 0.21
  // with 1490 interpolated, exactly as its 12-48 siblings do.
  const part = registry.get("cable", "g657a2-universal-72");
  assert.strictEqual(part.fiberCount, 72, "fibre count");
  assert.strictEqual(part.fibersPerTube, 12, "six subunits of twelve");
  assert.strictEqual(fiber.tubeCount(72, part), 6, "72 fibres / 12 a subunit = 6 subunits");
  assert.strictEqual(part.construction, "tight-buffer", "construction");
  assert.strictEqual(part.fiberStandard, "G.657.A2", "fibre standard");
  assert.strictEqual(part.vendor, "belden", "vendor");
  assert.deepStrictEqual(part.use, ["distribution", "indoor"], "both sides of the wall");
  assert.strictEqual(part.use.indexOf("drop"), -1, "not a drop cable: isDropCable stays false");
  assert.deepStrictEqual(part.attenuationDbPerKm, { "1270": 0.47, "1310": 0.35, "1330": 0.40, "1490": 0.22, "1550": 0.21 },
    "typical installed row, same as its 12-48 siblings");
  assert.strictEqual(part.drumM, 650, "the family 650 m putup for the 36/48/72 counts");
  assert.ok(/GUMTF72/.test(part.sourceUrl), "cites its own Belden sheet: " + part.sourceUrl);
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, "validates: " + check.errors.join("; "));
});

test("a 49-72 strand entry is ONE cable, not two 48s", function () {
  // cableFor answers the largest rung when nothing fits, and the builder sets
  // bundles = ceil(fibres / fiberCount). Before this row a 60-strand trunk was 2 x 48 = 96 fibres.
  assert.strictEqual(design.cableForSpan(48, 200, UNIVERSAL, registry).model, "g657a2-universal-48",
    "48 strands stay on the smallest rung that carries them");
  assert.strictEqual(design.cableForSpan(49, 200, UNIVERSAL, registry).model, "g657a2-universal-72",
    "49 strands do not fit 48, so the 72 answers");
  assert.strictEqual(design.cableForSpan(72, 200, UNIVERSAL, registry).model, "g657a2-universal-72",
    "72 strands are exactly the rung");
  // Without the row the same spans are answered by the 48, which the builder then bundles.
  const before = design.cableForSpan(60, 200, TO_48, registry);
  assert.strictEqual(before.model, "g657a2-universal-48", "the old answer for 60 strands");
  assert.strictEqual(Math.max(1, Math.ceil(60 / before.fiberCount)), 2, "two cables of 48 = 96 fibres for 60 live");
  const after = design.cableForSpan(60, 200, UNIVERSAL, registry);
  assert.strictEqual(after.model, "g657a2-universal-72", "the new answer for 60 strands");
  assert.strictEqual(Math.max(1, Math.ceil(60 / after.fiberCount)), 1, "one cable, 72 fibres");
  // Above 72 the row is a rung, not a universal answer: 73 strands take two 72s.
  const over = design.cableForSpan(73, 200, UNIVERSAL, registry);
  assert.strictEqual(over.model, "g657a2-universal-72", "73 strands still resolve on the 72");
  assert.strictEqual(Math.max(1, Math.ceil(73 / over.fiberCount)), 2, "and are bundled two up");
});

test("naming it beside a same-count cable hands the span to the id that sorts first", function () {
  // cableFor breaks ties on model id. g652d- sorts before g657a2-, and g657a2-indoor- sorts before
  // g657a2-universal-, so a ladder naming both rows at 72 buys an outdoor-only loose tube or the
  // indoor-only cable for every entry span. The notes say so; this pins it at this size.
  assert.strictEqual(design.cableForSpan(60, 200, ["g652d-loose-72", "g657a2-universal-72"], registry).model,
    "g652d-loose-72", "the outdoor loose tube wins the tie and drops the fire rating");
  assert.strictEqual(design.cableForSpan(60, 200, ["g657a2-indoor-72", "g657a2-universal-72"], registry).model,
    "g657a2-indoor-72", "the indoor-only cable wins the tie and drops the water rating");
});

test("the row budgets at the catalogue windows, and 1625 nm is refused by name", function () {
  // Downstream 1490 nm: 300 m x 0.22 dB/km = 0.066 dB. Upstream 1310 nm: 300 m x 0.35 = 0.105 dB.
  const down = budget.opticalBudget({
    direction: "down", wavelength: "1490", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
    spans: [{ cable: "g657a2-universal-72", lengthM: 300 }], splices: 0
  }, registry);
  assert.strictEqual(down.odnLossDb, 0.066, "1490 nm fibre loss on the row");
  const up = budget.opticalBudget({
    direction: "up", wavelength: "1310", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
    spans: [{ cable: "g657a2-universal-72", lengthM: 300 }], splices: 0
  }, registry);
  assert.strictEqual(up.odnLossDb, 0.105, "1310 nm fibre loss on the row");
  assert.throws(function () {
    budget.opticalBudget({
      direction: "down", wavelength: "1625", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
      spans: [{ cable: "g657a2-universal-72", lengthM: 300 }], splices: 0
    }, registry);
  }, /unknown wavelength "1625"/, "1625 nm is refused by name, not defaulted");
});

test("a 300 m entry bills the 650 m reel, not the 2,000 m engine default", function () {
  // 300 m x 1.03 overlength = 309 m of design length; ceil(309 / 650) = 1 drum; 650 - 309 = 341 m spare.
  const row = length.cableToBuy({ routeM: 300, overlengthPct: 3, splices: 0, closures: 0, drumM: 650 });
  assert.strictEqual(row.designM, 309, "300 m + 3%");
  assert.strictEqual(row.drums, 1, "one reel");
  assert.strictEqual(row.purchaseM, 650, "650 m bought");
  assert.strictEqual(row.purchaseM - row.designM, 341, "spare on the reel");
});

test("a 60-strand active-tree trunk is one 72, and the BOM is 1,999.2 fibre-metres lighter", function () {
  // Thirty flats in one block, active over a shared tree, straight-line routing, a universal ladder.
  // The trunk carries 60 strands over 83.3 m. Before this row: 2 x g657a2-universal-48 = 96 fibres,
  // 83.3 x 96 = 7,996.8 fibre-metres on that span. With it: 1 x 72, 83.3 x 72 = 5,997.6, so the
  // estate is 1,999.2 lighter either way. (Before the coordinate tie-break behind gh#479 it branched
  // differently - 15,076.8 -> 13,077.6 - but the trunk and the 1,999.2 did not move.)
  const demand = [];
  for (let i = 0; i < 30; i++) {
    demand.push({ label: "Flat " + (i + 1), lat: 51.5 + Math.floor(i / 6) * 0.00012, lon: -0.1 + (i % 6) * 0.00012 });
  }
  const headEnd = { lat: 51.4995, lon: -0.1006, name: "PoP" };
  const before = design.synthesise(demand, { headEnd: headEnd, technology: "active", ladder: TO_48 }, registry);
  const after = design.synthesise(demand, { headEnd: headEnd, technology: "active", ladder: UNIVERSAL }, registry);
  assert.strictEqual(before.best.metrics.fibreMetres, 13276.8, "before: 30 flats on 2 x 48 trunks");
  assert.strictEqual(after.best.metrics.fibreMetres, 11277.6, "after: 13,276.8 - 1,999.2");
  const trunkAfter = after.plant.spans.filter(function (s) { return s.bundles === 1 && s.cable === "g657a2-universal-72"; });
  assert.strictEqual(trunkAfter.length, 1, "exactly one span is bought as a 72");
  assert.strictEqual(trunkAfter[0].lengthM, 83.3, "the trunk is 83.3 m");
  const trunkBefore = before.plant.spans.filter(function (s) { return s.cable === "g657a2-universal-48" && s.bundles === 2; });
  assert.strictEqual(trunkBefore.length, 1, "before, the same trunk was two 48s");
  assert.strictEqual(trunkBefore[0].lengthM, 83.3, "over the same 83.3 m");
});

done();
