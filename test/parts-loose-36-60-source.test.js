'use strict';
// The two rungs of the stranded loose-tube ladder that still cited ITU-T G.652 - a fibre
// recommendation that publishes a glass and no cable: no tube, no jacket, no reel and no product code.
// Every other rung of g652d-loose-* was re-sourced to Prysmian in the 2026-12-09/2026-12-10 passes
// (H09 for 12/24/48/72/96/144/192/288, H07a for 216 because H09 prints no 216 column); 36 and 60 were
// left behind, and their notes kept claiming a build, a drum and a cable class that no sheet owned.
//
// 36 is not only a citation defect. H09 prints its physical table as 12, 24, 48, 72, 96, 144, 192 and
// 288 - no 36 column and no 36 product code - so this rung's count had to come from elsewhere, and
// H07a's ordering table prints it as `UCFIBRE O ST D DA PE 6.0kN 36 SM2D`, fibre distribution
// "36 ( 6 x 6)". SIX tubes of six, not the three tubes of twelve the row described. The splice
// diagram reads fibersPerTube off the row, so at 12 it drew T01..T03 of twelve for a cable that has
// T01..T06 of six: the tray plan a crew works to named tubes the bought cable does not have.
//
// 60 has no printed code on either sheet (H07a's excerpt lists 12, 24, 36, 48, 192; H09 has no 60
// column), so its five-tubes-of-twelve note now cites H07a's construction - 12 fibres per tube, up to
// 22 tubes in two layers, up to 264 fibres - and says in the note that the count is a build of that
// construction rather than a code the sheet prints. That is the honest form of the figure; a citation
// to a glass was not.
const { test, assert, done } = require('./harness');
const parts = require('../engine/parts');
const engine = require('../engine');
const fiber = require('../engine/fiber');

const registry = engine.createRegistry();
const specs = parts.loadSpecs().specs;

test('the 36F loose-tube rung is six tubes of six and addresses to T06-F06', function () {
  const part = registry.get('cable', 'g652d-loose-36');
  assert.strictEqual(part.fiberCount, 36);
  // H07a ordering table: "36 ( 6 x 6)" - six tubes of six, the sheet's "other lower fibre counts" option.
  assert.strictEqual(part.fibersPerTube, 6, 'H07a prints 36 as 6 x 6');
  assert.strictEqual(fiber.tubeCount(36, part), 6, '36 / 6 = 6 tubes');
  assert.strictEqual(fiber.addressFor(36, part).label, 'T06-F06', 'the last strand is tube 6, fibre 6');
  // 7 is the first strand of tube 2 (7..12), not of tube 1: the assertion a 3 x 12 reading fails.
  assert.strictEqual(fiber.addressFor(7, part).label, 'T02-F01', 'tube 2 starts at strand 7');
  // 31 is tube 6, white; under the old 3 x 12 reading it was tube 3, green.
  assert.strictEqual(fiber.addressFor(31, part).tubeColor.name, 'white', '31 / 6 -> tube 6 of six');
});

test('both rungs cite the Prysmian sheet the count comes from, not a fibre recommendation', function () {
  for (const model of ['g652d-loose-36', 'g652d-loose-60']) {
    const part = registry.get('cable', model);
    assert.strictEqual(part.vendor, 'Prysmian', model + ': a cable vendor, not the "generic" placeholder it carried');
    assert.ok(/H07a/.test(part.sourceUrl), model + ' cites the cable sheet: ' + part.sourceUrl);
    // The DIN/VDE fibre colour code is a splice-sheet trap the catalogue documents, not a footnote.
    assert.ok(/DIN\/VDE/.test(part.notes), model + ' names the sheet\'s DIN/VDE fibre colour code');
    assert.ok(/replace/i.test(part.notes), model + ' carries the replacement caveat');
    const check = parts.validateSpec(part);
    assert.ok(check.ok, model + ' validates: ' + check.errors.join('; '));
  }
});

test('the 60F rung is five tubes of twelve and says its count is a build, not a printed code', function () {
  const part = registry.get('cable', 'g652d-loose-60');
  assert.strictEqual(part.fibersPerTube, 12, 'H07a: 12 fibres per tube as standard');
  assert.strictEqual(fiber.tubeCount(60, part), 5, '60 / 12 = 5 tubes');
  assert.strictEqual(fiber.addressFor(60, part).label, 'T05-F12');
  assert.ok(/no 60/.test(part.notes), 'the note says no 60-fibre code is printed');
  assert.ok(/build of a construction/.test(part.notes), 'the note calls the count a build of the construction');
});

test('no rung of the stranded loose-tube ladder cites a fibre recommendation any more', function () {
  // Scope: g652d-loose-*. The ribbon ladder (g652d-ribbon-24/48/72/96/144/216) and 288 still cite
  // ITU-T G.652 - they are the next pass, and their sheets omit those counts too (AccuRibbon DC's
  // 12-fibre units stop at eighteen, 216 fibres) - so the guard names the family this change closed
  // rather than the whole catalogue, and a new loose rung cannot repeat the defect.
  const rows = specs.filter(function (s) { return s.kind === 'cable' && /^g652d-loose-/.test(s.model); });
  assert.ok(rows.length >= 9, 'the stranded ladder is still nine rungs: ' + rows.length);
  for (const row of rows) {
    assert.ok(!/itu\.int/.test(row.sourceUrl || ''), row.model + ' still cites ITU-T: ' + row.sourceUrl);
  }
});

done();
