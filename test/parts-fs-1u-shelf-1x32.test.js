"use strict";
// FS's 1U rack-mount range is four rungs (1x8, 1x16, 1x32, 1x64), and this is the 1:32 member. The 1:64 member landed as
// parts/splitter/fs-plc-1x64-1u-sca.json (the deepest ratio); this is the 1:32 member, which is the
// ratio a centralised GPON split is actually built at and the one every row in the catalogue had only
// as a generic class requirement (plc-1x32-sca / plc-1x32-sca-conn are ITU-T G.671 requirements for a
// branching component, not products). The bare steel-tube family reaches 1x32 as a spliced module and
// FS's LGX cassette range stops at 1x16, so a 32-way shelf had nothing to name.
//
// The judgement this row makes is the connector allowance, and it is the OPPOSITE of its 1x64 sibling:
// the 1x64 product page says "Insertion Loss with Connectors <= 20.7dB", so that row subtracts 0.6 and
// stores the chip. Neither 1x32 page says whether the printed maximum includes the shelf's adapters,
// so this row cannot subtract - it stores the printed maximum as the chip measure and lets
// engine/network.js charge the two matings. Digits are not copied between siblings whose sheets say
// different things.
//
// Expected numbers are derived, not remembered: 10*log10(32) = 15.05 split, 17.0 - 15.05 = 1.95 excess,
// 500 m x 0.22 = 0.11 dB fibre, 40 m x 0.22 = 0.0088 dB, 4 x 0.3 = 1.2 dB matings.
const { test, assert, close, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const SHELF = "fs-plc-1x32-1u-sca";
const CLASS_CONN = "plc-1x32-sca-conn";
const CLASS_SPLICED = "plc-1x32-sca";
const BARE = "fs-plc-1x32-bare";

// OLT - 500 m feeder - shelf - 40 m drop - ONT.
function plant(model) {
  return {
    name: "Shelf32",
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

test("the row is FS's 1x32 1U rack-mount shelf, and it validates without a warning", function () {
  const spec = registry.get("splitter", SHELF);
  const check = parts.validateSpec(spec);
  assert.ok(check.ok, SHELF + " validates: " + check.errors.join("; "));
  assert.deepStrictEqual(check.warnings, [], "no validator warnings");
  assert.strictEqual(spec.vendor, "FS", "one vendor, named");
  assert.strictEqual(spec.ratio, 32, "the ratio a centralised GPON split is built at");
  // 10*log10(32) = 15.05 dB is the split; the excess is the part: 17.0 - 15.05 = 1.95.
  close(spec.splitLossDb, 15.05, 0.001, "the ideal split of 1:32");
  close(spec.excessLossDb, 1.95, 0.001, "the datasheet's 17.0 dB maximum - the 15.05 dB split");
  assert.strictEqual(spec.termination, "connectorised", "thirty-two SC/APC output adapters, not a spliced tail");
  assert.strictEqual(spec.uniformityDb, 1.5, "the 1x32 column's uniformity maximum");
});

test("the figures are the datasheet's maximum, and the row says which page it came from", function () {
  const spec = registry.get("splitter", SHELF);
  assert.ok(String(spec.sourceUrl).indexOf("1u-rack-mount-plc-splitter-datasheet.pdf") !== -1,
    "cites the 1U family datasheet, which carries the 1x32 optical column");
  assert.ok(spec.notes.indexOf("PLC-132-1U-SCA") !== -1, "names the part number");
  assert.ok(spec.notes.indexOf("121406") !== -1, "names the product page whose 16.9 dB it did not take");
  assert.ok(spec.notes.indexOf("MAXIMUM") !== -1, "says the figure is a maximum, not a typical");
  assert.ok(spec.notes.indexOf("actually purchased") !== -1,
    "says the figures are a datasheet, not an install");
  assert.ok(spec.notes.indexOf("gh#552") !== -1,
    "names the design-budget gap that charges no splitter termination");
});

test("it is the only rack-mount shelf at 1:32, beside a bare module, a NAP splitter and two class rows", function () {
  const rows = registry.all("splitter").filter(function (p) { return p.ratio === 32; });
  const vendors = rows.filter(function (p) { return p.vendor !== "generic"; })
    .map(function (p) { return p.model; }).sort();
  // Ubiquiti's uf-splitter-32 is a hardened NAP splitter, so it is a third vendor row at this ratio
  // but not a shelf: the shelf form had no product until this one.
  assert.deepStrictEqual(vendors, [SHELF, BARE, "uf-splitter-32"], "FS's spliced module, this shelf, and the NAP splitter");
  const generic = rows.filter(function (p) { return p.vendor === "generic"; })
    .map(function (p) { return p.model; }).sort();
  assert.deepStrictEqual(generic, [CLASS_SPLICED, CLASS_CONN],
    "the class rows it sits beside: " + generic.join(", "));
  assert.ok(registry.get("splitter", CLASS_CONN).notes.indexOf("G.671") !== -1,
    "and they are G.671, not datasheets");
});

test("a traced plant bills the printed maximum as the chip: 17.0 + 0.6 matings", function () {
  // The chip measure alone, which is what budget.splitters charges (gh#552: it charges no termination).
  close(line(SHELF, "splitter").db, 17.0, 0.001, "15.05 split + 1.95 excess");
  // Four matings: the OLT port, the ONT, and the shelf's own input and output adapters.
  close(line(SHELF, "connector").db, 1.2, 0.001, "4 x 0.3 dB sc-apc");
  // 0.11 + 0.0088 fibre, 1.2 connectors, 17.0 splitter.
  close(budget(SHELF).odnLossDb, 18.3188, 0.001, "fibre 0.1188 + matings 1.2 + chip 17.0");
  // The shelf plus its own matings is 17.6 dB, and 0.4 dB above the bare spliced module's printed
  // 16.6 dB maximum - the connector allowance FS does not say is inside its figure.
  close(17.0 + 0.6, 17.6, 0.001, "the shelf chain");
  close(17.0 - 16.6, 0.4, 0.001, "this shelf's printed maximum over the bare module's");
});

test("it reads 0.1 dB inside the generic connectorised row, and 0.6 pessimistic if the sheet is bare", function () {
  const shelf = budget(SHELF).odnLossDb;
  const generic = budget(CLASS_CONN).odnLossDb;
  // 18.4188 - 18.3188 = 0.1: 17.1 typical against a 17.0 guaranteed maximum for the same ratio.
  close(generic - shelf, 0.1, 0.001, "a maximum 0.1 dB inside the class row's typical");
  // The spliced class twin is cheaper by design: one splice (0.1 dB) instead of two matings (0.6 dB).
  close(budget(CLASS_SPLICED).odnLossDb, 17.9188, 0.001,
    "fibre 0.1188 + 0.6 matings + 0.1 splice + 17.1 chip");
  // If FS measured the 17.0 with its adapters mated, the chip is 16.4 and this row is 0.6 dB high:
  // 0.1188 + 1.2 + 16.4 = 17.7188. Pessimism is the safe direction; the row must not subtract 0.6 from
  // a figure the sheet does not say includes it, without the test report.
  close(0.1188 + 1.2 + 16.4, 17.7188, 0.001, "the reading this row deliberately does not take");
});

done();
