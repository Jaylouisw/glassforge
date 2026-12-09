'use strict';
// The NAP rows' notes described the chooser the engine had before gh#132 and the ladder it had before
// gh#344, so a planner read that a 12-, 24- or 32-drop box could only be named by hand. Both claims were
// false on main at 291da30: `closureForDegree` has not existed since gh#132 (which replaced tree degree
// with the cables entering the box, `closureForCables`), and CLOSURE_LADDER has named all five NAP rows
// since gh#344.
//
// These assertions pin the two facts the notes now carry: the chooser they cite is the engine's, and a
// PON splitter site's closure is still the two-cable box - feeder legs plus the 1 m tail - not the
// 32-drop box a hand-drawn NAP names.
const fs = require('fs');
const path = require('path');
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const CLOSURES = path.join(__dirname, '..', 'parts', 'closure');

test('no NAP note names a closure chooser the engine does not have', function () {
  // `closureForDegree` answered by tree degree and fell through to a four-port in-line mufa; a note that
  // still cites it sends the reader to a function that is not in the file.
  assert.strictEqual(engine.design.closureForDegree, undefined, 'the deleted chooser is not exported');
  const files = fs.readdirSync(CLOSURES).filter(function (f) { return /\.json$/.test(f); });
  const stale = files.filter(function (f) {
    const part = JSON.parse(fs.readFileSync(path.join(CLOSURES, f), 'utf8'));
    return part.type === 'nap' && /closureForDegree/.test(part.note || part.notes || '');
  });
  assert.deepStrictEqual(stale, [], 'NAP notes citing a deleted function: ' + stale.join(', '));
});

test('a 1:32 splitter site is still boxed in a nap-8, not a nap-32', function () {
  const demand = [];
  for (let i = 0; i < 32; i++) {
    demand.push({ id: 'h' + i, label: 'h' + i, lat: 52 + i * 0.0002, lon: 4 + (i % 4) * 0.0003 });
  }
  const out = engine.design.synthesise(demand, {
    headEnd: { lat: 52.0, lon: 4.0 }, technology: 'pon', pon: { ratios: [32] }, includeAllPlants: true
  }, registry);
  assert.strictEqual(out.ok, true, 'the 1:32 design ran');
  const pon = out.candidates.filter(function (c) { return c.technology === 'pon'; })[0];
  assert.ok(pon && pon.plant, 'the PON candidate carries its plant');
  const site = pon.plant.nodes.filter(function (n) { return /^fc-/.test(n.id); })[0];
  assert.ok(site, 'the splitter site carries a feeder closure: ' +
    pon.plant.nodes.map(function (n) { return n.id; }).slice(0, 3).join(', '));
  const cables = pon.plant.spans.filter(function (s) { return s.from === site.id || s.to === site.id; });
  // A feeder in and a 1 m splitter tail out - two cables whatever the split ratio, because the drops
  // leave the splitter, not this box.
  assert.strictEqual(cables.length, 2, 'cables into the site closure: ' +
    cables.map(function (s) { return s.purpose || s.id; }).join(', '));
  assert.strictEqual(site.model, 'nap-8', 'the site closure: ' + site.model);
});
