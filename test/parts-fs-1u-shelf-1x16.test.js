"use strict";
// The shallow rung of FS's 1U rack-mount range. The 1:64 member landed first
// (parts/splitter/fs-plc-1x64-1u-sca.json), then the 1:32 (fs-plc-1x32-1u-sca), and the family's own
// datasheet ordering table names a third shelf it had no row for: PLC-116-1U-SCA, 1x16 at <= 13.8 dB.
// That is the smallest centralised split that is a shelf rather than a cassette, and at 1:16 the
// catalogue had only G.671 class requirements (plc-1x16-sca / plc-1x16-sca-conn), FS's bare module, an
// LGX cassette that needs a chassis nobody models, and Ubiquiti's hardened NAP splitter.
//
// The judgement is the connector allowance, and it follows the 1x32 sibling rather than the 1x64: the
// 1x64 product page says "Insertion Loss with Connectors <= 20.7dB" and that row subtracts 0.6, while
// this sheet does not say whether 13.8 dB includes the shelf's adapters, so the row stores the printed
// maximum as the chip measure and lets engine/network.js charge the two matings.
//
// Expected numbers are derived, not remembered: 10*log10(16) = 12.04 split, 13.8 - 12.04 = 1.76 excess,
// 500 m x 0.22 = 0.110 dB fibre, 40 m x 0.22 = 0.0088 dB, 4 x 0.3 = 1.2 dB matings.
const { test, assert, close, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const SHELF = "fs-plc-1x16-1u-sca";
const CLASS_CONN = "plc-1x16-sca-conn";
const CASSETTE = "fs-plc-1x16-lgx-sca";
const BARE = "fs-plc-1x16-bare";

// OLT - 500 m feeder - shelf - 40 m drop - ONT, the fixture its 1x32 sibling is measured on.
function plant(model) {
  return {
    name: "Shelf16",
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

test("the row is FS's 1x16 1U rack-mount shelf, and it validates without a warning", function () {
  const spec = registry.get("splitter", SHELF);
  const check = parts.validateSpec(spec);
  assert.ok(check.ok, SHELF + " validates: " + check.errors.join("; "));
  assert.deepStrictEqual(check.warnings, [], "no validator warnings");
  assert.strictEqual(spec.vendor, "FS", "one vendor, named");
  assert.strictEqual(spec.ratio, 16, "the shallow rung of the 1U family");
  // 10*log10(16) = 12.04 dB is the split; the excess is the part: 13.8 - 12.04 = 1.76.
  close(spec.splitLossDb, 12.04, 0.001, "the ideal split of 1:16");
  close(spec.excessLossDb, 1.76, 0.001, "the datasheet's 13.8 dB maximum - the 12.04 dB split");
  assert.strictEqual(spec.termination, "connectorised", "sixteen SC/APC output adapters, not a spliced tail");
  assert.strictEqual(spec.uniformityDb, 1.2, "the 1x16 column's uniformity maximum");
});

test("the figures are the datasheet's maximum, and the row says which column it came from", function () {
  const spec = registry.get("splitter", SHELF);
  assert.ok(String(spec.sourceUrl).indexOf("1u-rack-mount-plc-splitter-datasheet.pdf") !== -1,
    "cites the 1U family datasheet, which carries the 1x16 optical column");
  assert.ok(spec.notes.indexOf("PLC-116-1U-SCA") !== -1, "names the part number");
  assert.ok(spec.notes.indexOf("MAXIMUM") !== -1, "says the figure is a maximum, not a typical");
  assert.ok(spec.notes.indexOf("1.16 dB") !== -1,
    "names the excess it would carry if the shelf's own report states the bare module");
  assert.ok(spec.notes.indexOf("gh#552") !== -1,
    "names the design-budget gap that charges no splitter termination");
  assert.ok(spec.notes.indexOf("actually purchased") !== -1,
    "says the figures are a datasheet, not an install");
});

test("it is the third shelf in the family, and the only rack unit at 1:16", function () {
  const rows = registry.all("splitter").filter(function (p) { return p.ratio === 16; });
  const vendors = rows.filter(function (p) { return p.vendor !== "generic"; })
    .map(function (p) { return p.model; }).sort();
  // Three FS package forms plus Ubiquiti's hardened NAP splitter; nothing else is a product at this ratio.
  assert.deepStrictEqual(vendors, [SHELF, BARE, CASSETTE, "uf-splitter-16"],
    "FS's bare module, cassette and this shelf, plus the NAP splitter");
  const generic = rows.filter(function (p) { return p.vendor === "generic"; })
    .map(function (p) { return p.model; }).sort();
  assert.deepStrictEqual(generic, ["plc-1x16-sca", CLASS_CONN],
    "the class rows it sits beside: " + generic.join(", "));
  // The family's ordering table is what put this row in the catalogue, so the sibling must say so.
  const sibling = registry.get("splitter", "fs-plc-1x32-1u-sca");
  assert.ok(sibling.notes.indexOf(SHELF) !== -1, "the 1x32 shelf names this rung as a row");
  assert.ok(sibling.notes.indexOf("second and last product") === -1,
    "and no longer claims the family is two shelves");
});

test("a traced plant bills the printed maximum as the chip: 13.8 + 0.6 matings", function () {
  // The chip measure alone, which is what budget.splitters charges (gh#552: it charges no termination).
  close(line(SHELF, "splitter").db, 13.8, 0.001, "12.04 split + 1.76 excess");
  // Four matings: the OLT port, the ONT, and the shelf's own input and output adapters.
  close(line(SHELF, "connector").db, 1.2, 0.001, "4 x 0.3 dB sc-apc");
  // 0.110 + 0.0088 fibre, 1.2 connectors, 13.8 splitter.
  close(budget(SHELF).odnLossDb, 15.1188, 0.001, "fibre 0.1188 + matings 1.2 + chip 13.8");
});

test("the product buys no decibels: it equals the class row and sits 0.1 dB over the cassette", function () {
  // plc-1x16-sca-conn models 12.04 + 1.76 too, so the same glass reads the same 15.1188 dB.
  close(budget(CLASS_CONN).odnLossDb, 15.1188, 0.001, "the generic connectorised row on the same fixture");
  close(budget(SHELF).odnLossDb - budget(CLASS_CONN).odnLossDb, 0, 0.001,
    "a shelf with a datasheet does not save a decibel over the G.671 row");
  // The cassette is 0.1 dB better (13.7 maximum) and the bare spliced module 0.8 dB better (13.5).
  close(budget(CASSETTE).odnLossDb, 15.0188, 0.001, "fibre 0.1188 + matings 1.2 + chip 13.7");
  close(budget(BARE).odnLossDb, 14.3188, 0.001, "fibre 0.1188 + 2 matings 0.6 + splice 0.1 + chip 13.5");
  close(budget(SHELF).odnLossDb - budget(BARE).odnLossDb, 0.8, 0.001,
    "the price of sixteen adapters and a 1U body, in decibels");
});

done();
