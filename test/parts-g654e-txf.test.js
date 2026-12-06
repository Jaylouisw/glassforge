'use strict';
// The site-to-site lane is live (engine/link.js) and budgets its legs at 1550 nm, but every cable the
// catalogue could name was a G.652.D typical of 0.21 dB/km - so an 80 km long-reach link was priced
// against glass nobody installs on a long-haul span, and the 3.2 dB an ultra-low-loss fibre buys was
// simply not in the catalogue. This suite holds the new G.654.E row to three things a future editor
// can get wrong: its one published window, the arithmetic that makes it worth having, and the refusal
// that follows from G.654.E's cutoff - a fibre that cannot carry 1310 or 1490 must not be given a
// figure at either "for symmetry", because budget.cableAttenuation would then spend a loss on light
// that never propagates.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

const ZX = { model: 'sfp-1g-zx-80km' };

test('the G.654.E row publishes 1550 nm and only 1550 nm', function () {
  const cable = registry.get('cable', 'g654e-txf-12');
  assert.strictEqual(cable.fiberStandard, 'G.654.E');
  assert.strictEqual(cable.fiberCount, 12, "the ladder's floor rung, the twin of g652d-loose-12");
  // Corning PI-1433-AEN: maximum attenuation 1550 nm <= 0.17 dB/km. A maximum, not a typical - the
  // notes have to keep saying so, or the next editor "corrects" it to the 0.156 a rival publishes and
  // prices this cable better than the one being bought.
  assert.strictEqual(cable.attenuationDbPerKm['1550'], 0.17);
  assert.deepStrictEqual(Object.keys(cable.attenuationDbPerKm), ['1550'],
    'G.654.E cutoff is <= 1520 nm: 1310 and 1490 do not propagate, so a figure at either is fabricated');
  assert.ok(/^https:\/\//.test(cable.sourceUrl), cable.sourceUrl);
  assert.ok(cable.notes.indexOf('MAXIMUM') !== -1, 'the notes say what kind of figure 0.17 is');
  assert.ok(cable.notes.indexOf('PI-1433') !== -1, 'the notes name the sheet: ' + cable.notes.slice(0, 120));
});

test('80 km of ZX reads 8.3 dB of headroom on G.654.E where G.652.D reads 5.1', function () {
  // 80 km x 0.17 = 13.6 dB of fibre, 5 fusion splices x 0.1 = 0.5, 2 SC/APC pairs x 0.3 = 0.6 -> 14.7
  const txf = budget.pointToPoint({ headEnd: ZX, cpe: ZX, spans: [{ cable: 'g654e-txf-12', lengthM: 80000 }],
    splices: 5, connectors: 2 }, registry);
  close(txf.odnLossDb, 14.7, 0.001, 'ODN loss on G.654.E at 80 km');
  close(txf.rxPowerDbm, -14.7, 0.001, 'receive power from a 0 dBm launch floor');
  close(txf.headroomDb, 8.3, 0.001, 'headroom against the -23 dBm sensitivity');
  assert.strictEqual(txf.verdict, 'ok');

  // The same span on the catalogue's G.652.D typical: 80 x 0.21 = 16.8 -> 17.9 dB, 5.1 dB of headroom.
  // The difference is 3.2 dB, more than the default margin, and it is exactly 80 x 0.04.
  const g652 = budget.pointToPoint({ headEnd: ZX, cpe: ZX, spans: [{ cable: 'g652d-loose-12', lengthM: 80000 }],
    splices: 5, connectors: 2 }, registry);
  close(g652.odnLossDb, 17.9, 0.001, 'ODN loss on G.652.D at 80 km');
  close(g652.headroomDb, 5.1, 0.001, 'headroom on G.652.D');
  close(txf.headroomDb - g652.headroomDb, 3.2, 0.001, '80 km x (0.21 - 0.17)');
});

test('the row is worth buying because it turns a marginal 80 km link ok', function () {
  // Ten splices and two matings: 10 x 0.1 + 2 x 0.3 = 1.6 dB.
  // G.652.D: 16.8 + 1.6 = 18.4 -> 4.6 dB of headroom, inside the margin but short of the ok band
  // (margin + 2 = 5), so the engine calls it marginal.
  const g652 = budget.pointToPoint({ headEnd: ZX, cpe: ZX, spans: [{ cable: 'g652d-loose-12', lengthM: 80000 }],
    splices: 10, connectors: 2 }, registry);
  close(g652.headroomDb, 4.6, 0.001, 'G.652.D headroom');
  assert.strictEqual(g652.verdict, 'marginal', 'the verdict this row exists to change');
  // G.654.E: 13.6 + 1.6 = 15.2 -> 7.8 dB.
  const txf = budget.pointToPoint({ headEnd: ZX, cpe: ZX, spans: [{ cable: 'g654e-txf-12', lengthM: 80000 }],
    splices: 10, connectors: 2 }, registry);
  close(txf.odnLossDb, 15.2, 0.001, 'G.654.E ODN loss');
  close(txf.headroomDb, 7.8, 0.001, 'G.654.E headroom');
  assert.strictEqual(txf.verdict, 'ok');
});

test('a PON budget on this cable is refused by name at 1490 and at 1310', function () {
  const pon = { olt: { model: 'gpon-c-plus-8' }, ont: { model: 'gpon-ont-4ge' },
    spans: [{ cable: 'g654e-txf-12', lengthM: 5000 }], splices: 2, connectors: 2 };
  const down = 'cable "g654e-txf-12" publishes no attenuation at 1490 nm (it publishes 1550 nm)' +
    ' - refusing to assume a fibre loss';
  assert.throws(function () { budget.opticalBudget(pon, registry); },
    function (err) { return err.message === down; },
    'a downstream budget must name the cable, the window it wanted and the window published');
  assert.throws(function () { budget.opticalBudget(Object.assign({}, pon, { direction: 'up' }), registry); },
    function (err) { return err.message.indexOf('no attenuation at 1310 nm') !== -1; });

  // And the refusal is the window, not the cable: the same span budgeted at 1550 is answered. It fails
  // - a 5 km span is nothing like a PON - but it is a verdict, not a throw, which is what tells a
  // reader the row is usable and the PON is what does not fit.
  const at1550 = budget.opticalBudget(Object.assign({}, pon, { wavelength: 1550 }), registry);
  close(at1550.odnLossDb, 1.65, 0.001, '5 km x 0.17 = 0.85, 2 splices 0.2, 2 pairs 0.6');
  assert.strictEqual(at1550.verdict, 'fail');
});

test('a design whose ladder is this cable is infeasible with the reason, not a crash', function () {
  const demand = [
    { id: 'h1', lat: 51.5000, lon: -0.1000 },
    { id: 'h2', lat: 51.5000, lon: -0.1006 }
  ];
  const r = engine.design.synthesise(demand, { headEnd: { id: 'he', lat: 51.4994, lon: -0.1000 },
    technology: 'pon', ladder: ['g654e-txf-12'], pon: { ratios: [8] } }, registry);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.best, null);
  const why = r.candidates[0].reasons.join(' | ');
  assert.ok(why.indexOf('g654e-txf-12') !== -1, why);
  assert.ok(why.indexOf('1490 nm') !== -1, why);
});

