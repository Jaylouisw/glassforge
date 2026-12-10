"use strict";
// The catalogue carried no cable at sixteen fibres at all - the counts ran 1, 2, 4, 6, 12, 24, 36, 48, 60,
// 72, 96, 144, 216, 288, 432 - and cableFor answers the SMALLEST cable that fits. A 13-16 strand building
// entry was therefore bought as 24 fibres of universal cable - up to eight spare fibres of 9.6 mm LSZH nobody pulls -
// on the rung an MDU or a small block sits on. This is the 16-fibre rung of Belden's GUMTF family (the same
// universal indoor/outdoor construction as g657a2-universal-12/24), and the suite is the driven evidence for
// its note rather than a second reading of the prose.
const { test, assert, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const design = engine.design;
const length = engine.length;
const budget = engine.budget;
const fiber = engine.fiber;

const WITH_16 = ["g657a2-universal-24", "g657a2-universal-16"];
const TO_24 = ["g657a2-universal-24"];

test("the universal 16 F row is ONE unit of sixteen, on the family figures", function () {
  // Belden GUMTF16 technical data sheet, revision 0.88 dated 11-12-2026: 16 fibres OS2 G.657.A2, the sheet
  // prints 1 x 16 (not the 3 x 12 / 4 x 12 subunits of the 36 and 48), 0.9 mm LSZH tight buffer, LSZH
  // jacket 8.6 mm, 64 kg/km, waterblocking glass yarns, 1700 N / 570 N, bend radius 172 / 86 mm, CPR
  // Dca-s1,d1,a1. Maxima 0.40 / 0.30 / 0.30 dB/km at 1310 / 1550 / 1625 nm; the row charges the catalogue
  // typical installed 0.35 / 0.22 / 0.21 with 1490 interpolated, exactly as its 12- and 24-fibre siblings do.
  const part = registry.get("cable", "g657a2-universal-16");
  assert.strictEqual(part.fiberCount, 16, "fibre count");
  assert.strictEqual(part.fibersPerTube, 16, "one unit of sixteen, not two subunits of eight");
  assert.strictEqual(fiber.tubeCount(16, part), 1, "16 fibres / 16 a tube = one unit, no tube it lacks");
  assert.strictEqual(part.construction, "tight-buffer", "construction");
  assert.strictEqual(part.fiberStandard, "G.657.A2", "fibre standard");
  assert.strictEqual(part.vendor, "belden", "vendor");
  assert.deepStrictEqual(part.use, ["distribution", "indoor"], "both sides of the wall");
  assert.strictEqual(part.use.indexOf("drop"), -1, "not a drop cable: isDropCable stays false");
  assert.deepStrictEqual(part.attenuationDbPerKm, { "1270": 0.47, "1310": 0.35, "1330": 0.40, "1490": 0.22, "1550": 0.21 },
    "typical installed row, same as its 12- and 24-fibre siblings");
  assert.strictEqual(part.drumM, 2100, "the 12-24 fibre group of the GUMT ordering table is a 2,100 m reel");
  assert.ok(/GUMTF16/.test(part.sourceUrl), "cites its own Belden sheet: " + part.sourceUrl);
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, "validates: " + check.errors.join("; "));
});

test("the sixteenth strand has an address the cable prints: T01-F13, blue with a ring mark", function () {
  // Belden colour code is the TIA twelve with a RINGMARK on the repeat: positions 13-16 are blue, orange,
  // green, brown marked. engine/fiber.js labels the repeat the same way, so fibersPerTube 16 makes the
  // splice diagram read T01-F13 blue with black tracer instead of inventing a T02 the cable does not have.
  const part = registry.get("cable", "g657a2-universal-16");
  const strands = fiber.plan(16, part);
  assert.strictEqual(strands.length, 16, "sixteen addresses for sixteen fibres");
  assert.strictEqual(strands[12].label, "T01-F13", "the repeat stays in tube 1");
  assert.strictEqual(strands[12].fiberColor.name, "blue", "13 is blue again");
  assert.strictEqual(strands[12].fiberColor.marking, "black tracer", "and it carries the ring mark");
  assert.strictEqual(strands[15].label, "T01-F16", "the last fibre");
  assert.strictEqual(strands[15].fiberColor.name, "brown", "16 is brown, as the sheet prints");
  assert.strictEqual(strands[0].label, "T01-F01", "and 1 is the plain blue");
});

