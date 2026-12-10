'use strict';
// The ribbon ladder's citation, not just its figures.
//
// What was wrong: every ribbon rung above 12 fibres carried ITU-T G.652 as its sourceUrl - a fibre
// recommendation, which publishes a glass and its attenuation maxima and no cable at all: no fibre
// count, no tube, no jacket, no reel. The rows it left unowned are the ones an auto-design buys from
// most, because DEFAULT_LADDER's richest entries are g652d-ribbon-144, -96, -48 and -24: every span too
// long for a drop is quoted out of them, and a purchase order traced to a recommendation cannot be
// checked against anything a supplier ships. The 12F and 36F rungs already cited the product (Corning
// SST-Ribbon Single-Tube, Gel-Free, 012EC4-14100D53 / 036EC4-14100D53), so the family carried two
// citation styles and the glass sat on the rungs that mattered.
//
// What this suite pins: each of the six rows cites the Corning product page for its own count (part
// number <count>EC4-14100D53), that count is the row's fiberCount, the notes say what kind of figure
// each attenuation number is - 0.35 dB/km at 1310 nm is the cable's own MAXIMUM, not a typical sitting
// 0.05 under the G.652.D glass's 0.40 - and no ribbon row has gone back to citing a recommendation.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const design = engine.design;
const budget = engine.budget;

// The part number each row cites, and what the ecatalog pages printed on 2026-12-10:
//   024EC4-14100D53  Fibre Count 24,  Ribbons per Tube 2,  5.6 mm tube,  83 kg/km
//   048EC4-14100D53  Fibre Count 48,  Ribbons per Tube 4,  5.6 mm tube,  84 kg/km
//   072EC4-14100D53  Fibre Count 72,  Ribbons per Tube 6,               100 kg/km
//   096EC4-14100D53  Fibre Count 96,  Ribbons per Tube 8,  7 mm tube,   111 kg/km
//   144EC4-14100D53  Fibre Count 144, Ribbons per Tube 12, 7.8 mm tube, 125 kg/km
//   216EC4-14100D53  Fibre Count 216, Ribbons per Tube 18, 12.3 mm tube, 220 kg/km
const CITED = {
  24: '024EC4-14100D53',
  48: '048EC4-14100D53',
  72: '072EC4-14100D53',
  96: '096EC4-14100D53',
  144: '144EC4-14100D53',
  216: '216EC4-14100D53'
};

test('each ribbon rung above 12 fibres cites the Corning product page for its own count', function () {
  for (const count of Object.keys(CITED)) {
    const model = 'g652d-ribbon-' + count;
    const part = registry.get('cable', model);
    const code = CITED[count];
    assert.strictEqual(part.vendor, 'Corning', model + ' names the cable it is');
    assert.strictEqual(part.construction, 'ribbon', model + ' is still ribbon, not a loose tube');
    assert.strictEqual(part.fibersPerTube, 12, model + ': 12 fibres per ribbon');
    assert.strictEqual(part.fiberCount, Number(count), model + ' carries the count its part number names');
    // The part number carries the count: 096EC4... is 96 fibres. A row citing a page for a different
    // count would be a citation that does not cover the row it is on.
    assert.strictEqual(Number(code.slice(0, 3)), Number(count), model + ': part number agrees with fiberCount');
    assert.strictEqual(part.sourceUrl,
      'https://ecatalog.corning.com/optical-communications/US/en/Fiber-Optic-Cables/Outdoor/Outdoor-Duct-Cables/' +
      'SST-Ribbon-Single-Tube%2C-Gel-Free-Cable/p/' + code, model + ' cites its own product page');
    assert.ok(part.notes.indexOf(code) !== -1, model + ' notes name the part number: ' + code);
    assert.ok(/CITED TO THE CABLE, NOT TO THE GLASS/.test(part.notes),
      model + ' notes say what the citation is, and was');
  }
});

