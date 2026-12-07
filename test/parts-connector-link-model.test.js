'use strict';
// gh#319 taught `engine/link.js` to read `connectorModel`: before it, a site-to-site circuit charged
// the default sc-apc pair and printed `sc-apc` on the order whatever the caller asked for. Six
// connector rows still say the opposite in their notes - "link design takes no connector model", "not
// link design, that is an engine change" - so a buyer was told a row could not be used on the plant
// this engine is built for. This suite drives an active link with each row and holds the corrected
// notes to what the engine actually does, because the sentence and the budget have to agree.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

// The fixture `test/link-budget-models.test.js` uses: a 1384.41 m corridor with one tee, so one
// interior joint, one fusion splice and the default two connector matings on the leg.
const A = { name: 'A', lat: 51.5000, lon: -0.1000 };
const B = { name: 'B', lat: 51.5000, lon: -0.0800 };
const TEE = { edges: [
  { id: 'a-x', coords: [p(51.5000, -0.1000), p(51.5000, -0.0900)] },
  { id: 'x-b', coords: [p(51.5000, -0.0900), p(51.5000, -0.0800)] },
  { id: 'x-y', coords: [p(51.5000, -0.0900), p(51.5100, -0.0900)] }
] };

function onTee(connectorModel) {
  return link.design({ sites: { a: A, b: B }, network: TEE,
    optics: { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' },
    protection: 'single', connectorModel: connectorModel }, registry);
}

// The rows whose notes claimed a site-to-site link could not name them. Every one is a multi-fibre
// ferrule, which is exactly the plant a DC-to-DC circuit is: MPO trunks and the UPC patch cords the
// catalogue's optics declare.
const LINK_NAMED_ROWS = ['mpo-12-apc', 'mpo-12-apc-lowloss', 'mpo-16-apc-lowloss',
  'mpo-24-apc-lowloss', 'lc-upc', 'lc-upc-lowloss'];

test('a site-to-site link budgets and orders every connector row it is handed', function () {
  for (const model of LINK_NAMED_ROWS) {
    const row = registry.get('connector', model);
    assert.ok(row, model + ' is in the catalogue');
    const result = onTee(model);
    assert.strictEqual(result.bom.connectors.model, model,
      model + ' is on the purchase order, not sc-apc');
    const line = result.legs[0].budget.breakdown.filter(function (b) {
      return b.kind === 'connector';
    })[0];
    assert.ok(line, model + ' has a connector line in the breakdown');
    assert.strictEqual(line.label, '2 x ' + model + ' connector');
    // Fibre 1384.41 m x 0.21 dB/km = 0.2907 dB; one fusion splice 0.10 dB; two matings of the row's
    // lossDb. mpo-12-apc: 0.20 x 2 = 0.40, so 0.2907 + 0.10 + 0.40 = 0.7907 -> 0.791 dB.
    const expected = 0.2907 + 0.10 + 2 * row.lossDb;
    close(result.legs[0].budget.odnLossDb, expected, 0.002,
      model + ' charges 2 x ' + row.lossDb + ' dB');
  }
});

test('the connector notes no longer say a circuit cannot name the row', function () {
  // The stale wording that told a buyer to budget through budget.pointToPoint only, or to change the
  // engine, after gh#319 had already wired the model through `engine/link.js`.
  const STALE = ['takes no connector model', 'takes only a connector count',
    'ignores a named model', 'still budgets the default sc-apc', 'still charges sc-apc'];
  for (const model of LINK_NAMED_ROWS) {
    const note = registry.get('connector', model).notes;
    for (const phrase of STALE) {
      assert.strictEqual(note.indexOf(phrase), -1, model + ' still claims "' + phrase + '"');
    }
    assert.ok(note.indexOf('connectorModel') !== -1,
      model + ' names the option a link design reads');
  }
});

done();
