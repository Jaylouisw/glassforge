"use strict";
// The universal (indoor/outdoor) family shipped at 12 and 24 fibres and stopped there, so a building
// entry above 24 strands had no row rated for both sides of the wall: cableForSpan answers the SMALLEST
// cable that fits, and every rung above 24 was either an outdoor cable with no reaction-to-fire class or
// the indoor-only g657a2-indoor-* with no water or UV rating. These two rows are the 36- and 48-fibre
// rungs of Belden's GUMTF family, and this suite is the driven evidence for their notes rather than a
// second reading of the prose.
const { test, assert, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const design = engine.design;
const length = engine.length;
const budget = engine.budget;
const fiber = engine.fiber;

test("the universal 36 F row is three subunits of twelve, rated for both sides of the wall", function () {
  // Belden GUMTF36 technical data sheet: 36 fibres OS2 G.657.A2, 3 subunits x 12, 0.9 mm LSZH buffer,
  // LSZH jacket, waterblocking aramid yarns, CPR Dca-s1,d1,a1, maxima 0.40 / 0.30 / 0.30 dB/km at
  // 1310 / 1550 / 1625 nm. The row charges the catalogue typical installed 0.35 / 0.22 / 0.21 with
  // 1490 interpolated, exactly as the 12- and 24-fibre rows do.
  const part = registry.get("cable", "g657a2-universal-36");
  assert.strictEqual(part.fiberCount, 36, "fibre count");
  assert.strictEqual(part.fibersPerTube, 12, "three subunits of twelve");
  assert.strictEqual(fiber.tubeCount(36, part), 3, "36 fibres / 12 a subunit = 3 subunits");
  assert.strictEqual(part.construction, "tight-buffer", "construction");
  assert.strictEqual(part.fiberStandard, "G.657.A2", "fibre standard");
  assert.strictEqual(part.vendor, "belden", "vendor");
  assert.deepStrictEqual(part.use, ["distribution", "indoor"], "both sides of the wall");
  assert.strictEqual(part.use.indexOf("drop"), -1, "not a drop cable: isDropCable stays false");
  assert.deepStrictEqual(part.attenuationDbPerKm, { "1270": 0.47, "1310": 0.35, "1330": 0.40, "1490": 0.22, "1550": 0.21 },
    "typical installed row, same as its 12- and 24-fibre siblings");
  assert.strictEqual(part.drumM, 650, "the family 650 m putup for the 36/48/72 counts");
  assert.ok(/GUMTF36/.test(part.sourceUrl), "cites its own Belden sheet: " + part.sourceUrl);
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, "validates: " + check.errors.join("; "));
});

test("the universal 48 F row is four subunits of twelve, and the 650 m reel is stated", function () {
  const part = registry.get("cable", "g657a2-universal-48");
  assert.strictEqual(part.fiberCount, 48, "fibre count");
  assert.strictEqual(part.fibersPerTube, 12, "four subunits of twelve");
  assert.strictEqual(fiber.tubeCount(48, part), 4, "48 fibres / 12 a subunit = 4 subunits");
  assert.deepStrictEqual(part.use, ["distribution", "indoor"], "both sides of the wall");
  assert.strictEqual(part.drumM, 650, "the family 650 m putup");
  assert.ok(/GUMTF48/.test(part.sourceUrl), "cites its own Belden sheet: " + part.sourceUrl);
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, "validates: " + check.errors.join("; "));
});

