'use strict';
// The XGS-PON OLT ladder was class N1 at sixteen ports, N2 at eight, E1 and E2 at sixteen. A plant is a
// tree with exactly one root (SPEC §1), so an N2 site that needs nine to sixteen PON ports had no row to
// stand on: xgs-pon-n2-8 refuses it by name, and the only sixteen-port XGS-PON rows are E1 (33 dB) and E2
// (35 dB) against N2's 31 - 2 dB and 4 dB of ODN loss, and of launch floor, the bought N2 card never
// buys. xgs-pon-n2-16 is that row: the eight-port N2 card's optics, sixteen ports.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// Everything about an N2 card except how many ports it carries. A port-count variant that moved any of
// these would be a different part wearing the same class name.
const CLASS_FIELDS = ['pon', 'class', 'txPowerDbmMin', 'txPowerDbmMax', 'rxSensitivityDbm',
  'rxOverloadDbm', 'budgetDb', 'maxSplitRatio'];

test('xgs-pon-n2-16 is the N2 card at sixteen ports, with no optical figure moved', function () {
  const row = registry.get('olt', 'xgs-pon-n2-16');
  const eight = registry.get('olt', 'xgs-pon-n2-8');
  for (const field of CLASS_FIELDS) {
    assert.deepStrictEqual(row[field], eight[field], field + ' must not drift from the 8-port N2 card');
  }
  assert.strictEqual(row.kind, 'olt');
  assert.strictEqual(row.model, 'xgs-pon-n2-16', 'model equals the filename');
  assert.strictEqual(row.ports, 16);
  assert.ok(/^https:\/\//.test(row.sourceUrl || ''), 'an OLT row that sets a class budget names its source');
  assert.ok(/G\.9807\.1/.test(row.notes), 'notes name the recommendation the class figures come from');
  assert.ok(/replace/i.test(row.notes),
    'the caveat that a class figure is not the bought card travels with the row');
});

test('sixteen ports is the floor of the N2 rung, and the rung above it is the 32-port chassis', function () {
  const fits = registry.all('olt').filter(function (o) {
    return o.pon === 'xgs-pon' && o.class === 'N2' && o.ports >= 12;
  }).sort(function (a, b) {
    return a.ports - b.ports || (a.model < b.model ? -1 : 1);
  });
  // This used to require xgs-pon-n2-16 to sort first by model name, when it was the only N2 row at
  // sixteen ports. The Adtran SDX 6320 (adtran-sdx-6320-xgs-n2-16) is a second 16-port N2 chassis and
  // sorts ahead of it alphabetically, so the claim that still measures something is that no N2 row
  // sits below sixteen ports and that the next rung up is the 32-port chassis of the same class -
  // not which vendor wins a tie on the name.
  const sixteen = fits.filter(function (o) { return o.ports === 16; }).map(function (o) { return o.model; });
  assert.ok(sixteen.indexOf('xgs-pon-n2-16') >= 0, 'the generic sixteen-port row: ' + sixteen.join(', '));
  assert.ok(sixteen.indexOf('adtran-sdx-6320-xgs-n2-16') >= 0, 'and the Adtran chassis beside it');
  assert.strictEqual(fits[0].ports, 16, 'sixteen ports is the smallest N2 row at twelve or more');
  // This used to require the rung above sixteen to be xgs-pon-n2-32 by name, when it was the only N2
  // row at thirty-two ports. The Calix E7-2 XG1601 (calix-e7-2-xg1601-xgs-n2-32) is a second 32-port N2
  // chassis and sorts ahead of it alphabetically, so the claim that still measures something is that the
  // next rung carries thirty-two ports and that every row on it moves no figure but ports - not which
  // vendor wins a tie on the name.
  const next = fits.filter(function (o) { return o.ports > 16; })[0];
  assert.deepStrictEqual(next.ports, 32, 'the next rung up carries thirty-two ports');
  const thirtyTwo = fits.filter(function (o) { return o.ports === 32; }).map(function (o) { return o.model; });
  assert.ok(thirtyTwo.indexOf('xgs-pon-n2-32') >= 0, 'the generic 32-port chassis: ' + thirtyTwo.join(', '));
  assert.ok(thirtyTwo.indexOf('calix-e7-2-xg1601-xgs-n2-32') >= 0, 'and the Calix chassis beside it');
  for (const row of fits.filter(function (o) { return o.ports === 32; })) {
    for (const field of CLASS_FIELDS) {
      assert.deepStrictEqual(row[field], fits[0][field],
        'the rung above moves no figure but ports: ' + row.model + ' ' + field);
    }
  }
});

// 140 addresses on a 17 x 9 grid at 0.0014/0.0021 deg steps, 1:32 -> thirteen splitter sites: 8
// ports too few. The count has moved with each clustering fix (twelve, fifteen, fourteen, now thirteen);
// the claim is the port count, not the site count, and the test reads the count off the design.
/** 140 addresses on a 17 x 9 grid, 1:32 splitters -> thirteen splitter sites: 8 ports too few. */
function estate(n) {
  const demand = [];
  for (let i = 0; i < n; i++) {
    demand.push({ id: 'h' + i, lat: 51.5 + (i % 17) * 0.0014, lon: -0.1 + Math.floor(i / 17) * 0.0021 });
  }
  return demand;
}

const HEAD_END = { id: 'he', lat: 51.5, lon: -0.1005 };

function designOn(oltModel) {
  return engine.design.synthesise(estate(140), {
    headEnd: HEAD_END,
    technology: 'pon',
    pon: { ratios: [32], olt: oltModel, ont: 'xgs-pon-ont-1xge' }
  }, registry);
}

test('an estate needing nine to sixteen PON ports is refused by the 8-port card by name and designed on the 16-port one', function () {
  const sixteen = designOn('xgs-pon-n2-16');
  const best = sixteen.best;
  assert.ok(best, 'the 16-port card must design an estate over eight sites: ' + sixteen.notes.join('; '));
  const sites = best.metrics.splitters;
  assert.ok(sites > 8 && sites <= 16, 'a site count between the two rows, got ' + sites);

  const eight = designOn('xgs-pon-n2-8');
  assert.strictEqual(eight.best, null, '8 ports cannot serve ' + sites + ' splitter sites');
  assert.ok(eight.notes.join(' ').indexOf('the plant needs ' + sites + ' PON port(s) - ' + sites + ' splitter sites, one fibre each - but xgs-pon-n2-8 has 8: feed one site from another splitter, which spends one port for the pair, or name an OLT with at least ' + sites + ' ports') !== -1,
    'the refusal names the port shortage: ' + eight.notes.join('; '));

  const candidate = sixteen.candidates[0];
  assert.strictEqual(candidate.feasible, true);
  assert.strictEqual(candidate.settings.ponPortsNeeded, sites);
  assert.strictEqual(candidate.metrics.splitters, sites);
  assert.strictEqual(candidate.metrics.onts, 140);
  const portReasons = candidate.reasons.filter(function (r) { return /PON port/.test(r); });
  assert.strictEqual(portReasons.length, 0, 'no port shortage on a 16-port card');
});
test('the extra ports do not buy another class: the same ODN reads 31 dB, not 33 or 35', function () {
  const base = {
    ont: { model: 'xgs-pon-ont-1xge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-24', lengthM: 9000 }],
    splitters: [{ model: 'plc-1x32-sca' }],
    splices: 2,
    connectors: 2
  };
  const n2 = engine.budget.opticalBudget(Object.assign({}, base, { olt: { model: 'xgs-pon-n2-16' } }), registry);
  // 9.0 km x 0.22 = 1.98; 2 splices x 0.10 = 0.20; 2 connector pairs x 0.30 = 0.60; plc-1x32 = 17.10
  // -> ODN 19.88 dB; 31 - 19.88 = 11.12 dB of class headroom.
  close(n2.odnLossDb, 19.88, 0.001, 'ODN loss (1.98 + 0.20 + 0.60 + 17.10)');
  close(n2.classHeadroomDb, 11.12, 0.01, 'class headroom against the N2 31 dB budget');
  assert.strictEqual(n2.verdict, 'ok');

  const e1 = engine.budget.opticalBudget(Object.assign({}, base, { olt: { model: 'xgs-pon-e1-16' } }), registry);
  close(e1.classHeadroomDb - n2.classHeadroomDb, 2, 0.001,
    '33 dB - 31 dB: the 2 dB a class E1 card buys and an N2 card does not');

  const e2 = engine.budget.opticalBudget(Object.assign({}, base, { olt: { model: 'xgs-pon-e2-16' } }), registry);
  close(e2.classHeadroomDb - n2.classHeadroomDb, 4, 0.001,
    '35 dB - 31 dB: the 4 dB a class E2 card buys, and the figure a sixteen-port N2 site used to be designed against');
});

done();
