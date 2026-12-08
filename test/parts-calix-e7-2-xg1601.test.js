'use strict';
// A Calix XGS-PON plant had no root: the catalogue's only Calix row was calix-e9-2-gp1611-bplus-32, a
// CO-grade E9-2 at class B+. This suite pins the row's four claims - the shelf capacity, the class N2
// budget on a measured plant, and the overload refusal a short feeder out of it produces by name.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const MODEL = 'calix-e7-2-xg1601-xgs-n2-32';

test('the row is a 32-port XGS-PON class N2 shelf, and says where its figures came from', function () {
  const row = registry.get('olt', MODEL);
  assert.strictEqual(row.kind, 'olt');
  assert.strictEqual(row.model, MODEL, 'model equals the filename');
  assert.strictEqual(row.pon, 'xgs-pon');
  assert.strictEqual(row.class, 'N2');
  assert.strictEqual(row.ports, 32, 'two cards x sixteen dual-density XGS-PON ODNs');
  assert.strictEqual(row.maxSplitRatio, 128);
  assert.strictEqual(row.budgetDb, 31, 'the published class N2 budget');
  assert.ok(/^https:\/\//.test(row.sourceUrl || ''), 'a row that sets a class budget names its source');
  assert.ok(/G\.9807\.1/.test(row.notes), 'notes name the recommendation the class figures come from');
  assert.ok(/replace/i.test(row.notes), 'the caveat that a class figure is not the bought card travels with the row');
});

test('capacity reads the shelf: 32 x 128 = 4096 ONTs', function () {
  const plant = {
    nodes: [
      { id: 'root', type: 'olt', model: MODEL, lat: 0, lon: 0 },
      { id: 'o1', type: 'ont', model: 'xgs-pon-ont-1xge', lat: 0.001, lon: 0.001 }
    ],
    spans: []
  };
  const capacity = engine.network.capacity(plant, registry);
  assert.deepStrictEqual(capacity.problems, []);
  assert.strictEqual(capacity.ports, 32);
  assert.strictEqual(capacity.theoreticalMaxOnts, 4096);
});

// 12.0 km g652d-loose-12 @ 1490 nm: 12 x 0.22 = 2.64; plc-1x32-sca 15.05 + 2.05 excess = 17.10;
// 4 fusion splices x 0.10 = 0.40; 2 connector pairs x 0.30 = 0.60  ->  ODN 20.74 dB.
// Receive 4.0 - 20.74 = -16.74 dBm; headroom 11.26 dB against the ONT's -28.0 dBm;
// class headroom 31 - 20.74 = 10.26 dB.
test('the class N2 budget on a 32-split plant: 20.74 dB of ODN, 10.26 dB of class headroom, ok', function () {
  const r = engine.budget.opticalBudget({
    olt: { model: MODEL },
    ont: { model: 'xgs-pon-ont-1xge' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 12000 }],
    splitters: [{ model: 'plc-1x32-sca' }],
    splices: 4,
    connectors: 2
  }, registry);
  close(r.odnLossDb, 20.74, 0.001, 'ODN loss (2.64 + 17.10 + 0.40 + 0.60)');
  close(r.rxPowerDbm, -16.74, 0.001, 'receive power at the 4.0 dBm launch floor');
  close(r.headroomDb, 11.26, 0.001, 'receiver headroom against the ONT sensitivity');
  close(r.classHeadroomDb, 10.26, 0.001, 'class headroom against the 31 dB budget');
  assert.strictEqual(r.verdict, 'ok');
});

// Nothing in the plan refuses a span shorter than class N2's own 16 dB floor; the budget asks for a pad.
// 12 km with no splitter is 3.24 dB of ODN (2.64 + 0.60), so 4.0 - 3.24 = 0.76 dBm at an ONT whose
// overload point is -9.0 dBm.
test('a feeder with no splitter is refused on overload and asks for a pad by size', function () {
  const r = engine.budget.opticalBudget({
    olt: { model: MODEL },
    ont: { model: 'xgs-pon-ont-1xge' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 12000 }],
    splices: 0,
    connectors: 2
  }, registry);
  close(r.odnLossDb, 3.24, 0.001, 'ODN loss with no splitter (2.64 + 0.60)');
  close(r.rxPowerDbm, 0.76, 0.001, '0.76 dBm is far above the ONT overload');
  assert.strictEqual(r.verdict, 'fail');
  const reason = (r.reasons || []).join(' ');
  assert.ok(/overload/i.test(reason), 'the refusal names overload: ' + reason);
  assert.ok(/13 dB/.test(reason), 'and sizes the pad it wants: ' + reason);
});

done();
