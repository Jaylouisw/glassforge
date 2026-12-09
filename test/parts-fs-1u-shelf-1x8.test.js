"use strict";
// FS's 1U rack-mount PLC range has four rungs, 1x8, 1x16, 1x32 and 1x64, and this catalogue carried
// three of them (fs-plc-1x16-1u-sca, fs-plc-1x32-1u-sca, fs-plc-1x64-1u-sca). The missing one is the
// shallowest and the one an eight-way centralised split needs: fs-plc-1x8-lgx-sca is the right chip in a
// cassette that needs an LGX chassis, fs-plc-1x8-bare is fibre to splice into a tray, and the two
// plc-1x8-sca rows are ITU-T G.671 requirements for a branching component, not products.
//
// The judgement this row makes is the connector basis, and it is its 1x16 sibling's, not its 1x64
// sibling's: FS's 1x8 page labels the figure "Insertion Loss with Connectors" and the 1x64 page carries
// the same label - but every rack rung prints 0.3-0.4 dB above the bare module of the same ratio
// (10.5 vs 10.2, 13.8 vs 13.5, 17.0 vs 16.6, 20.7 vs 20.4), which a real 0.6 dB of matings would invert
// on all four rungs at once. So the label is boilerplate and the printed maximum is stored as the chip:
// 0.6 dB pessimistic at worst, never optimistic.
//
// Expected numbers are derived, not remembered: 10*log10(8) = 9.03 split, 10.5 - 9.03 = 1.47 excess,
// 500 m x 0.22 = 0.11 dB fibre, 40 m x 0.22 = 0.0088 dB, 4 x 0.3 = 1.2 dB matings, 0.1188 + 1.2 + 10.5.
const { test, assert, close, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const SHELF = "fs-plc-1x8-1u-sca";
const CLASS_CONN = "plc-1x8-sca-conn";
const CLASS_SPLICED = "plc-1x8-sca";
const BARE = "fs-plc-1x8-bare";
const LGX = "fs-plc-1x8-lgx-sca";

// OLT - 500 m feeder - shelf - 40 m drop - ONT.
function plant(model) {
  return {
    name: "Shelf8",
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

test("the row is FS's 1x8 1U rack-mount shelf, and it validates without a warning", function () {
  const spec = registry.get("splitter", SHELF);
  const check = parts.validateSpec(spec);
  assert.ok(check.ok, SHELF + " validates: " + check.errors.join("; "));
  assert.deepStrictEqual(check.warnings, [], "no validator warnings");
  assert.strictEqual(spec.vendor, "FS", "one vendor, named");
  assert.strictEqual(spec.ratio, 8, "eight taps, the size a standard NAP carries");
  // 10*log10(8) = 9.03 dB is the split; the excess is the part: 10.5 - 9.03 = 1.47.
  close(spec.splitLossDb, 9.03, 0.001, "the ideal split of 1:8");
  close(spec.excessLossDb, 1.47, 0.001, "the sheet's 10.5 dB maximum - the 9.03 dB split");
  assert.strictEqual(spec.termination, "connectorised", "eight SC/APC output adapters, not a spliced tail");
  assert.strictEqual(spec.uniformityDb, 0.8, "the 1x8 column's uniformity maximum");
});

test("the figures name both pages, and the row says which kind of figure it holds", function () {
  const spec = registry.get("splitter", SHELF);
  assert.ok(String(spec.sourceUrl).indexOf("11946") !== -1, "cites the SKU 11946 product page");
  assert.ok(spec.notes.indexOf("PLC-108-1U-SCA") !== -1, "names the part number");
  assert.ok(spec.notes.indexOf("1u-rack-mount-plc-splitter-datasheet.pdf") !== -1,
    "cites the family datasheet whose 1x8 column agrees");
  assert.ok(spec.notes.indexOf("MAXIMUM") !== -1, "says the figure is a maximum, not a typical");
  assert.ok(spec.notes.indexOf("actually purchased") !== -1,
    "says the figures are a datasheet, not an install");
  assert.ok(spec.notes.indexOf("gh#552") !== -1,
    "names the design-budget gap that charges no splitter termination");
});

test("the 1U family now has all four rungs, and no other shelf sits at 1:8", function () {
  const all = registry.all("splitter");
  const shelves = all.filter(function (p) { return /-1u-sca$/.test(p.model); })
    .map(function (p) { return p.ratio; }).sort(function (a, b) { return a - b; });
  assert.deepStrictEqual(shelves, [8, 16, 32, 64], "FS's four rack rungs, shallowest first");
  const shelf8 = all.filter(function (p) { return p.ratio === 8 && /-1u-sca$/.test(p.model); })
    .map(function (p) { return p.model; });
  assert.deepStrictEqual(shelf8, [SHELF], "one rack shelf at 1:8, and it is this row");
  const ratio8 = all.filter(function (p) { return p.ratio === 8; })
    .map(function (p) { return p.model; });
  assert.ok(ratio8.indexOf(LGX) !== -1 && ratio8.indexOf(BARE) !== -1,
    "the cassette and the spliced module it sits beside");
  assert.ok(ratio8.indexOf("uf-splitter-8") !== -1, "the NAP splitter is a different product");
  assert.ok(ratio8.indexOf(CLASS_CONN) !== -1 && ratio8.indexOf(CLASS_SPLICED) !== -1,
    "and the G.671 class rows are still there");
});

test("a traced plant bills the printed maximum as the chip: 10.5 + 0.6 matings", function () {
  close(line(SHELF, "splitter").db, 10.5, 0.001, "9.03 split + 1.47 excess");
  close(line(SHELF, "connector").db, 1.2, 0.001, "4 x 0.3 dB sc-apc");
  // 0.11 + 0.0088 fibre, 1.2 connectors, 10.5 splitter.
  close(budget(SHELF).odnLossDb, 11.8188, 0.001, "fibre 0.1188 + matings 1.2 + chip 10.5");
  // The shelf plus its own matings is 11.1 dB, 0.6 above the vendor maximum - the allowance this row
  // deliberately does not subtract.
  close(10.5 + 0.6, 11.1, 0.001, "the shelf chain");
});

test("it reads the same as the LGX cassette and the class row, and 0.8 above the spliced module", function () {
  const shelf = budget(SHELF).odnLossDb;
  // 9.03 + 1.47 is the same 10.5 dB chip in all three packages on this fixture.
  close(shelf - budget(LGX).odnLossDb, 0, 0.001, "same glass, same decibels as the LGX cassette");
  close(shelf - budget(CLASS_CONN).odnLossDb, 0, 0.001, "and as the G.671 connectorised row");
  // The spliced twins trade two matings (0.6) for one 0.1 splice and a 0.3 dB better chip:
  // 11.8188 - 11.0188 = 0.8.
  close(shelf - budget(BARE).odnLossDb, 0.8, 0.001, "0.6 matings - 0.1 splice + 0.3 chip");
  close(budget(CLASS_SPLICED).odnLossDb, 11.3188, 0.001,
    "fibre 0.1188 + 0.6 matings + 0.1 splice + 10.5 chip");
});

done();