test('naming this row beside its G.652.D twin does not hijack a 12-fibre span', function () {
  // cableFor answers with the smallest cable that fits and breaks ties on plain string order, and
  // 'g652d-loose-12' sorts before 'g654e-txf-12'. The ADSS pair taught the opposite lesson - there the
  // aerial row wins every tie - so this is asserted rather than assumed.
  const both = engine.design.cableForSpan(12, 2000, ['g652d-loose-12', 'g654e-txf-12'], registry);
  assert.strictEqual(both.model, 'g652d-loose-12');
  const alone = engine.design.cableForSpan(2, 2000, ['g654e-txf-12'], registry);
  assert.strictEqual(alone.model, 'g654e-txf-12', 'a 2-fibre long span on the ladder floor is this row');
});

test('with no drumM the BOM prints the 2000 m default as its own assumption', function () {
  const calc = engine.length.cableToBuy({ routeM: 60000, cableModel: 'g654e-txf-12' });
  // 60 km + 3% overlength = 61.8 km of design length; 61.8 / 2.0 = 30.9 -> 31 drums, 62,000 m.
  close(calc.designM, 61800, 0.001, 'design length with the default 3% overlength');
  assert.strictEqual(calc.drumM, 2000, 'the engine default, not a putup the fibre sheet publishes');
  assert.strictEqual(calc.drums, 31);
  assert.strictEqual(calc.purchaseM, 62000);
});

done();
