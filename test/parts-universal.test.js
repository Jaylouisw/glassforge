"use strict";
// A building entry is one span: street handhole or duct, through the wall, into the entry closure and up
// the shaft. The catalogue stocked both ends of that span and nothing in between - g657a2-indoor-* is a
// CPR Dca riser cable with no water or UV rating (its own note says it must not be pulled between
// buildings), and g652d-loose-* / g652d-armoured-* are outdoor cables with no reaction-to-fire class. So
// a planner drew a 12-24 fibre entry on the wrong side of the wall whichever row was picked, and no
// check said so. These two rows are Belden universal (indoor/outdoor) tight-buffer cable, the indoor
// row sibling, and this suite is the driven evidence for their notes rather than a second reading of the
// prose.
const { test, assert, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const design = engine.design;
const length = engine.length;
const budget = engine.budget;
const fiber = engine.fiber;

test("the universal 12 F row is the indoor sibling, rated for both sides of the wall", function () {
  // Belden GUMTF12 technical data sheet, rev 0.187 (2026-09-26): 12 fibres OS2 G.657.A2, 0.9 mm LSZH
  // tight buffer, LSZH jacket, waterblocking glass yarns, 7.6 mm, 54 kg/km, CPR Dca-s1,d1,a1,
  // maxima 0.40 / 0.30 / 0.30 dB/km at 1310 / 1550 / 1625 nm. The row charges the catalogue typical
  // installed 0.35 / 0.22 / 0.21 with 1490 interpolated, exactly as g657a2-indoor-12 does.
  const part = registry.get("cable", "g657a2-universal-12");
  assert.strictEqual(part.fiberCount, 12, "fibre count");
  assert.strictEqual(part.fibersPerTube, 12, "one tube of twelve");
  assert.strictEqual(part.construction, "tight-buffer", "construction");
  assert.strictEqual(part.fiberStandard, "G.657.A2", "fibre standard");
  assert.strictEqual(part.vendor, "belden", "vendor");
  assert.deepStrictEqual(part.use, ["distribution", "indoor"],
    "rated for a duct run and for the riser it becomes");
  assert.strictEqual(part.use.indexOf("drop"), -1, "not a drop cable: isDropCable stays false");
  assert.deepStrictEqual(part.attenuationDbPerKm, { "1270": 0.47, "1310": 0.35, "1330": 0.40, "1490": 0.22, "1550": 0.21 },
    "typical installed row, same as g657a2-indoor-12");
  assert.strictEqual(part.drumM, 2100, "the smaller of the two published reels");
  assert.ok(/GUMTF12/.test(part.sourceUrl), "cites its own Belden sheet: " + part.sourceUrl);
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, "validates: " + check.errors.join("; "));
});

test("the universal 24 F row is two colour groups of twelve, so a 24-fibre entry addresses T01/T02", function () {
  // Belden GUMTF24 technical data sheet: 24 fibres OS2 G.657.A2, ringmarked second twelve, 9.6 mm,
  // 80 kg/km, CPR Dca-s1,d1,a1, 2500 N installation / 830 N long-term, maxima 0.40 / 0.30 / 0.30.
  const part = registry.get("cable", "g657a2-universal-24");
  assert.strictEqual(part.fiberCount, 24, "fibre count");
  assert.strictEqual(part.fibersPerTube, 12, "two groups of twelve, not one tube of 24");
  assert.strictEqual(fiber.tubeCount(24, part), 2, "24 fibres / 12 a group = 2 groups");
  assert.deepStrictEqual(part.use, ["distribution", "indoor"], "both sides of the wall");
  assert.strictEqual(part.drumM, 2100, "GUMTF24.042100 is the printed 2,100 m putup");
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, "validates: " + check.errors.join("; "));
});

