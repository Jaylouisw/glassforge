'use strict';
// The catalogue's XGS-PON roots were cards - xgs-pon-n2-8 and xgs-pon-n2-16 - and a plant is a tree with
// exactly one root (SPEC section 1), so a single splitter site (a school, one MDU, a business park) was
// drawn on eight ports it never lights, while the same vendor ships the OLT as a pluggable. This suite
// holds the new Cisco SFP-10G-OLT20-X row (parts/olt/sfp-10g-olt20-x.json) to the claims its notes make:
// the figures are class N2 rather than a vendor measurement dressed up as the class, 1:128 is a
// short-reach ratio and the two directions disagree about the same span, and one port is one splitter
// site. A future editor who changes a figure here should have to disagree with arithmetic, not history.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

const SFP = 'sfp-10g-olt20-x';

test('the row is class N2 field for field, one port', function () {
  const olt = registry.get('olt', SFP);
  assert.strictEqual(olt.pon, 'xgs-pon');
  assert.strictEqual(olt.class, 'N2');
  // G.9807.1 Table B.9.2: class N2 is 16..31 dB of ODN. The row's own budgetDb is what the class verdict
  // reads, so it must be the published 31, not a round number next to it.
  assert.strictEqual(olt.budgetDb, 31);
  assert.strictEqual(engine.parts.classBudgetDb('xgs-pon', 'N2'), 31);
  // Cisco data sheet Table 4, field for field: TX 4..7 dBm, RX -7..-28 dBm, i.e. sensitivity -28, overload -7.
  assert.strictEqual(olt.txPowerDbmMin, 4);
  assert.strictEqual(olt.txPowerDbmMax, 7);
  assert.strictEqual(olt.rxSensitivityDbm, -28);
  assert.strictEqual(olt.rxOverloadDbm, -7);
  assert.strictEqual(olt.ports, 1);
  assert.strictEqual(olt.maxSplitRatio, 128, 'the module advertises 1:128; the class verdict still has to light it');
  // Upstream pair: the XGS-PON ONT floor is +4.0 dBm, so 4.0 - (-28) = 32.0 dB against a 31 dB class - one
  // decibel of slack, the same slack xgs-pon-n2-16 carries, which is why this is the class and not a -26
  // dBm vendor receiver wearing an N2 label (that row would fail this arithmetic at 30.0 dB).
  const onts = registry.all('ont').filter(function (o) { return o.pon === 'xgs-pon'; });
  const floor = Math.min.apply(null, onts.map(function (o) { return o.txPowerDbmMin; }));
  close(floor - olt.rxSensitivityDbm, 32.0, 0.001, 'ONT launch floor into the OLT receiver');
  assert.ok(/B\.9\.3/.test(olt.notes) && /B\.9\.4/.test(olt.notes), 'the notes cite the class tables');
  assert.ok(/^https:\/\//.test(olt.sourceUrl), olt.sourceUrl);
  assert.ok(/Cisco/.test(olt.notes), 'the notes name the sheet the figures came from');
});

test('1:128 over 20 km is marginal downstream and failing upstream', function () {
  // The same ODN, two windows: the point of the row's longest note. plc-1x128-sca is 21.07 dB of split
  // plus 2.73 dB of excess = 23.80 dB, two fusion splices 0.20, two SC/APC matings 0.60.
  // Downstream 1490 nm: 20 km x 0.22 = 4.40 -> 23.80 + 4.40 + 0.80 = 29.00 dB, and 4.0 - (-28.0) = 32.0
  // of receiver, so 3.00 dB of headroom: inside the 31 dB class by 2 dB, at the 3 dB margin.
  // Upstream 1310 nm: 20 km x 0.35 = 7.00 -> 23.80 + 7.00 + 0.80 = 31.60 dB, 0.40 dB of headroom, and
  // 0.60 dB outside the class. A budget that reads one direction calls this span marginal and ships it.
  const plant = function (wavelength, direction) {
    return {
      olt: { model: SFP }, ont: { model: 'xgs-pon-ont-1xge' }, wavelength: wavelength,
      direction: direction, spans: [{ cable: 'g652d-loose-12', lengthM: 20000 }],
      splitters: [{ model: 'plc-1x128-sca' }], splices: 2, connectors: 2
    };
  };
  const down = budget.opticalBudget(plant('1490'), registry);
  close(down.odnLossDb, 29.0, 0.001, '23.80 + 4.40 + 0.80 at 1490 nm');
  close(down.headroomDb, 3.0, 0.001, '4.0 dBm launch into -28.0 dBm');
  assert.strictEqual(down.verdict, 'marginal', 'downstream alone would ship this span');

  const up = budget.opticalBudget(plant('1310', 'up'), registry);
  close(up.odnLossDb, 31.6, 0.001, '23.80 + 7.00 + 0.80 at 1310 nm');
  close(up.headroomDb, 0.4, 0.001, 'above the -28 dBm receiver by 0.4 dB');
  assert.strictEqual(up.verdict, 'fail', 'the direction that decides the span');
  assert.ok(up.odnLossDb - 31 > 0, 'and it is outside the class as well: ' + up.odnLossDb + ' > 31');

  // At 12 km the arithmetic is 23.80 + 2.64 + 0.80 = 27.24 downstream and 23.80 + 4.20 + 0.80 = 28.80 up:
  // 4.76 and 3.20 dB of headroom, both marginal, both inside the class. That is the notes' "about a
  // 12.6 km site" - the ratio is usable, the reach is what it costs.
  const near = budget.opticalBudget(Object.assign(plant('1310', 'up'), {
    spans: [{ cable: 'g652d-loose-12', lengthM: 12000 }]
  }), registry);
  close(near.odnLossDb, 28.8, 0.001, '23.80 + 4.20 + 0.80 at 12 km');
  close(near.headroomDb, 3.2, 0.001, 'inside the 3 dB margin');
  assert.notStrictEqual(near.verdict, 'fail');
});

test('one port is one splitter site, and the refusal names the row', function () {
  const estate = function (n) {
    const points = [];
    for (let i = 0; i < n; i++) points.push({ label: 'H' + (i + 1), lat: 51.5 + i * 0.0004, lon: -0.1 });
    return points;
  };
  const opts = {
    headEnd: { lat: 51.49, lon: -0.1 }, technology: 'pon',
    pon: { olt: SFP, ont: 'xgs-pon-ont-1xge', ratios: [16] }
  };
  // Twelve houses at 1:16 is one splitter site: feasible on the single port, which is the design this
  // row exists for (xgs-pon-n2-8 would have billed seven unused ports).
  const small = engine.design.synthesise(estate(12), opts, registry);
  assert.ok(small.ok, 'a twelve-house XGS estate designs on one port: ' + JSON.stringify(
    small.candidates.map(function (c) { return [c.feasible, (c.reasons || []).slice(0, 2)]; })));
  const site = small.candidates[0];
  assert.strictEqual(site.feasible, true);
  assert.strictEqual(site.metrics.splitters, 1, 'one splitter site, one port');

  // Forty houses at 1:16 is three sites; the port limit refuses it by name rather than silently dropping
  // two sites onto the tree.
  const town = engine.design.synthesise(estate(40), opts, registry);
  assert.strictEqual(town.ok, false, 'three sites cannot hang off one pluggable port');
  assert.strictEqual(town.candidates[0].feasible, false);
  assert.ok(town.candidates[0].reasons.indexOf('the plant needs 3 PON port(s) - 3 splitter sites, one fibre each - but ' + SFP + ' has 1: feed one site from another splitter, which spends one port for the pair, or name an OLT with at least 3 ports') !== -1,
    JSON.stringify(town.candidates[0].reasons));
});

test('a short spur overloads the ONT and the budget asks for a pad, not reach', function () {
  // Class N2 assumes at least 16 dB of ODN. 200 m, one 1:8 cassette (9.03 + 1.47 = 10.50 dB), two matings
  // 0.60, 200 m of fibre 0.04 -> 11.14 dB, so the ONT sees 4.00 - 11.14 = -7.14 dBm against its -9 dBm
  // overload: too loud, and the verdict has to say pad. Adding reach never fixes this.
  const short = budget.opticalBudget({
    olt: { model: SFP }, ont: { model: 'xgs-pon-ont-1xge' }, wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 200 }],
    splitters: [{ model: 'plc-1x8-sca' }], splices: 0, connectors: 2
  }, registry);
  close(short.odnLossDb, 11.14, 0.01, '10.50 + 0.60 + 0.04');
  close(short.rxPowerDbm, -7.14, 0.01, '4.00 dBm launch minus the ODN');
  assert.strictEqual(short.verdict, 'fail');
  assert.ok(/pad/.test(short.reasons.join(' ')), 'the refusal offers a pad: ' + short.reasons.join(' '));
});

done();
