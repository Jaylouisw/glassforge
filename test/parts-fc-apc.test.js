"use strict";
// The connector directory named SC (plain, low-loss, field, hardened), LC, E2000, CS, SN, MPO and the
// hardened bodies, and left FC out - so a plant whose OLT shelf, ODF or splitter frame terminates on
// FC/APC had no row to pick and the BOM named an SC pair that will not seat in the bulkhead.
//
// The judgement this suite pins is that an FC row must NOT move a budget: an FC is a 2.5 mm ferrule -
// the ferrule an SC uses - in a threaded, keyed coupling nut, so the loss lives in the ferrule pair and
// the row carries the same grade figures as its SC sibling. A row that "improved" an FC over an SC, or
// padded it, would be quoting a housing rather than a ferrule.
//
// Expected numbers are derived, not remembered: 2 km x 0.22 = 0.44 dB, 40 m x 0.22 = 0.0088 dB, one
// fusion splice 0.1 dB on the spliced cassette tail, plc-1x8-sca 10.5 dB, two matings 2 x 0.30 = 0.60
// (or 2 x 0.15 = 0.30 grade B), ODN = 0.44 + 0.0088 + 0.1 + 10.5 + matings.
const { test, assert, close, done } = require("./harness");
const engine = require("../engine");

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const FC = "fc-apc";
const FC_LOW = "fc-apc-lowloss";

// OLT - 2 km feeder - spliced 1:8 cassette - 40 m drop - ONT, the fixture the notes quote.
function plant() {
  return {
    name: "FcFrame",
    nodes: [
      { id: "a", type: "olt", model: "gpon-b-plus-8", name: "OLT" },
      { id: "sp", type: "splitter", model: "plc-1x8-sca", name: "S" },
      { id: "o1", type: "ont", model: "gpon-ont-4ge", name: "Casa" }
    ],
    spans: [
      { id: "s0", from: "a", to: "sp", cable: "g652d-loose-12", lengthM: 2000 },
      { id: "s1", from: "sp", to: "o1", cable: "g657a2-drop-1", lengthM: 40 }
    ]
  };
}
function budget(model) {
  return network.designForOnt(plant(), "o1", registry, { connectorModel: model });
}
function connectors(model) {
  return budget(model).breakdown.filter(function (b) { return b.kind === "connector"; })[0];
}

test("both rows are FC/APC pairs and validate without a warning", function () {
  [FC, FC_LOW].forEach(function (model) {
    const spec = registry.get("connector", model);
    const check = parts.validateSpec(spec);
    assert.ok(check.ok, model + " validates: " + check.errors.join("; "));
    assert.deepStrictEqual(check.warnings, [], model + ": no validator warnings");
    assert.strictEqual(spec.polish, "apc", model + " is angle-polished");
    assert.ok(spec.tags.indexOf("fc") !== -1, model + " is findable as an FC");
  });
});

test("the grade figures are the catalogue's, not a housing's", function () {
  // Grade C: 0.25 dB mean / 0.50 dB max random mating. Grade B: 0.12 mean / 0.25 max.
  close(registry.get("connector", FC).lossDb, 0.3, 0.001, "the grade-C row charges sc-apc's 0.30");
  close(registry.get("connector", FC).maxLossDb, 0.5, 0.001, "held to the grade-C 0.50 ceiling");
  close(registry.get("connector", FC_LOW).lossDb, 0.15, 0.001, "the grade-B row charges 0.15");
  close(registry.get("connector", FC_LOW).maxLossDb, 0.25, 0.001, "held to the grade-B 0.25 ceiling");
  // The FC row must not diverge from its SC sibling: the same ferrule, the same grade, one housing.
  [["sc-apc", FC], ["sc-apc-lowloss", FC_LOW]].forEach(function (pair) {
    assert.strictEqual(registry.get("connector", pair[1]).lossDb, registry.get("connector", pair[0]).lossDb,
      pair[1] + " charges what " + pair[0] + " charges");
    assert.strictEqual(registry.get("connector", pair[1]).maxLossDb, registry.get("connector", pair[0]).maxLossDb,
      pair[1] + " is held to what " + pair[0] + " is held to");
  });
});

test("a traced plant charges two matings: 0.60 dB, or 0.30 dB on grade B", function () {
  // 2 x 0.30 grade C, 2 x 0.15 grade B.
  close(connectors(FC).db, 0.6, 0.001, "two FC/APC matings at 0.30");
  close(connectors(FC_LOW).db, 0.3, 0.001, "two grade-B matings at 0.15");
  // 0.44 + 0.0088 fibre, 0.1 splice, 10.5 splitter, 0.6 matings.
  close(budget(FC).odnLossDb, 11.649, 0.001, "fibre 0.4488 + splice 0.1 + chip 10.5 + matings 0.6");
  close(budget(FC_LOW).odnLossDb, 11.349, 0.001, "the grade-B row buys 0.3 dB across the two ends");
  assert.strictEqual(budget(FC).verdict, "ok", "the fixture is inside the class");
  // Name the figure the grade-B swap actually moves: -10.15 dBm becomes -9.85 dBm.
  close(budget(FC).rxPowerDbm, -10.15, 0.001, "receive at the ONT on grade C");
  close(budget(FC_LOW).rxPowerDbm, -9.85, 0.001, "and 0.3 dB louder on grade B");
});

test("swapping FC for SC changes no number - the row adds a name, not a decibel", function () {
  const sc = budget("sc-apc").odnLossDb;
  const lowSc = budget("sc-apc-lowloss").odnLossDb;
  close(budget(FC).odnLossDb, sc, 0.001, "fc-apc reads exactly sc-apc's ODN");
  close(budget(FC_LOW).odnLossDb, lowSc, 0.001, "fc-apc-lowloss reads exactly sc-apc-lowloss's ODN");
});

test("the notes say what the figure is, why the row exists and that polish is not interchangeable", function () {
  const spec = registry.get("connector", FC);
  assert.ok(spec.notes.indexOf("IEC 61753-1") !== -1, "names the grade's source");
  assert.ok(spec.notes.indexOf("2.5 mm") !== -1, "says why an FC's figure is an SC's: the same ferrule");
  assert.ok(spec.notes.toLowerCase().indexOf("not interchangeable") !== -1, "warns that APC and UPC do not mate");
  assert.ok(spec.notes.indexOf("not a measurement of one") !== -1,
    "says the figure is a class limit, not a test report");
  assert.ok(spec.notes.indexOf("actually purchased") !== -1,
    "tells the buyer to replace it with the measured loss");
});

done();