test("a 13-24 strand entry is no longer forced onto an indoor-only or outdoor cable", function () {
  // 400 m is over DROP_CABLE_MAX_M (300 m), so the distribution rule applies and the SMALLEST rung that
  // fits answers. Without this family the only rungs that carry 20 strands are an indoor-only 24 and an
  // outdoor-only 24/48 - the mis-selection the rows exist to stop.
  const OUTDOOR_ONLY = ["g652d-loose-48", "g652d-loose-24", "g652d-loose-12"];
  const UNIVERSAL = ["g657a2-universal-24", "g657a2-universal-12"];
  assert.strictEqual(design.cableForSpan(20, 400, OUTDOOR_ONLY, registry).model, "g652d-loose-24",
    "the old answer for 20 strands: an outdoor loose tube");
  assert.strictEqual(design.cableForSpan(20, 400, UNIVERSAL, registry).model, "g657a2-universal-24",
    "13-24 strands fit the 24 rung");
  assert.strictEqual(design.cableForSpan(12, 400, UNIVERSAL, registry).model, "g657a2-universal-12",
    "12 strands stay on the 12 rung - smallest that fits");
  // 25 strands do not fit 24, so the 48 answers; the row is a rung, not a universal answer.
  assert.strictEqual(design.cableForSpan(25, 400, ["g652d-loose-48", "g657a2-universal-24"], registry).model,
    "g652d-loose-48", "25 strands over a universal 24 still take the 48");
});

test("the tie-break costs the row its own rating: name it INSTEAD of the indoor row", function () {
  // cableFor breaks ties on model id and g657a2-indoor-24 sorts before g657a2-universal-24, so a ladder
  // naming both buys the indoor-only cable for every entry span. The notes say so; this pins it.
  const BOTH = ["g657a2-universal-24", "g657a2-universal-12", "g657a2-indoor-24", "g657a2-indoor-12"];
  assert.strictEqual(design.cableForSpan(20, 400, BOTH, registry).model, "g657a2-indoor-24",
    "indoor-24 wins the tie on id, so a ladder naming both silently drops the outdoor rating");
  // A drop is still smaller: 1 strand under 300 m goes to the drop cable, never to a 12-fibre entry row.
  const DROP = ["g657a2-universal-12", "g657a2-drop-1"];
  assert.strictEqual(design.cableForSpan(1, 60, DROP, registry).model, "g657a2-drop-1",
    "a 60 m single-fibre drop is still drop cable");
});

test("the row budgets at the catalogue windows, and 1625 nm is refused by name", function () {
  // Downstream 1490 nm: 300 m x 0.22 dB/km = 0.066 dB. Upstream 1310 nm: 300 m x 0.35 = 0.105 dB.
  const down = budget.opticalBudget({
    direction: "down", wavelength: "1490", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
    spans: [{ cable: "g657a2-universal-12", lengthM: 300 }], splices: 0
  }, registry);
  assert.strictEqual(down.odnLossDb, 0.066, "1490 nm fibre loss on the row");
  const up = budget.opticalBudget({
    direction: "up", wavelength: "1310", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
    spans: [{ cable: "g657a2-universal-12", lengthM: 300 }], splices: 0
  }, registry);
  assert.strictEqual(up.odnLossDb, 0.105, "1310 nm fibre loss on the row");
  // The sheet publishes 1625 nm; this engine does not budget it, and says so rather than reading 0.21.
  assert.throws(function () {
    budget.opticalBudget({
      direction: "down", wavelength: "1625", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
      spans: [{ cable: "g657a2-universal-12", lengthM: 300 }], splices: 0
    }, registry);
  }, /unknown wavelength "1625"/, "1625 nm is refused by name, not defaulted");
});

test("a 300 m entry bills the 2,100 m reel, not 4.1 km and not the 2,000 m engine default", function () {
  // 300 m x 1.03 overlength = 309 m of design length; ceil(309 / 2100) = 1 drum; 1 x 2100 = 2100 m,
  // 1,791 m spare. The sibling indoor row 4,100 m reel bills 4,100 m for the same span, and a row with
  // no drumM falls back to the engine 2,000 m default.
  const row = length.cableToBuy({ routeM: 300, overlengthPct: 3, splices: 0, closures: 0, drumM: 2100 });
  assert.strictEqual(row.designM, 309, "300 m + 3%");
  assert.strictEqual(row.drums, 1, "one reel");
  assert.strictEqual(row.purchaseM, 2100, "2,100 m bought");
  assert.strictEqual(row.purchaseM - row.designM, 1791, "spare on the reel");
  const sibling = length.cableToBuy({ routeM: 300, overlengthPct: 3, splices: 0, closures: 0, drumM: 4100 });
  assert.strictEqual(sibling.purchaseM, 4100, "the indoor sibling 4.1 km reel");
  const undeclared = length.cableToBuy({ routeM: 300, overlengthPct: 3, splices: 0, closures: 0 });
  assert.strictEqual(undeclared.purchaseM, 2000, "no drumM = the engine default");
});

done();
