"use strict";
// The catalogue's deepest splitter ratio had no product behind it. FS's bare steel-tube family stops at
// 1x32 (parts/splitter/fs-plc-1x32-bare.json) and its LGX cassette family at 1x16
// (fs-plc-1x16-lgx-sca.json), so every 1:64 row was generic - plc-1x64-sca and plc-1x64-sca-conn are
// ITU-T G.671 requirements for a branching component, not a part anyone ships. The 1:64 is also the ratio
// with the least budget room to spare, so it is the one that most needs a figure with a datasheet behind
// it. FS's 1U rack-mount shelf is that product: PLC-164-1U-SCA, 64 SC/APC output adapters in a 19 inch
// metal box, the centralised-split form that sits in the OLT rack.
//
// These assertions hold the row to the product page and drive the engine to the numbers the row sets.
// The one judgement the row makes is the connector allowance: FS prints "Insertion Loss with Connectors
// <= 20.7dB", and engine/network.js charges a connectorised splitter's two matings itself, so the row
// stores the chip measure (20.7 - 0.6 = 20.1) and a traced plant reproduces 20.7 exactly. Getting that
// wrong in the other direction would make a real shelf model 0.2 dB worse than the generic class row.
const { test, assert, close, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const SHELF = "fs-plc-1x64-1u-sca";
const CLASS_SHELF = "plc-1x64-sca-conn";
const CLASS_SPLICED = "plc-1x64-sca";
const BARE = "fs-plc-1x64-bare";

// OLT - 500 m feeder - shelf - 40 m drop - ONT. 500 m at 0.22 = 0.11 dB, 40 m at 0.22 = 0.0088 dB.
function plant(model) {
  return {
    name: "Shelf",
    nodes: [
      { id: "a", type: "olt", model: "gpon-c-plus-8", name: "OLT" },
      { id: "sp", type: "splitter", model: model, name: "Shelf" },
      { id: "o1", type: "ont", model: "gpon-ont-4ge", name: "Casa 1" }
    ],
    spans: [
      { id: "s0", from: "a", to: "sp", cable: "g652d-loose-12", lengthM: 500 },
      { id: "s1", from: "sp", to: "o1", cable: "g657a2-drop-1", lengthM: 40 }
    ]
  };
}
function budget(model) {
  return network.designForOnt(plant(model), "o1", registry, {});
}
function line(model, kind) {
  return budget(model).breakdown.filter(function (b) { return b.kind === kind; })[0];
}

test("the row is FS's 1x64 1U rack-mount shelf, and it validates without a warning", function () {
  const spec = registry.get("splitter", SHELF);
  const check = parts.validateSpec(spec);
  assert.ok(check.ok, SHELF + " validates: " + check.errors.join("; "));
  assert.deepStrictEqual(check.warnings, [], "no validator warnings");
  assert.strictEqual(spec.vendor, "FS", "one vendor, named");
  assert.strictEqual(spec.ratio, 64, "the ratio the catalogue had no product at");
  // 10*log10(64) = 18.06 dB is the split; the excess is the part.
  close(spec.splitLossDb, 18.06, 0.001, "the ideal split of 1:64");
  close(spec.excessLossDb, 2.04, 0.001, "20.7 with connectors - 0.6 for the two matings - 18.06 split");
  assert.strictEqual(spec.termination, "connectorised", "sixty-four SC/APC adapters, not a spliced tail");
  assert.strictEqual(spec.uniformityDb, undefined,
    "FS publishes no uniformity for the 64 rung, so the row carries none rather than a reseller figure");
  assert.ok(String(spec.sourceUrl).indexOf("31958") !== -1, "cites the product page");
  assert.ok(spec.notes.indexOf("PLC-164-1U-SCA") !== -1, "names the part number");
  assert.ok(spec.notes.indexOf("WITH CONNECTORS") !== -1, "says what the 20.7 dB figure includes");
  assert.ok(spec.notes.toLowerCase().indexOf("actually purchased") !== -1,
    "says the figures are a datasheet, not an install");
  assert.ok(spec.notes.indexOf("gh#552") !== -1, "names the design-budget gap that charges no termination");
});

test("every vendor row at 1:64 is FS - the shelf in the rack, the bare module in the field", function () {
  // This used to assert that the shelf was the ONLY vendor row at 1:64, which was true until
  // fs-plc-1x64-bare landed: a 64-way fusion-spliced into a field tray is a different purchase from a
  // 19-inch shelf with 64 adapters, and its figure is the 1x64 column of an earlier revision of the
  // same FS sheet. Both are products, so the assertion now holds the pair to one vendor and leaves the
  // G.671 rows beside them as requirements.
  const sixties = registry.all("splitter").filter(function (p) { return p.ratio === 64; });
  const vendors = sixties.filter(function (p) { return p.vendor !== "generic"; })
    .map(function (p) { return p.model; });
  assert.deepStrictEqual(vendors, [BARE, SHELF].sort(),
    "the two FS products at the deepest ratio: " + vendors.join(", "));
  const generic = sixties.filter(function (p) { return p.vendor === "generic"; })
    .map(function (p) { return p.model; }).sort();
  assert.deepStrictEqual(generic, [CLASS_SPLICED, CLASS_SHELF],
    "the class rows it sits beside: " + generic.join(", "));
  assert.ok(registry.get("splitter", CLASS_SHELF).notes.indexOf("G.671") !== -1,
    "and they are G.671, not datasheets");
});

test("a traced plant bills the sheet's with-connectors maximum: 20.1 chip + 0.6 matings = 20.7", function () {
  // The chip measure alone, which is what budget.splitters charges (gh#552: it charges no termination either).
  const chip = line(SHELF, "splitter").db;
  close(chip, 20.1, 0.001, "18.06 split + 2.04 excess");
  // Four matings: the OLT port, the ONT, and the shelf's own input and output adapters.
  close(line(SHELF, "connector").db, 1.2, 0.001, "4 x 0.3 dB sc-apc");
  // 20.1 + 0.6 = 20.7, which is the figure FS prints with its connectors fitted.
  close(chip + 0.6, 20.7, 0.001, "the shelf chain equals the product page maximum");
  // 0.11 + 0.0088 fibre, 1.2 connectors, 20.1 splitter.
  close(budget(SHELF).odnLossDb, 21.419, 0.001, "fibre 0.1188 + matings 1.2 + chip 20.1");
});

test("it reads 0.4 dB inside the generic connectorised row, which is what FS guarantees", function () {
  const shelf = budget(SHELF).odnLossDb;
  const generic = budget(CLASS_SHELF).odnLossDb;
  // 21.819 - 21.419 = 0.4: 20.5 + 2.44 chip + 0.6 matings = 21.1 modelled against FS's 20.7 printed.
  close(generic - shelf, 0.4, 0.001, "FS's with-connectors maximum is 0.4 dB inside the class total");
  // The spliced twin is cheaper by design: one splice (0.1 dB) instead of two matings (0.6 dB).
  close(budget(CLASS_SPLICED).odnLossDb, 21.319, 0.001,
    "fibre 0.1188 + 0.6 matings + 0.1 splice + 20.5 chip");
  // A row that stored 20.7 as the chip measure would read 22.019 and be 0.2 dB worse than the class row -
  // a real part described as worse than the requirement it beats.
  close(0.1188 + 1.2 + 20.7, 22.019, 0.001, "the reading this row deliberately does not take");
});

done();