test("a 25-48 strand entry is no longer forced onto an outdoor or indoor-only cable", function () {
  // 400 m is over DROP_CABLE_MAX_M (300 m), so the distribution rule applies and the SMALLEST rung that
  // fits answers. Before these rows the universal ladder stopped at 24: 25 strands took a 48-fibre
  // outdoor loose tube and 30 strands took an indoor-only or outdoor 36.
  const UNIVERSAL = ["g657a2-universal-48", "g657a2-universal-36", "g657a2-universal-24", "g657a2-universal-12"];
  assert.strictEqual(design.cableForSpan(25, 400, UNIVERSAL, registry).model, "g657a2-universal-36",
    "25 strands fit the 36 rung, the smallest that carries them");
  assert.strictEqual(design.cableForSpan(36, 400, UNIVERSAL, registry).model, "g657a2-universal-36",
    "36 strands are exactly the rung");
  assert.strictEqual(design.cableForSpan(37, 400, UNIVERSAL, registry).model, "g657a2-universal-48",
    "37 strands do not fit 36, so the 48 answers");
  assert.strictEqual(design.cableForSpan(48, 400, UNIVERSAL, registry).model, "g657a2-universal-48",
    "48 strands are exactly the rung");
  // Without the 36 rung the old answer for 30 strands was the 48: a rung, not a universal answer.
  assert.strictEqual(design.cableForSpan(30, 400, ["g657a2-universal-48", "g657a2-universal-24"], registry).model,
    "g657a2-universal-48", "the rung that was missing is the one that changes the answer");
});

test("the tie-break still costs the row its rating: name it INSTEAD of the indoor row", function () {
  // cableFor breaks ties on model id and g657a2-indoor-36/48 sort before g657a2-universal-36/48, so a
  // ladder naming both buys the indoor-only cable for every entry span. The notes say so; this pins it.
  const BOTH36 = ["g657a2-universal-36", "g657a2-indoor-36"];
  assert.strictEqual(design.cableForSpan(30, 400, BOTH36, registry).model, "g657a2-indoor-36",
    "indoor-36 wins the tie on id, so the outdoor rating is silently dropped");
  const BOTH48 = ["g657a2-universal-48", "g657a2-indoor-48"];
  assert.strictEqual(design.cableForSpan(40, 400, BOTH48, registry).model, "g657a2-indoor-48",
    "indoor-48 wins the tie on id, one size up");
});

test("the rows budget at the catalogue windows, and 1625 nm is refused by name", function () {
  // Downstream 1490 nm: 300 m x 0.22 dB/km = 0.066 dB. Upstream 1310 nm: 300 m x 0.35 = 0.105 dB.
  for (const model of ["g657a2-universal-36", "g657a2-universal-48"]) {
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
    // The sheet publishes 1625 nm; this engine does not budget it, and says so rather than reading 0.21.
    assert.throws(function () {
      budget.opticalBudget({
        direction: "down", wavelength: "1625", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
        spans: [{ cable: model, lengthM: 300 }], splices: 0
      }, registry);
    }, /unknown wavelength "1625"/, model + " refuses 1625 nm by name, not by default");
  }
});

test("a 300 m entry bills the 650 m reel, not 2.1 km and not the 2,000 m engine default", function () {
  // 300 m x 1.03 overlength = 309 m of design length; ceil(309 / 650) = 1 drum; 1 x 650 = 650 m,
  // 341 m spare. The 12/24 rows 2,100 m reel bills 2,100 m for the same span, and a row with no
  // drumM falls back to the engine 2,000 m default.
  const row = length.cableToBuy({ routeM: 300, overlengthPct: 3, splices: 0, closures: 0, drumM: 650 });
  assert.strictEqual(row.designM, 309, "300 m + 3%");
  assert.strictEqual(row.drums, 1, "one reel");
  assert.strictEqual(row.purchaseM, 650, "650 m bought");
  assert.strictEqual(row.purchaseM - row.designM, 341, "spare on the reel");
  const sibling = length.cableToBuy({ routeM: 300, overlengthPct: 3, splices: 0, closures: 0, drumM: 2100 });
  assert.strictEqual(sibling.purchaseM, 2100, "the 12/24 rows 2.1 km reel");
  const undeclared = length.cableToBuy({ routeM: 300, overlengthPct: 3, splices: 0, closures: 0 });
  assert.strictEqual(undeclared.purchaseM, 2000, "no drumM = the engine default");
});

done();
