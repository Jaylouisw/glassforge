"use strict";
// The deepest ratio of the catalogue bisection ladder had two forms and only one was a product: a
// 19-inch rack shelf carrying 64 SC/APC adapters (fs-plc-1x64-1u-sca). A 64-way split at a field site -
// a street cabinet, an FDT, a FOSC dome - is spliced into a tray, not bolted into a rack, and every
// spliced 1:64 row was generic: plc-1x64-sca is the ITU-T G.671 WR1 requirement for a branching
// component (16.1 dB min / 20.9 dB max), a figure nobody ships.
//
// FS ships two revisions of the bare-fibre steel-tube sheet and they disagree, so provenance is the
// whole value of this row. The CURRENT sheet (the one the family rows for 1x2/1x4/1x8/1x16/1x32 cite)
// stops its 1xN table at 1x32 and its ordering table at PLC-132 - a 64-way is sold there only as a
// customized PLC-B-C build. The EARLIER revision publishes the 1x64 rung at <= 20.4 dB, and that is the
// only published ceiling the rung has ever had. The row cites the sheet that contains its figure and
// says in notes why the sibling rungs cite the other one. These assertions hold it to that document
// and drive the engine to the loss the row sets.
const { test, assert, close, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const MODULE = "fs-plc-1x64-bare";
const SIBLING = "fs-plc-1x32-bare";
const SHELF = "fs-plc-1x64-1u-sca";
const CLASS_SPLICED = "plc-1x64-sca";

// OLT - 500 m feeder - 1:64 - 40 m drop - ONT. 500 m x 0.22 = 0.11 dB, 40 m x 0.22 = 0.0088 dB.
function plant(model) {
  return {
    name: "Field 64",
    nodes: [
      { id: "a", type: "olt", model: "gpon-c-plus-8", name: "OLT" },
      { id: "sp", type: "splitter", model: model, name: "1:64 in the cabinet" },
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

test("the row is the FS custom 1x64 bare module, and it validates without a warning", function () {
  const spec = registry.get("splitter", MODULE);
  const check = parts.validateSpec(spec);
  assert.ok(check.ok, MODULE + " validates: " + check.errors.join("; "));
  assert.deepStrictEqual(check.warnings, [], "no validator warnings");
  assert.strictEqual(spec.vendor, "FS", "one vendor, named");
  assert.strictEqual(spec.ratio, 64, "the deepest ratio in a spliced form");
  // 10*log10(64) = 18.06 dB is the split; the excess is the part.
  close(spec.splitLossDb, 18.06, 0.001, "the ideal split of 1:64");
  close(spec.excessLossDb, 2.34, 0.001, "20.4 printed - 18.06 split");
  assert.strictEqual(spec.uniformityDb, 2, "the 2.0 dB uniformity from the sheet, carried apart from the loss");
  assert.strictEqual(spec.termination, "spliced", "bare 250 um leads, not 64 adapters");
  assert.ok(String(spec.sourceUrl).indexOf("bare-fiber-plc-splitters-datasheet.pdf") !== -1,
    "cites the revision that publishes the 64 rung: " + spec.sourceUrl);
  assert.ok(spec.notes.indexOf("MAXIMUM") !== -1, "says the figure is a limit, not a typical");
  assert.ok(spec.notes.indexOf("WITHOUT connectors") !== -1, "says what the figure excludes");
  assert.ok(spec.notes.indexOf("PLC-B-C") !== -1,
    "names the custom build, because the ordering table has no PLC-164");
  assert.ok(spec.notes.indexOf("PLC-102/104/108/116/132") !== -1,
    "names where the current sheet ordering table stops");
  assert.ok(spec.notes.toLowerCase().indexOf("actually purchased") !== -1,
    "says the figures are a datasheet, not an install");
});

test("it is the only vendor row at 1:64 with a spliced termination, and the 1x32 sibling points at it", function () {
  const spliced = registry.all("splitter").filter(function (p) {
    return p.ratio === 64 && p.termination === "spliced";
  }).map(function (p) { return p.model; }).sort();
  assert.deepStrictEqual(spliced, [MODULE, CLASS_SPLICED],
    "a spliced 1:64 is this product and the G.671 requirement: " + spliced.join(", "));
  assert.strictEqual(registry.get("splitter", CLASS_SPLICED).vendor, "generic",
    "and the row beside it is a requirement, not a part");
  assert.ok(registry.get("splitter", SIBLING).notes.indexOf(MODULE) !== -1,
    "fs-plc-1x32-bare stops at 1x32 on its own sheet and has to say where the 64 rung comes from");
});

test("a traced plant bills the sheet maximum: 18.06 split + 2.34 excess = 20.4 dB, no connector pair", function () {
  const chip = line(MODULE, "splitter").db;
  close(chip, 20.4, 0.001, "18.06 split + 2.34 excess");
  // Two matings only: the OLT port and the ONT. A spliced module adds none of its own.
  close(line(MODULE, "connector").db, 0.6, 0.001, "2 x 0.3 dB sc-apc, not the four a shelf charges");
  close(line(MODULE, "splice").db, 0.1, 0.001, "one fusion splice on the input side");
  // fibre 0.11 + 0.0088, splice 0.1, matings 0.6, chip 20.4.
  close(budget(MODULE).odnLossDb, 21.219, 0.001, "fibre 0.1188 + splice 0.1 + matings 0.6 + chip 20.4");
});

test("it reads 0.1 dB inside the class row and 0.2 dB inside the shelf a field site cannot use", function () {
  const module = budget(MODULE).odnLossDb;
  const classRow = budget(CLASS_SPLICED).odnLossDb;
  const shelf = budget(SHELF).odnLossDb;
  // 21.319 - 21.219 = 0.1: the class row models a 20.5 dB chip where FS guarantees 20.4.
  close(classRow - module, 0.1, 0.001, "the module is 0.1 dB tighter than plc-1x64-sca");
  // 21.419 - 21.219 = 0.2, and the difference is the package: the shelf charges four matings, not two,
  // and its chip measure is 20.1 dB because FS prints 20.7 dB WITH its 64 adapters fitted.
  close(shelf - module, 0.2, 0.001, "the shelf costs two more matings and stores a smaller chip");
  close(line(SHELF, "splitter").db + 0.6, 20.7, 0.001, "the shelf chain still reproduces the FS printed 20.7");
  // Storing 20.7 as this module chip would model a bare lead as 64 adapters: 21.519 dB.
  close(0.1188 + 0.1 + 0.6 + 20.7, 21.519, 0.001, "the reading this row deliberately does not take");
});

done();
