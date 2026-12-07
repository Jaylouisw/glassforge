// A connector or splice part whose lossDb is not a loss is refused by name, not charged to the ODN.
//
// computeOdn read part.lossDb straight into the sum. A part file is user work - adding a part is
// dropping parts/<kind>/<model>.json, no code change - and createRegistry loads a spec that failed
// validation (the server prints the catalogue problems and keeps serving), so the budget is the
// last place a bad figure can be refused. Two shapes reached the ODN:
//
//   lossDb missing   undefined * 2 is NaN, and the answer was "the connector loss on this path is
//                    beyond what this budget can price: it computes to NaN" - a sentence about an
//                    overflow for a datasheet figure nobody wrote. It named neither the part nor the
//                    file, the two things the fix needs.
//   lossDb: -0.3     charged as written. On a 1 km PON (G.652.D, 2 fusion splices, 2 connectors)
//                    the ODN was 1.02 dB with sc-apc and -0.18 dB with the same part at -0.3: two
//                    negative connectors added 0.6 dB to a link that only loses light, and the
//                    verdict was computed on it.
//   lossDb: "0.3"    multiplied as a string, so text was silently read as the number it looks like.
//
// A loss below zero is gain, not a smaller loss - the rule splitterLoss already keeps for a
// cassette's split and excess, and cableAttenuation for a cable that publishes no figure at the
// wavelength asked for. The base design below is ok before these parts are named, so the figure
// the refusal is about is the one that would have moved the verdict.
//
// GPON C+, 10 km of G.652.D 12F at 1490 nm, one 1:8 cassette, 2 fusion splices, 2 sc-apc:
//   fibre 10 x 0.22 = 2.20; splices 2 x 0.10 = 0.20; connectors 2 x 0.30 = 0.60; splitter 10.50
//   ODN 13.50 dB
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, close, done } = require('./harness');
const parts = require('../engine/parts');
const budget = require('../engine/budget');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-loss-part-'));
// The real catalogue, copied, so the design below is the one the engine ships and only the loss
// figures under test are rewritten.
fs.cpSync(parts.DEFAULT_PARTS_DIR, dir, { recursive: true });

function write(kind, model, spec) {
  const kindDir = path.join(dir, kind);
  fs.mkdirSync(kindDir, { recursive: true });
  fs.writeFileSync(path.join(kindDir, model + '.json'), JSON.stringify(spec, null, 2));
}

write('connector', 'no-loss', {
  kind: 'connector', model: 'no-loss', label: 'Connector with no figure', polish: 'apc',
  sourceUrl: 'https://example.invalid/connector'
});
write('connector', 'text-loss', {
  kind: 'connector', model: 'text-loss', label: 'Connector with quoted loss', polish: 'apc',
  lossDb: '0.3', sourceUrl: 'https://example.invalid/connector'
});
write('connector', 'negative', {
  kind: 'connector', model: 'negative', label: 'Connector with a minus sign', polish: 'apc',
  lossDb: -0.3, sourceUrl: 'https://example.invalid/connector'
});
write('splice', 'no-loss-splice', {
  kind: 'splice', model: 'no-loss-splice', label: 'Splice with no figure',
  sourceUrl: 'https://example.invalid/splice'
});
write('splice', 'negative-splice', {
  kind: 'splice', model: 'negative-splice', label: 'Splice with a minus sign',
  lossDb: -0.1, sourceUrl: 'https://example.invalid/splice'
});

const registry = parts.createRegistry(dir);

function design(overrides) {
  return Object.assign({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'gpon-ont-4ge' },
    wavelength: '1490',
    spans: [{ cable: 'g652d-loose-12', lengthM: 10000 }],
    splitters: [{ model: 'plc-1x8-sca' }],
    splices: 2,
    connectors: 2,
    marginDb: 3
  }, overrides || {});
}

function run(overrides) {
  return budget.opticalBudget(design(overrides), registry);
}

