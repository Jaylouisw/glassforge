'use strict';
// A 1:16 aerial site had no hardened box of its own. The hardened splitter terminals stopped at
// eight drops - the CommScope MST (9 cables) and the Corning OptiSheath family at 4, 4-with-expansion
// and 8 - while engine/design.js ships the splitter ratios 8, 16 and 32, so a 1:16 site was drawn
// either in fch32-compact-hub (a 32-drop MDU wall box at 36 cables) or in splitter-box-16 (an indoor
// SC/APC cassette box whose bulkhead cannot take a sealed drop assembly).
//
// CommScope's OTE2 is the terminal for that site: 16 hardened full-size SC/APC adapters, a 1x16
// splitter inside, a splice tray behind them, stubless (760245262, OTE2-16IH-1G-S24-4). Its drop
// port prints the same 0.16 typical / 0.4 maximum pair as the catalogue's hardened-sc-apc-optitap
// row, and its splitter is not charged by the row - a splitter is its own node.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const parts = engine.parts;
const network = engine.network;

const BOX = 'ote2-16-splitter-hardened';
const MST8 = 'mst-8-splitter-hardened';
const OPTI8 = 'optisheath-8-splitter-hardened';
const HUB32 = 'fch32-compact-hub';
const CASSETTE16 = 'splitter-box-16';

