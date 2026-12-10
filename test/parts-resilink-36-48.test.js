'use strict';
// The top two rungs of the ResiLink flat drop: 36 and 48 fibres, on Prysmian's own 36/48 sheet
// (TLS-DS-A-607-0226) - a second sheet, not a wider reading of the 1-to-24-fibre one, which prints
// exactly 1, 2, 4, 6, 12 and 24 and no 36 or 48. Before these rows a 25-to-48-strand short span had no
// flat drop to name: the drop family topped at 24, so `cableForSpan` bundled two 24F drops (48 strands
// bought for 36 needed) or a mixed ladder sent the span to g652d-loose-48, a gel-filled duct cable with
// 12-position tubes, for a riser that is a flat drop's job.
//
// Measured on this engine (asserted below): on the ladder
//   [g652d-loose-96, g652d-loose-48, g657a2-drop-48, g657a2-drop-36, g657a2-drop-24]
// a 36-strand span at 100 m answers g657a2-drop-36, at 301 m answers g652d-loose-48, and with the two
// new rows removed the same 36 strands answer g652d-loose-48 at any length.
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const parts = require('../engine/parts');
const fiber = require('../engine/fiber');

const registry = engine.createRegistry();
const SHEET = 'TLS-DS-A-607';
const NEW = { 'g657a2-drop-36': 36, 'g657a2-drop-48': 48 };

test('the 36F and 48F rungs load, validate and cite the 36/48 sheet', function () {
  for (const model of Object.keys(NEW)) {
    const part = registry.get('cable', model);
    assert.ok(part, model + ' is in the catalogue');
    assert.strictEqual(part.model, model, 'model equals the filename');
    assert.strictEqual(part.kind, 'cable');
    assert.strictEqual(part.fiberCount, NEW[model], model + ' fibre count');
    assert.strictEqual(part.vendor, 'prysmian');
    assert.ok(part.sourceUrl.indexOf(SHEET) !== -1, model + ' cites the 36/48 sheet: ' + part.sourceUrl);
    assert.strictEqual(part.fiberStandard, 'G.657.A2');
    assert.deepStrictEqual(part.use, ['drop'], model + ' is a drop, like the rest of the family');
    const check = parts.validateSpec(part);
    assert.ok(check.ok, model + ' validates: ' + check.errors.join('; '));
  }
});

test('the 36/48 build is 24-position tubes, and the O-band is the same row', function () {
  const drop36 = registry.get('cable', 'g657a2-drop-36');
  // Ordering guide: "24F per buffer tube (36F will have 24 fibers in the Blue, and 12 fibers in the
  // Orange tube)" - so strand 25 opens tube 2, and strand 36 closes it at position 12.
  assert.strictEqual(drop36.fibersPerTube, 24);
  assert.strictEqual(fiber.tubeCount(36, drop36), 2, '36 / 24 = 2 tubes');
  assert.strictEqual(fiber.addressFor(24, drop36).label, 'T01-F24', '24 closes the blue tube');
  assert.strictEqual(fiber.addressFor(25, drop36).label, 'T02-F01', '25 opens the orange tube');
  assert.strictEqual(fiber.addressFor(25, drop36).tubeColor.name, 'orange');
  assert.strictEqual(fiber.addressFor(36, drop36).label, 'T02-F12', '36 closes the orange tube');
  // 48 is two full tubes of 24, addressed the same way from the same field.
  const drop48 = registry.get('cable', 'g657a2-drop-48');
  assert.strictEqual(drop48.fibersPerTube, 24);
  assert.strictEqual(fiber.tubeCount(48, drop48), 2, '48 / 24 = 2 tubes');
  assert.strictEqual(fiber.addressFor(48, drop48).label, 'T02-F24');
  // The stored attenuation row is the family's, including the O-band pair a BiDi circuit needs; the
  // sheet grades this build E1 (0.40/0.40/0.30), one step looser than the 1-24F sheet's E3, and the
  // note has to say so rather than let a reader take 0.35 as this sheet's ceiling.
  for (const model of Object.keys(NEW)) {
    const part = registry.get('cable', model);
    assert.deepStrictEqual(part.attenuationDbPerKm,
      { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 },
      model + ' carries the catalogue typical row');
    assert.ok(/E1/.test(part.notes), model + ' names the sheet grade E1');
    assert.ok(/0\.40/.test(part.notes) && /0\.30/.test(part.notes), model + ' quotes the E1 ceiling');
    assert.ok(/replace/i.test(part.notes) && /bought/i.test(part.notes),
      model + ' says the figures must be replaced with the cable actually bought');
    assert.strictEqual(part.drumM, 800, model + ' the 18 in reel the package table prints');
  }
});

