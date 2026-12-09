'use strict';
// g652d-loose-72 was added to fill the hole between 48 and 96, and it cited ITU-T G.652 - a fibre
// recommendation that publishes a glass and no cable: no jacket, no tube, no reel. Every construction
// and put-up figure in its note therefore belonged to nobody. Prysmian's H09 sheet builds this exact
// count (UCFIBRE O ST PE 2.8 kN 6x12 SM2D), so the row now cites the cable it is, the same sheet the
// other UCFIBRE rungs cite.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

test('the 72F loose-tube row cites the cable sheet and is six tubes of twelve', function () {
  const part = registry.get('cable', 'g652d-loose-72');
  assert.strictEqual(part.fiberCount, 72);
  // H09: up to 12 fibres/tube at 144 fibres and below; 72 = 6 x 12.
  assert.strictEqual(part.fibersPerTube, 12);
  assert.strictEqual(engine.fiber.tubeCount(72, part), 6, '72 / 12 = 6 tubes');
  assert.strictEqual(engine.fiber.addressFor(72, part).label, 'T06-F12');
  assert.strictEqual(part.construction, 'loose-tube');
  assert.strictEqual(part.fiberStandard, 'G.652.D');
  // A duct distribution cable, not a drop: cableForSpan's 300 m rule reads this field.
  assert.deepStrictEqual(part.use, ['feeder', 'distribution']);
  assert.ok(part.sourceUrl.indexOf('H09_e.pdf') !== -1, 'cites the cable, not a fibre recommendation: ' + part.sourceUrl);
  assert.ok(/Prysmian/.test(part.vendor + ' ' + part.label), 'names the product the figures belong to');
  // 4,000 m is a purchasing floor the sheet does not print - the note has to say so, because the BOM
  // bills whole drums and a 2,500 m run buys 4,000 m.
  assert.strictEqual(part.drumM, 4000);
  assert.ok(/purchasing floor/i.test(part.notes), 'the drum figure is named as a purchasing decision');
  assert.ok(/replace/i.test(part.notes), 'notes carry the replacement caveat');
  const check = engine.parts.validateSpec(part);
  assert.ok(check.ok, 'g652d-loose-72 validates: ' + check.errors.join('; '));
});