test('the figure the budget spends at 1310 nm is the cable maximum, and the notes say so', function () {
  // The pages print MAXIMUM 0.35 dB/km at 1310 nm, 0.35 at 1383 and 0.25 at 1550. The row's 1310
  // figure is therefore AT the ceiling, not under the glass recommendation's 0.40 - and the sentence
  // each row used to carry ("0.35 ... sits under the recommendation's 0.40 dB/km maximum") reads as
  // headroom this cable does not have.
  for (const count of Object.keys(CITED)) {
    const part = registry.get('cable', 'g652d-ribbon-' + count);
    close(budget.cableAttenuation(part, 1310), 0.35, 0.0001,
      'ribbon-' + count + ': 1 km at 1310 nm spends 0.35 dB, the page maximum');
    close(budget.cableAttenuation(part, 1550), 0.21, 0.0001, 'ribbon-' + count + ': the 1550 nm row figure');
    // 0.21 against the 0.25 the page prints at 1550 nm is 0.04 dB/km of headroom per kilometre.
    close(0.25 - budget.cableAttenuation(part, 1550), 0.04, 0.0001, 'ribbon-' + count + ': 0.25 - 0.21');
    close(budget.cableAttenuation(part, 1490), 0.22, 0.0001,
      'ribbon-' + count + ': 1490 nm is the interpolated typical, not a published figure');
    assert.ok(/0\.35 dB\/km at 1310 nm is this cable's ceiling exactly/.test(part.notes),
      'ribbon-' + count + ' says the 1310 figure is the cable maximum');
    assert.ok(/true of the G\.652\.D glass and not of this cable/.test(part.notes),
      'ribbon-' + count + ' qualifies the recommendation comparison instead of leaving it as headroom');
    assert.ok(/no 1490 nm figure at all/.test(part.notes),
      'ribbon-' + count + ' says why 1490 is interpolated');
  }
});

test('no ribbon rung cites a fibre recommendation any more', function () {
  // The drift guard: ITU-T G.652 was the whole ladder's citation, and a future rung copied from one of
  // these rows must not bring it back. A cable row has to name a cable.
  const back = [];
  for (const part of registry.byKind.cable.values()) {
    if (!/^g652d-ribbon-/.test(part.model)) continue;
    // 288F is the one ribbon rung that still cites ITU-T, and it is not a rung this change looked at:
    // the SST-Ribbon single-tube family these six rows cite stops at 216 (the product page prints
    // "Up to 216 fibers", and 288EC4-14100D53 answers HTTP 404), so 288F needs the Prysmian Sirocco
    // or FusionLink FlexRibbon sheet its own notes already name. Until then it stays out of the guard
    // rather than being re-cited to a page nobody read.
    if (part.model === "g652d-ribbon-288") continue;
    if (!/^https:\/\//.test(part.sourceUrl || '')) back.push(part.model + ': not https');
    if (/^https?:\/\/(www\.)?itu\.int/i.test(part.sourceUrl || '')) back.push(part.model + ': cites ITU-T');
  }
  assert.deepStrictEqual(back, [], 'ribbon rows citing a glass instead of a cable');
});

test('the rungs still answer the spans they exist for, citation or not', function () {
  // The citation change must not move a cable: cableFor takes the smallest rung that fits, and
  // cableForSpan floors a span over 300 m to 12 fibres, so 1,200 m of 96 strands is one 96F pull.
  assert.strictEqual(design.cableFor(60, ['g652d-ribbon-96', 'g652d-ribbon-144'], registry).model,
    'g652d-ribbon-96', 'a 60-fibre span on a ribbon ladder buys 96, not 144');
  assert.strictEqual(design.cableForSpan(96, 1200, ['g652d-ribbon-96', 'g652d-ribbon-144'], registry).model,
    'g652d-ribbon-96', '1.2 km of 96 strands is one 96F cable, bundles 1');
  assert.strictEqual(design.cableFor(200, ['g652d-ribbon-216', 'g652d-ribbon-288'], registry).model,
    'g652d-ribbon-216', '200 strands still buy 216, not 288');
});

done();
