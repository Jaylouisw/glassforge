'use strict';
// The parts and the slack a circuit is budgeted on: a connector and a splice are catalogue rows and
// `allowanceDb` is design slack, so a link design reads all three - the names the plant budget and the
// project budget already read - rather than running on the defaults with the answer looking complete
// (gh#319).
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

// A 1384.41 m corridor with one tee: A at 51.5000,-0.1000, X at -0.0900, B at -0.0800, and a stub
// running north from X, so X has three cables and is a joint. 0.02 deg of longitude at 51.5 is
// 1384.4 m. One joint, so one splice event; two patch panels (`connectors` default 2).
const A = { name: 'A', lat: 51.5000, lon: -0.1000 };
const B = { name: 'B', lat: 51.5000, lon: -0.0800 };
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

function tee() {
  return { edges: [
    { id: 'a-x', coords: [p(51.5000, -0.1000), p(51.5000, -0.0900)] },
    { id: 'x-b', coords: [p(51.5000, -0.0900), p(51.5000, -0.0800)] },
    { id: 'x-y', coords: [p(51.5000, -0.0900), p(51.5100, -0.0900)] }
  ] };
}

function onTee(extra) {
  return link.design(Object.assign({ sites: { a: A, b: B }, network: tee(), optics: ER,
    protection: 'single' }, extra || {}), registry);
}

test('the connector the caller names is the one charged, in both directions, and the one on the order', function () {
  const base = onTee();
  close(base.legs[0].ownM, 1384.4, 0.5, 'the tee corridor');
  assert.strictEqual(base.legs[0].spliceEvents, 1, 'X is one interior joint');
  // fibre 1384.41 m x 0.21 dB/km = 0.2907 dB; one fusion splice 0.10 dB; two sc-apc connectors
  // 2 x 0.30 = 0.60 dB. 0.2907 + 0.10 + 0.60 = 0.9907 -> 0.991 dB.
  close(base.legs[0].budget.odnLossDb, 0.991, 0.002, 'default ODN');
  assert.strictEqual(base.bom.connectors.model, 'sc-apc');
  const scLabel = base.legs[0].budget.breakdown.filter(function (row) { return row.kind === 'connector'; })[0];
  assert.strictEqual(scLabel.label, '2 x sc-apc connector');

  // lc-apc is 0.25 dB a mated pair: 0.2907 + 0.10 + 0.50 = 0.8907 -> 0.891 dB, 0.10 dB less.
  const lc = onTee({ connectorModel: 'lc-apc' });
  close(lc.legs[0].budget.odnLossDb, 0.891, 0.002, 'lc-apc ODN');
  assert.strictEqual(lc.bom.connectors.model, 'lc-apc', 'the order names the part the budget charged');
  const lcLabel = lc.legs[0].budget.breakdown.filter(function (row) { return row.kind === 'connector'; })[0];
  assert.strictEqual(lcLabel.label, '2 x lc-apc connector');
  // Both directions are the same glass, so the model reaches the upstream budget too.
  const upLabel = lc.legs[0].upstream.breakdown.filter(function (row) { return row.kind === 'connector'; })[0];
  assert.strictEqual(upLabel.label, '2 x lc-apc connector', 'the upstream direction pays the same connectors');
  close(lc.legs[0].upstream.odnLossDb, 0.891, 0.002, 'upstream ODN');
});

test('the splice model is what the crew works at every joint, and nothing without one', function () {
  // mechanical is 0.30 dB against fusion's 0.10: +0.20 dB on the one joint.
  // 0.2907 + 0.30 + 0.60 = 1.1907 -> 1.191 dB.
  const mech = onTee({ spliceModel: 'mechanical' });
  close(mech.legs[0].budget.odnLossDb, 1.191, 0.002, 'mechanical splice ODN');
  const label = mech.legs[0].budget.breakdown.filter(function (row) { return row.kind === 'splice'; })[0];
  assert.strictEqual(label.label, '1 x mechanical splice');
  // A straight-line circuit has no joint, so there is no splice to model: the option is accepted and
  // costs exactly nothing, which is the answer the default gave too.
  const plain = link.design({ sites: { a: A, b: B }, optics: ER, protection: 'single' }, registry);
  const plainMech = link.design({ sites: { a: A, b: B }, optics: ER, protection: 'single',
    spliceModel: 'mechanical' }, registry);
  assert.strictEqual(plain.legs[0].spliceEvents, 0);
  close(plainMech.legs[0].budget.odnLossDb, plain.legs[0].budget.odnLossDb, 0.001,
    'no joint, no splice, no difference');
});

test('a design allowance is ODN loss in both directions, and it can move the verdict', function () {
  const base = onTee();
  // The ER pair's headroom on this leg is 10.11 dB; 6 dB of slack takes it to 4.11 dB, inside the
  // 2 dB band above the 3 dB margin, so `ok` becomes `marginal` - the allowance is not cosmetic.
  assert.strictEqual(base.verdict, 'ok');
  const slack = onTee({ allowanceDb: 6 });
  close(slack.legs[0].budget.odnLossDb, 0.991, 0.002, 'the ODN loss itself is unchanged');
  close(slack.legs[0].budget.totalLossDb, 6.991, 0.002, '0.991 dB of ODN plus 6 dB of slack');
  close(slack.legs[0].budget.headroomDb, 4.11, 0.02, '10.11 dB less 6 dB');
  assert.strictEqual(slack.verdict, 'marginal', 'the slack is what the verdict is computed on');
  assert.ok(/headroom/.test(slack.legs[0].budget.marginalReason || ''), 'the tight figure is named');
  close(slack.legs[0].upstream.headroomDb, 4.11, 0.02, 'both directions carry the slack');
});

test('an unknown connector or splice model is refused by the option, naming the catalogue', function () {
  const connector = throws(function () { onTee({ connectorModel: 'lc-upc-9000' }); },
    'connectorModel', 'unknown connector model');
  assert.ok(connector.message.indexOf('sc-apc') !== -1,
    'the refusal names the connectors that exist: ' + connector.message);
  const splice = throws(function () { onTee({ spliceModel: 'epoxy' }); }, 'spliceModel', 'unknown splice model');
  assert.ok(splice.message.indexOf('mechanical') !== -1,
    'the refusal names the splices that exist: ' + splice.message);
  // A model named as something other than a string is the same refusal, not a default.
  throws(function () { onTee({ connectorModel: 7 }); }, 'connectorModel', 'a number as a model');
});

test('a near miss of a budget option is refused by name, not silently defaulted', function () {
  // Each of these answered `ok: true` with the default applied before gh#319.
  throws(function () { onTee({ connectorModl: 'lc-apc' }); }, 'did you mean "connectorModel"', 'one letter');
  throws(function () { onTee({ connectorModels: 'lc-apc' }); }, 'did you mean "connectorModel"', 'a plural');
  throws(function () { onTee({ allowance: 2 }); }, 'did you mean "allowanceDb"', 'a prefix');
  throws(function () { onTee({ allowanceDb: '2' }); }, 'allowanceDb', 'slack as text');
});

done();