test('a 25-to-36-strand span takes the 36F rung where it used to buy 48F loose tube', function () {
  const withNew = ['g652d-loose-96', 'g652d-loose-48', 'g657a2-drop-48', 'g657a2-drop-36',
    'g657a2-drop-24', 'g657a2-drop-12'];
  const before = ['g652d-loose-96', 'g652d-loose-48', 'g657a2-drop-24', 'g657a2-drop-12'];
  for (const pair of [[25, 'g657a2-drop-36'], [36, 'g657a2-drop-36']]) {
    assert.strictEqual(engine.design.cableForSpan(pair[0], 100, withNew, registry).model, pair[1],
      pair[0] + ' strands over 100 m');
  }
  // The rung is what changes the answer: 36 strands on the ladder without it is the duct cable.
  assert.strictEqual(engine.design.cableForSpan(36, 100, before, registry).model, 'g652d-loose-48',
    'before: a 36-strand 100 m riser bought the 48F loose tube');
  assert.strictEqual(engine.design.cableForSpan(36, 100, withNew, registry).model, 'g657a2-drop-36',
    'with the rung: one 36F flat drop, 36 of 36 fibres live');
});

test('37-to-48 strands reach the 48F rung, and lose a tie to a 48-fibre duct cable', function () {
  // The 48F rung and g652d-loose-48 carry the same fibre count, so cableFor's smallest-that-fits has
  // nothing to separate them but the model id, and g652d-loose-48 sorts first - the same limit the
  // 12F drop has against g652d-loose-12 (test/parts-flat-drop-ladder.test.js), asserted here rather
  // than glossed over: the row is reached on a ladder where it is the only 48-fibre rung, or by
  // naming it on the span.
  const dropOnly = ['g657a2-drop-48', 'g657a2-drop-36', 'g657a2-drop-24'];
  for (const pair of [[37, 'g657a2-drop-48'], [48, 'g657a2-drop-48']]) {
    assert.strictEqual(engine.design.cableForSpan(pair[0], 100, dropOnly, registry).model, pair[1],
      pair[0] + ' strands on a drop-only ladder');
  }
  const mixed = ['g652d-loose-96', 'g652d-loose-48', 'g657a2-drop-48'];
  assert.strictEqual(engine.design.cableForSpan(48, 100, mixed, registry).model, 'g652d-loose-48',
    'a tie on fibre count goes to the duct cable, by model id');
});

test('300 m still decides drop versus cable run, at both new counts', function () {
  // loose-96 is the only distribution rung here, so the 48F drop is unopposed at its own count and
  // the 300 m boundary is what the assertion is about.
  const withNew = ['g652d-loose-96', 'g657a2-drop-48', 'g657a2-drop-36'];
  assert.strictEqual(engine.design.cableForSpan(36, 300, withNew, registry).model, 'g657a2-drop-36',
    '300 m is a drop');
  assert.strictEqual(engine.design.cableForSpan(36, 301, withNew, registry).model, 'g652d-loose-96',
    '301 m is a cable run: the drop rung stays out of the BOM');
  assert.strictEqual(engine.design.cableForSpan(48, 300, withNew, registry).model, 'g657a2-drop-48');
  assert.strictEqual(engine.design.cableForSpan(48, 301, withNew, registry).model, 'g652d-loose-96');
});

test('the 1-to-24-fibre sheet still tops at 24 and no 8-fibre rung was invented', function () {
  const drop24 = registry.get('cable', 'g657a2-drop-24');
  assert.ok(/TLS-DS-A-602/.test(drop24.sourceUrl), 'the 24F rung keeps its own sheet: ' + drop24.sourceUrl);
  assert.strictEqual(registry.has('cable', 'g657a2-drop-8'), false,
    'neither sheet prints an 8-fibre build');
});

done();
