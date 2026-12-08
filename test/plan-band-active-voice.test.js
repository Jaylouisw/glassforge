'use strict';
// The plant-level band note spoke PON on an active plant (gh#648).
//
// launchWindowNote is the one sentence a report and the printed plan open with. It was written for a
// PON, and bandVoice had already taught it the receiver's active name ("the customer optic") - but the
// rest of the sentence still counted "ONTs", fitted the pad "at the OLT", blamed the "line card" for
// the stale launch and bounded the pad by a "class budget". A site-to-site or active-over-a-tree design
// has none of those: its endpoints are customer optics, its pad goes at the head end, its head-end optic
// launches at a band of its own and there is no G.984 class anywhere in the plant.
//
// Measured on main at e4e0d59, POST /api/design/synthesise with two demand points and
// { technology: 'active', headEndOptic: 'sfp-1g-ex-40km', cpeOptic: 'sfp-1g-ex-40km' }:
//
//   2 of 2 ONTs are inside the customer optic's overload point only at the bottom of the head-end
//   optic sfp-1g-ex-40km launch window: worst 1.37 dB over at the 3 dBm top, so 2 dB of inline pad at
//   the OLT carries the design to full launch - as it stands it holds only while every line card lands
//   at -1 dBm
//
// Four nouns the design does not have. The numbers were right; only the words were a PON's.
const engine = require('../engine');
const { test, assert, done } = require('./harness');

const registry = engine.createRegistry();

// sfp-1g-ex-40km launches -1..+3 dBm into a +1 dBm overload point with a 21 dB budget (head-end tx
// minimum -1 dBm minus customer sensitivity -22 dBm). 69.2 m of G.652.D is 0.024 dB, so the customer
// optic sees -1.02 dBm at the floor launch and +2.98 dBm at the top: 1.98 dB over, so 2 dB of pad.
function link(dir, headOptic, cpeOptic, lengthM) {
  return engine.budget.pointToPoint({
    direction: dir || 'down',
    headEnd: { model: headOptic },
    cpe: { model: cpeOptic },
    spans: [{ cable: 'g652d-loose-12', lengthM: lengthM }],
    splices: 0,
    connectors: 0
  }, registry);
}

const down = link('down', 'sfp-1g-ex-40km', 'sfp-1g-ex-40km', 69.2);
const up = link('up', 'sfp-1g-ex-40km', 'sfp-1g-ex-40km', 69.2);

/** One row in the shape allOntBudgets produces, carrying a result pointToPoint returned. */
function rowOf(id, result) { return { ont: id, name: id, result: result }; }

test("an active plant's band note counts customer optics at the head end, not ONTs at an OLT", function () {
  // The issue's own request: two demand points, an active network, the same optic at both ends.
  const answer = engine.design.synthesise(
    'label,lat,lon\nA,51.5000,-0.0990\nB,51.5001,-0.0991',
    { headEnd: { lat: 51.5, lon: -0.1 }, technology: 'active',
      active: { headEndOptic: 'sfp-1g-ex-40km', cpeOptic: 'sfp-1g-ex-40km' } },
    registry);
  const band = (answer.best.warnings || []).filter(function (w) {
    return w.indexOf('only at the bottom of the head-end optic') !== -1;
  });
  assert.strictEqual(band.length, 1, JSON.stringify(answer.best.warnings));
  const text = band[0];
  ['ONT', 'the OLT', 'line card', 'class budget'].forEach(function (noun) {
    assert.ok(text.indexOf(noun) === -1, 'the active note still names "' + noun + '": ' + text);
  });
  assert.ok(text.indexOf('2 of 2 customer optics are') !== -1, text);
  assert.ok(text.indexOf('2 dB of inline pad at the head end carries the design to full launch') !== -1, text);
  assert.ok(text.indexOf('every head-end optic launches at -1 dBm') !== -1, text);
});

test("a link band whose pad the pair cannot fund names the pair's budget, not a class it has no", function () {
  const hot = rowOf('n1', down);
  const broke = rowOf('n2', Object.assign({}, down, {
    launchWindowPad: Object.assign({}, down.launchWindowPad, { maxPadDb: 1, fits: false })
  }));
  const note = engine.budget.launchWindowNote([hot, broke]);
  assert.ok(note, 'a band with two customer optics in it produced no note');
  assert.strictEqual(note.onts, 2, 'the note counts the rows it was given');
  assert.ok(note.text.indexOf('2 of 2 customer optics are') !== -1, note.text);
  assert.ok(note.text.indexOf("cannot be padded inside the 3 dB margin and the optic pair's 21 dB budget") !== -1, note.text);
  assert.ok(note.text.indexOf('those need a different optic pair') !== -1, note.text);
  assert.ok(note.text.indexOf('class budget') === -1, 'a link has no class budget: ' + note.text);
  assert.ok(note.text.indexOf('different split') === -1, 'a link cannot be re-split: ' + note.text);
});

test("a link over its floor launch already names the head end and the binding direction's budget", function () {
  // Downstream is the band (2 dB); upstream is 1.2 dB over its overload point at the floor launch and
  // needs 5 dB from attenuator, which bandSummary never puts in hot. The pad is one ODN loss, so the
  // note names the larger one - and the budget phrase is the upstream row's 18 dB, not downstream's
  // 21 dB, because that is the figure the pad has to fit inside.
  const banded = rowOf('n1', down);
  // A second customer optic needing a smaller pad, so the band has two sizes: a pad at each
  // endpoint is the only purchase, never one plate on the shared path.
  const mild = rowOf('n2', Object.assign({}, down, {
    launchWindowPad: Object.assign({}, down.launchWindowPad, { overDb: 0.6, padDb: 1 })
  }));
  const loud = rowOf('n1', Object.assign({}, up, {
    budgetDb: 18,
    classHeadroomDb: 17.976,
    launchWindowPad: null,
    attenuator: { overDb: 1.2, padDb: 5, maxPadDb: 4, atTxDbm: 3, fits: false }
  }));
  const note = engine.budget.launchWindowNote([banded, mild], { other: [loud] });
  assert.ok(note, 'a plant in the band produced no note');
  assert.strictEqual(note.padBinds, 'up', 'the note must say which direction set the size: ' + note.text);
  assert.ok(note.text.indexOf("the upstream direction is already over the head-end optic's overload point at the floor launch") !== -1, note.text);
  assert.ok(note.text.indexOf('a pad at each customer optic does not reach it') !== -1, note.text);
  assert.ok(note.text.indexOf("which the margin and the optic pair's 18 dB budget cannot fund") !== -1, note.text);
});

test('a PON plant in the same band is quoted byte for byte as it always was', function () {
  // docs/OPTICAL.md quotes this sentence, and every plan signed off before gh#648 carries it: the
  // active voice must be an addition, not a rewrite of the PON one.
  const ponRow = {
    ont: 'n3', name: 'House 1',
    result: { olt: 'gpon-c-plus-8', technology: 'pon', txDbm: 3, verdict: 'ok',
      launchWindowPad: { overDb: 3.55, padDb: 4, maxPadDb: 15, atTxDbm: 7, fits: true } }
  };
  const note = engine.budget.launchWindowNote([ponRow]);
  assert.strictEqual(note.text,
    '1 of 1 ONT is inside the overload point only at the bottom of the OLT gpon-c-plus-8 launch ' +
    'window: worst 3.55 dB over at the 7 dBm top, so 4 dB of inline pad at the OLT carries the design ' +
    'to full launch - as it stands it holds only while every line card lands at 3 dBm');
});

done();