test('the bad parts are loaded, and the catalogue names them', function () {
  const problems = registry.validate().problems;
  ['no-loss', 'text-loss', 'negative', 'no-loss-splice', 'negative-splice'].forEach(function (model) {
    assert.ok(problems.some(function (p) { return p.model === model; }),
      'the catalogue should report ' + model + ': ' + JSON.stringify(problems));
  });
});

test('the design these parts are named on is ok, so the figure is what moves it', function () {
  const r = run();
  close(r.odnLossDb, 13.5, 0.001, 'ODN 2.20 fibre + 0.20 splice + 0.60 connector + 10.50 splitter');
  assert.strictEqual(r.verdict, 'ok');
});

test('a connector that publishes no loss is refused by model and by file', function () {
  const err = throws(function () { run({ connectorModel: 'no-loss' }); },
    'no-loss', 'connector with no lossDb');
  assert.ok(err.message.indexOf('lossDb') !== -1, 'the field is named: ' + err.message);
  assert.ok(err.message.indexOf('parts/connector/no-loss.json') !== -1,
    'the file to fix is named: ' + err.message);
  assert.strictEqual(err.message.indexOf('NaN'), -1,
    'the refusal is about the part, not about a sum that overflowed: ' + err.message);
});

test('a connector whose loss arrived as text is refused, and the text is quoted back', function () {
  const err = throws(function () { run({ connectorModel: 'text-loss' }); },
    'text-loss', 'connector with a quoted lossDb');
  assert.ok(err.message.indexOf('"0.3"') !== -1,
    'the quoted figure is shown as the text it is: ' + err.message);
});

test('a connector that publishes a negative loss is refused, because below zero is gain', function () {
  const err = throws(function () { run({ connectorModel: 'negative' }); },
    '-0.3', 'connector with lossDb -0.3');
  assert.ok(err.message.indexOf('negative') !== -1, 'the model is named: ' + err.message);
  assert.ok(err.message.indexOf('gain') !== -1, 'the refusal says why zero is a floor: ' + err.message);
  assert.ok(err.message.indexOf('parts/connector/negative.json') !== -1,
    'the file to fix is named: ' + err.message);
});

test('the same rule holds for a splice part named by the count form', function () {
  const err = throws(function () { run({ spliceModel: 'no-loss-splice' }); },
    'no-loss-splice', 'splice with no lossDb');
  assert.ok(err.message.indexOf('parts/splice/no-loss-splice.json') !== -1,
    'the file to fix is named: ' + err.message);
  throws(function () { run({ spliceModel: 'negative-splice' }); },
    'negative loss', 'splice with lossDb -0.1');
});

test('the same rule holds for a splice entry that names a part', function () {
  const err = throws(function () { run({ splices: [{ model: 'negative-splice' }] }); },
    'negative-splice', 'splice entry naming a negative part');
  assert.ok(err.message.indexOf('gain') !== -1, 'the refusal says why zero is a floor: ' + err.message);
});

test('an entry that states its own loss is still read, and a negative one keeps its own refusal', function () {
  // 2.20 fibre + 2 x 0.20 stated splice + 0.60 connector + 10.50 splitter = 13.70
  const r = run({ splices: [{ model: 'fusion', lossDb: 0.2 }, { model: 'fusion', lossDb: 0.2 }] });
  close(r.odnLossDb, 13.7, 0.001, 'ODN with the entry-stated 0.20 dB splices');
  const err = throws(function () {
    run({ splices: [{ model: 'fusion', lossDb: -0.2 }] });
  }, 'design.splices[0].lossDb', 'entry-stated negative loss');
  assert.ok(err.message.indexOf('non-negative') !== -1, err.message);
});

test('the shipped connector and splice still budget at their published figures', function () {
  // The part files this suite did not rewrite are untouched: sc-apc 0.30 and fusion 0.10.
  const r = run({ connectors: { count: 2, model: 'sc-apc' }, spliceModel: 'fusion' });
  close(r.odnLossDb, 13.5, 0.001, 'the real parts answer the base figure');
  const connectors = r.breakdown.filter(function (b) { return b.kind === 'connector'; })[0];
  close(connectors.db, 0.6, 0.001, '2 x 0.30 dB');
});

fs.rmSync(dir, { recursive: true, force: true });
done();