// OLT - 500 m feeder - [splitter] - [1 m] - terminal - N x 40 m drops - ONT. The splitter is
// optional so the same site can be drawn with and without the node the box carries inside it.
function site(drops, opts) {
  const o = opts || {};
  const box = o.box || BOX;
  const nodes = [{ id: 'a', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT' }];
  const spans = [];
  if (o.splitter) {
    nodes.push({ id: 'sp', type: 'splitter', model: o.splitter, name: 'Splitter' });
    spans.push({ id: 's0', from: 'a', to: 'sp', cable: 'g652d-loose-12', lengthM: 500 });
    nodes.push({ id: 'box', type: 'closure', model: box, name: 'T' });
    spans.push({ id: 's1', from: 'sp', to: 'box', cable: 'g657a2-drop-1', lengthM: 1 });
  } else {
    // No splitter node: the drops are direct fibres from the OLT, so the feeder carries them (36,
    // not 12 - a 32-drop load on a 12-fibre cable is a fan with no splitter behind it, refused by
    // gh#1102). Same G.652.D attenuation, so the 500 m budget figures are unchanged.
    nodes.push({ id: 'box', type: 'closure', model: box, name: 'T' });
    spans.push({ id: 's0', from: 'a', to: 'box', cable: 'g652d-loose-36', lengthM: 500 });
  }
  for (let i = 1; i <= drops; i++) {
    nodes.push({ id: 'o' + i, type: 'ont', model: 'gpon-ont-4ge', name: 'Casa ' + i });
    spans.push({ id: 'd' + i, from: 'box', to: 'o' + i, cable: 'g657a2-drop-1', lengthM: 40 });
  }
  return { name: 'Site', nodes: nodes, spans: spans };
}

function warnings(plant) {
  const result = network.validate(plant, registry);
  assert.ok(result.ok, 'over-ported is a warning, not a refusal: ' + result.errors.join('; '));
  return result.warnings;
}

function budget(opts) {
  return network.designForOnt(site(1, opts), 'o1', registry,
    { connectorModel: 'hardened-sc-apc-optitap' });
}

test('the row is a hand-placed hardened splitter box that takes 17 cables', function () {
  const row = registry.get('closure', BOX);
  const check = parts.validateSpec(row);
  assert.ok(check.ok, BOX + ' validates: ' + check.errors.join('; '));
  assert.deepStrictEqual(check.warnings, [], 'no validator warnings');
  assert.strictEqual(row.type, 'splitter-box', 'a site synthesis never buys by size');
  assert.strictEqual(row.vendor, 'commscope', 'one vendor');
  // 16 hardened drop adapters plus the feeder the 1:16 site draws into them.
  assert.strictEqual(row.ports, 16 + 1, 'ports counts cables, not adapters alone');
  // Five 24-way trays is the enclosure's own maximum; four ship with the SKU.
  assert.strictEqual(row.spliceCapacity, 5 * 24, 'five 24-way heat-shrink trays');
  assert.strictEqual(row.trays, 5, 'the tray stack the enclosure holds');
  assert.ok(String(row.sourceUrl).indexOf('760245262') !== -1, 'cites the OTE2 P360 sheet');
  assert.ok(row.notes.indexOf('hardened-sc-apc-optitap') !== -1, 'names the connector row it is priced with');
  assert.ok(row.notes.toLowerCase().indexOf('hand-select') !== -1, 'says no default moves to it');
  assert.ok(row.notes.toLowerCase().indexOf('actually purchased') !== -1,
    'says the figures are a sheet, not an install');
});

test('sixteen drops plus the feeder is seventeen cables and silent; the seventeenth is over', function () {
  assert.deepStrictEqual(warnings(site(16)), [], '16 drops + 1 feeder = 17 cables into 17 ports');
  // Under a 1:32 the splitter is not what refuses the extra ONT, so the port count is the only
  // thing the warning can be about.
  assert.deepStrictEqual(warnings(site(17, { splitter: 'plc-1x32-sca' })),
    ['closure "T" has 18 cables into 17 ports'], 'the seventeenth drop is the first cable over');
});

test('the hole was real: the same sixteen-drop site is over-ported on both 8-drop terminals', function () {
  for (const eight of [MST8, OPTI8]) {
    assert.deepStrictEqual(warnings(site(16, { box: eight })),
      ['closure "T" has 17 cables into 9 ports'], '16 drops + feeder on ' + eight);
  }
  // The two boxes that do fit the site today are the wrong product for it, not the wrong size.
  assert.deepStrictEqual(warnings(site(16, { box: HUB32 })), [],
    'the 32-drop hub fits - sixteen adapters nobody lights');
  assert.deepStrictEqual(warnings(site(16, { box: CASSETTE16 })), [],
    'the cassette box fits - an indoor bulkhead a sealed drop cannot mate to');
});

test('a 32-drop site is the hub, not this row: 33 cables into 17 ports', function () {
  assert.deepStrictEqual(warnings(site(32)), ['closure "T" has 33 cables into 17 ports']);
  assert.deepStrictEqual(warnings(site(32, { box: HUB32 })), [], 'the 32-drop hub takes it');
});

test('the box buys capacity, not dB: the 1x16 is the plant splitter node and 13.8 dB of loss', function () {
  // 500 m x 0.22 = 0.11 dB of fibre, plus one 40 m drop at 0.009 dB, two matings at 0.16 and the
  // 1 m span's splice at 0.1: 0.539 dB with the box and no splitter node.
  close(budget({}).odnLossDb, 0.539, 0.001, 'fibre 0.119 + 2 matings 0.32 + one splice 0.1');
  // With plc-1x16-sca on the path: 12.04 split + 1.76 excess = 13.8 dB, plus its 1 m tail splice.
  close(budget({ splitter: 'plc-1x16-sca' }).odnLossDb, 14.439, 0.001, '0.539 + 13.8 + 0.1');
  close(budget({ splitter: 'plc-1x16-sca' }).odnLossDb - budget({}).odnLossDb, 13.9, 0.001,
    'a plant drawn without the node is 13.9 dB light');
  const chip = budget({ splitter: 'plc-1x16-sca' }).breakdown
    .filter(function (b) { return b.kind === 'splitter'; })
    .reduce(function (sum, b) { return sum + (b.db || 0); }, 0);
  close(chip, 13.8, 0.001, '12.04 split + 1.76 excess');
  // CommScope prints 13.7 dB maximum and 13.1 dB typical for the splitter inside the box, so the
  // catalogue row is 0.1 dB above the sheet's maximum and 0.7 dB above its typical - never under.
  close(13.8 - 13.7, 0.1, 0.000001, '0.1 dB conservative against the sheet maximum');
  close(13.8 - 13.1, 0.7, 0.000001, '0.7 dB conservative against the sheet typical');
});

test('the drop port is the OptiTap row, at the pair the OTE2 sheet prints', function () {
  const row = registry.get('connector', 'hardened-sc-apc-optitap');
  assert.strictEqual(row.lossDb, 0.16, '0.16 dB typical, as the sheet prints for the terminal connector');
  assert.strictEqual(row.maxLossDb, 0.4, '0.4 dB maximum, as the sheet prints');
  // Eight drops off a 1:8 branch, one mating each: 8 x 0.16 charged against 8 x 0.4 at the ceiling.
  close(8 * row.lossDb, 1.28, 0.000001, 'eight matings as charged');
  close(8 * row.maxLossDb, 3.2, 0.000001, 'a contract written to the ceiling holds 3.2 dB for eight');
});

test('the 17-port row ties the cassette box and neither displaces the 32-drop hub', function () {
  const boxes = registry.all('closure').filter(function (c) { return c.type === 'splitter-box'; })
    .sort(function (a, b) { return b.ports - a.ports || (a.model < b.model ? -1 : 1); });
  const models = boxes.map(function (b) { return b.model; });
  assert.strictEqual(models[0], HUB32, 'largest splitter-box by cable ports: ' + models[0]);
  // Two 17-port boxes now: this row and splitter-box-16, ordered on model name.
  assert.deepStrictEqual(models.slice(1, 3), [BOX, CASSETTE16],
    'the 17-port pair sorts between the 36-port hub and the 9-port terminals');
  assert.strictEqual(registry.get('closure', BOX).ports, registry.get('closure', CASSETTE16).ports,
    'the tie is on cable ports');
  assert.ok(models.indexOf(BOX) > models.indexOf(HUB32), 'never above the 36-port hub');
});

// On 2026-12-10 the sheet this row cited - CommScope asset 454520, the P360 for 760245262 - answered a
// plain 404 from CommScope's own host, and no successor address could be found. The row had quoted it
// for its ports, its tray stack and its optical figures, so a dead citation left every one of those
// unarguable; sourceUrl is now the Internet Archive capture of that same three-page sheet, and the note
// says so. This holds the row to that copy: a lane that "repairs" it back to a live-looking
// commscope.com link has re-cited a document nobody can open.
test('the P360 the row quotes is cited through the capture of it that still resolves', function () {
  const row = registry.get('closure', BOX);
  assert.ok(/^https:\/\/web\.archive\.org\/web\/\d{14}\//.test(row.sourceUrl),
    'sourceUrl is an archive capture of the vendor sheet: ' + row.sourceUrl);
  assert.ok(row.sourceUrl.indexOf('760245262') !== -1,
    'and of the P360 for ordering code 760245262: ' + row.sourceUrl);
  assert.ok(row.notes.indexOf('WHERE THIS SHEET LIVES') !== -1,
    'the note records where the sheet now lives and why the URL looks like that');
  assert.ok(row.notes.indexOf('plain 404') !== -1,
    'and that the vendor copy answers a 404, so nobody goes looking for the live one');
});

done();
