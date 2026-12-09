'use strict';
// A one-keystroke slip of a field's *singular* was neither refused nor read, so the loss it named
// left the verdict and the answer still looked complete - the failure mode `engine/design-fields.ts`
// exists for, in the one shape its edit-distance rule could not see.
//
// `splitters` is a doubled letter, and `spliter` (the spelling a hand drops one `t` to) is one edit
// from the singular `splitter` but **two** from the plural the guard compared it with, so
// `suggestField` found nothing and the key was ignored. Measured on this engine, GPON C+ over 76 km
// of G.652.D 12F with 2 x 0.10 dB fusion splices and 2 x sc-apc-lowloss (1490 nm):
//
//   splitters: [{ model: 'plc-1x8-sca' }]    fibre 16.72 + splices 0.20 + connectors 0.30
//                                            + splitter 10.50 = ODN 27.72 dB, cascade 1:8, ok
//   spliter:   [{ model: 'plc-1x8-sca' }]    ODN 17.22 dB, cascade 1, ok - the 10.5 dB splitter
//                                            in neither the loss nor the plan
//
// The same shape on `connectors` (16.92 dB, no connector loss) is the quieter half: 0.30 dB gone.
const { test, assert, throws, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;
const fields = require('../engine/design-fields');

function design(overrides) {
  return Object.assign({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 76000 }],
    splices: 2,
    connectors: { count: 2, model: 'sc-apc-lowloss' },
    marginDb: 3
  }, overrides || {});
}

function run(overrides) {
  return budget.opticalBudget(design(overrides), registry);
}

test('the design these slips are read on is `ok` at 27.72 dB, so the typo is what moves it', function () {
  const r = run({ splitters: [{ model: 'plc-1x8-sca' }] });
  // 76 x 0.22 = 16.72 fibre, 2 x 0.10 = 0.20 splice, 2 x 0.15 = 0.30 connector, 10.50 splitter.
  close(r.odnLossDb, 27.72, 0.001, 'ODN 16.72 + 0.20 + 0.30 + 10.50');
  assert.strictEqual(r.cascadeRatio, 8);
  assert.strictEqual(r.verdict, 'ok');
});

test('`spliter` names `splitters` instead of dropping the 10.5 dB splitter', function () {
  const err = throws(function () {
    run({ spliter: [{ model: 'plc-1x8-sca' }] });
  }, 'did you mean "splitters"', 'a misspelt singular of the splitter list');
  assert.ok(err.message.indexOf('"spliter"') !== -1, 'the refusal names the key that arrived: ' + err.message);
});

test('`conector` names `connectors` instead of dropping the connector loss', function () {
  throws(function () {
    run({ conector: { count: 2, model: 'sc-apc-lowloss' } });
  }, 'did you mean "connectors"', 'a misspelt singular of the connector block');
});

test('a four-character field is still reached through its plural, not its singular', function () {
  // The new rule starts at five characters. `site` is four, so a caller's `size` is not a slip of it -
  // the boundary that keeps an unrelated short key (a bookkeeping `size`) passing.
  assert.strictEqual(fields.suggestField('site', ['sites']), 'sites', 'the exact singular is still refused');
  assert.strictEqual(fields.suggestField('size', ['sites']), null, '`size` is a caller\'s own key, not a typo');
  assert.strictEqual(fields.suggestField('span', ['spans']), 'spans');
  assert.strictEqual(fields.suggestField('spam', ['spans']), null);
});

test('an unrelated metadata key still passes beside the splitter list', function () {
  const r = run({ splitters: [{ model: 'plc-1x8-sca' }], vendor: 'Openreach' });
  close(r.odnLossDb, 27.72, 0.001, 'the caller\'s own key changes no figure');
});

done();
