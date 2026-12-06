'use strict';
// The Nokia XS-2426G-B: the catalogue's first XGS-PON ONT that is a residential gateway rather than a
// single-port SFU. Its optics are the class N ONU window G.9807.1 prints, so the row buys a product
// name and four LAN ports - not a decibel - and the short tail it fails on is the overload point.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

test('the XS-2426G-B publishes the class N ONU window and four LAN ports', function () {
  // G.9807.1 class N ONU: +4..+9 dBm launch, -28 dBm sensitivity, -9 dBm overload.
  const ont = registry.get('ont', 'nokia-xs-2426g-b');
  assert.strictEqual(ont.pon, 'xgs-pon', 'the gateway is an XGS-PON ONT');
  assert.strictEqual(ont.txPowerDbmMin, 4, 'launch floor is +4 dBm');
  assert.strictEqual(ont.txPowerDbmMax, 9, 'launch ceiling is +9 dBm');
  assert.strictEqual(ont.rxSensitivityDbm, -28, 'sensitivity is -28 dBm');
  assert.strictEqual(ont.rxOverloadDbm, -9, 'overload is -9 dBm');
  // The data sheet's interface list: three 10/100/1000 RJ-45 and one 100M/1G/2.5G RJ-45. The two POTS
  // ports are not LAN ports and are not in the map - the same rule nokia-g-440g-a follows.
  assert.deepStrictEqual(ont.ports, { ge: 3, '2.5ge': 1 }, 'three GE and one 2.5G port: ' + JSON.stringify(ont.ports));
  assert.strictEqual(ont.ports.ge + ont.ports['2.5ge'], 4, 'four LAN ports reach the BOM');
  assert.ok(/^https:\/\/onestore\.nokia\.com\//.test(ont.sourceUrl), 'cites Nokia: ' + ont.sourceUrl);
});

test('the gateway budgets exactly like the single-port SFUs it joins', function () {
  // One ODN for all three rows: 1 km of g652d-loose-12 at 0.22 dB/km = 0.22 dB under an xgs-pon-n2-8.
  const rows = ['nokia-xs-2426g-b', 'nokia-xs-010x-q', 'xgs-pon-ont-1xge'].map(function (model) {
    return { model: model, r: budget.opticalBudget({
      olt: { model: 'xgs-pon-n2-8' }, ont: { model: model },
      wavelength: '1490', spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }], splices: 0, connectors: 0
    }, registry) };
  });
  for (const row of rows) {
    // 4 dBm - 0.22 dB = 3.78 dBm at the receiver, 12.78 dB above a -9 dBm overload point; the pad is
    // the card's 7 dBm ceiling minus -9 dBm = 16 dB.
    assert.strictEqual(row.r.odnLossDb, 0.22, row.model + ': 1.0 km x 0.22 dB/km = 0.22 dB');
    assert.strictEqual(row.r.rxPowerDbm, 3.78, row.model + ': 4 dBm - 0.22 dB = 3.78 dBm');
    assert.strictEqual(row.r.verdict, 'fail', row.model + ': 3.78 dBm overdrives a -9 dBm receiver');
    assert.ok(row.r.attenuator && row.r.attenuator.padDb === 16, row.model + ': pad 7 - (-9) = 16 dB');
    // 31 dB class - 0.22 dB ODN = 30.78 dB left: the class did not fail, the overload did.
    assert.strictEqual(row.r.classHeadroomDb, 30.78, row.model + ': class headroom 30.78 dB');
  }
  assert.strictEqual(rows[0].r.odnLossDb, rows[2].r.odnLossDb, 'the gateway is not a better receiver than the SFU');
});

test('the gateway cannot terminate a GPON plant, by name', function () {
  assert.throws(function () {
    budget.opticalBudget({
      olt: { model: 'gpon-c-plus-8' }, ont: { model: 'nokia-xs-2426g-b' },
      wavelength: '1490', spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }], splices: 0, connectors: 0
    }, registry);
  }, /the OLT is gpon and the ONT is xgs-pon - they cannot share a PON/);
});

test('a link end cannot be budgeted on the gateway, because it is CPE', function () {
  assert.throws(function () {
    budget.pointToPoint({ headEnd: { model: 'sfp-plus-10g-lr-10km' }, cpe: { model: 'nokia-xs-2426g-b' } }, registry);
  }, /unknown transceiver model "nokia-xs-2426g-b"/);
});

done();