test("a 13-16 strand entry is no longer bought as 24 fibres", function () {
  // 400 m is over DROP_CABLE_MAX_M (300 m), so the distribution rule applies and the smallest rung that
  // fits answers. Before this row the universal ladder answered 24: 24 - 13 = 11 strands bought and never lit.
  assert.strictEqual(design.cableForSpan(13, 400, WITH_16, registry).model, "g657a2-universal-16",
    "13 strands fit the 16 rung, the smallest that carries them");
  assert.strictEqual(design.cableForSpan(16, 400, WITH_16, registry).model, "g657a2-universal-16",
    "16 strands are exactly the rung");
  assert.strictEqual(design.cableForSpan(17, 400, WITH_16, registry).model, "g657a2-universal-24",
    "17 strands do not fit 16, so the 24 answers");
  const before = design.cableForSpan(13, 400, TO_24, registry);
  assert.strictEqual(before.model, "g657a2-universal-24", "without the row a 13-strand entry is 24 fibres");
  assert.strictEqual(before.fiberCount - 13, 11, "and 24 - 13 = 11 strands bought and never lit");
  // Short and long spans agree: the rung is chosen on the fibre count, and it is not a drop.
  assert.strictEqual(design.cableForSpan(13, 100, WITH_16, registry).model, "g657a2-universal-16",
    "a 100 m entry takes the same rung");
  assert.strictEqual(design.cableForSpan(13, 2000, WITH_16, registry).model, "g657a2-universal-16",
    "and a 2 km run does too - it is a distribution cable, not a drop");
});

test("the row budgets at the catalogue windows, and 1625 nm is refused by name", function () {
  // 300 m x 0.22 dB/km at 1490 nm = 0.066 dB; 300 m x 0.35 dB/km at 1310 nm = 0.105 dB.
  const down = budget.opticalBudget({
    direction: "down", wavelength: "1490", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
    spans: [{ cable: "g657a2-universal-16", lengthM: 300 }], splices: 0
  }, registry);
  assert.strictEqual(down.odnLossDb, 0.066, "300 m x 0.22 = 0.066 dB at 1490 nm");
  const up = budget.opticalBudget({
    direction: "up", wavelength: "1310", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
    spans: [{ cable: "g657a2-universal-16", lengthM: 300 }], splices: 0
  }, registry);
  assert.strictEqual(up.odnLossDb, 0.105, "300 m x 0.35 = 0.105 dB at 1310 nm");
  // The sheet publishes 1625 nm; this engine does not budget it, and says so rather than reading 0.21.
  assert.throws(function () {
    budget.opticalBudget({
      direction: "down", wavelength: "1625", olt: { model: "gpon-b-plus-8" }, ont: { model: "gpon-ont-1ge" },
      spans: [{ cable: "g657a2-universal-16", lengthM: 300 }], splices: 0
    }, registry);
  }, /unknown wavelength "1625"/, "refuses 1625 nm by name, not by default");
});

test("a 300 m entry bills the 2,100 m family reel, not the 2,000 m engine default", function () {
  // 300 m x 1.03 overlength = 309 m of design length; ceil(309 / 2100) = 1 drum; 2100 - 309 = 1,791 m spare.
  const part = registry.get("cable", "g657a2-universal-16");
  const buy = length.cableToBuy({ routeM: 300, overlengthPct: 3, splices: 0, closures: 0, drumM: part.drumM });
  assert.strictEqual(buy.designM, 309, "300 m + 3 % = 309 m");
  assert.strictEqual(buy.drums, 1, "one drum");
  assert.strictEqual(buy.purchaseM, 2100, "the stated putup, not the engine default");
  assert.strictEqual(buy.spareM, 1791, "2100 - 309 = 1,791 m spare");
  const sibling = registry.get("cable", "g657a2-universal-24");
  assert.strictEqual(sibling.drumM, 2100, "the same 12-24 fibre group putup as its 24-fibre sibling");
  const undeclared = length.cableToBuy({ routeM: 300, overlengthPct: 3, splices: 0, closures: 0 });
  assert.strictEqual(undeclared.purchaseM, 2000, "no drumM = the engine default, which is not this product");
});

done();
