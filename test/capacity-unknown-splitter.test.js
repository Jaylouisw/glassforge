'use strict';
// A splitter the catalogue cannot read is not a 1:1 cascade.
//
// `capacity()` reads each splitter's ratio from its PART - the node's own `ratio` is an echo that
// `validate` checks. Both readers skipped a node whose model the registry does not hold, so a plant
// whose model was mistyped (or came from a project file written against a catalogue that had it)
// answered, on `main` at 274972e:
//
//   splitterCascade: 1        # this view saying "no split" about a site that spends an OLT fibre
//   splitterPorts:   []       # no site to check, so nothing on the tab to look at
//   problems:        []       # and no reason given
//
// while `validate()` refused the same node by name ("node \"sp1\" uses unknown splitter model
// \"plc-1x8-sca-typo\" - known models: ..."). One plant, two readings: the capacity tab (and
// `summary.capacity`, which `GET /api/projects/:id` serves) stated a cascade the file does not
// support, and the save gate stated the opposite. It is the drift gh#636 fixed for the PON port
// count, one figure over, and the rule is SPEC section 8's: a figure that cannot be read stays
// missing - it is never `1`.
//
// `null` is what this view already answers when a figure cannot be stated (`ports`,
// `maxSplitRatio`, `theoreticalMaxOnts` on a root that is not an OLT). The site itself is still
// reported, because its customers are counted: three ONTs behind the unreadable cassette is three
// fibres leaving it, whatever the port count turns out to be - reporting no site at all hid that too.
const { test, assert, done } = require('./harness');
const engine = require('../engine');
const network = require('../engine/network');

const registry = engine.createRegistry();

/** OLT -> one splitter -> n independent drops, each with its own ONT. */
function fanout(n, splitterModel) {
  const nodes = [
    { id: 'olt1', type: 'olt', model: 'gpon-c-plus-8', name: 'OLT', lat: 51.5, lon: -0.1 },
    { id: 'sp1', type: 'splitter', model: splitterModel, name: 'SPL', lat: 51.501, lon: -0.1 }
  ];
  const spans = [{ id: 's1', from: 'olt1', to: 'sp1', cable: 'g652d-loose-12', lengthM: 900 }];
  for (let i = 1; i <= n; i++) {
    nodes.push({ id: 'ont' + i, type: 'ont', model: 'gpon-ont-4ge', name: 'Casa ' + i, lat: 51.5 + i * 0.0001, lon: -0.1 });
    // A one-fibre drop carries strand 1, not the port it serves.
    spans.push({ id: 'd' + i, from: 'sp1', to: 'ont' + i, cable: 'g657a2-drop-1', lengthM: 40 });
  }
  return { id: 'p', name: 'unknown splitter', nodes: nodes, spans: spans };
}

test('a splitter model the catalogue does not hold makes the cascade null, not 1:1', function () {
  const cap = network.capacity(fanout(3, 'plc-1x8-sca-typo'), registry);
  assert.strictEqual(cap.splitterCascade, null,
    'a product with an unreadable term cannot be stated: got ' + cap.splitterCascade);
  assert.strictEqual(cap.splitters, 1, 'the plant holds one splitter - a count is a fact, not a reading');
});

test('the unreadable site is still reported, with no ratio to judge its customers against', function () {
  const cap = network.capacity(fanout(3, 'plc-1x8-sca-typo'), registry);
  assert.strictEqual(cap.splitterPorts.length, 1, 'one site on the plant, so one row');
  const row = cap.splitterPorts[0];
  assert.strictEqual(row.node, 'sp1');
  assert.strictEqual(row.model, 'plc-1x8-sca-typo', 'the row echoes the model the file spells, which is the remedy');
  assert.strictEqual(row.ratio, null, 'no part, so no output count');
  assert.strictEqual(row.portsUsed, 3, 'three ONTs below it are three fibres leaving it');
  assert.strictEqual(row.overbooked, null, 'no ratio is not "fits" - null, never false');
});

test('the site still spends an OLT port, which is why "1:1 and no site" was a wrong reading', function () {
  const cap = network.capacity(fanout(3, 'plc-1x8-sca-typo'), registry);
  assert.strictEqual(cap.ponPorts, 1, 'one fibre leaves the OLT and lands on the splitter');
});

test('the gate names the model once - the tab and the save refusal do not say it twice', function () {
  const result = network.validate(fanout(3, 'plc-1x8-sca-typo'), registry);
  assert.strictEqual(result.ok, false, 'the plant is refused');
  const named = result.errors.filter(function (e) { return /unknown splitter model/.test(e); });
  assert.strictEqual(named.length, 1, 'one fault, one sentence: ' + result.errors.join(' | '));
  assert.ok(named[0].indexOf('plc-1x8-sca-typo') !== -1, 'names the model: ' + named[0]);
});

test('a splitter the catalogue holds still reads its own ratio (the figure is unchanged)', function () {
  // plc-1x8-sca: one 1:8 cassette, eight outputs, three of them in use.
  const cap = network.capacity(fanout(3, 'plc-1x8-sca'), registry);
  assert.strictEqual(cap.splitterCascade, 8, 'one 1:8 site is a 1:8 cascade');
  assert.strictEqual(cap.splitterPorts.length, 1);
  assert.strictEqual(cap.splitterPorts[0].ratio, 8);
  assert.strictEqual(cap.splitterPorts[0].portsUsed, 3);
  assert.strictEqual(cap.splitterPorts[0].overbooked, false, 'three of eight fits');
});

test('a cascade with one readable and one unreadable site is still null - the product is unknown', function () {
  const plant = fanout(3, 'plc-1x8-sca');
  plant.nodes.push({ id: 'sp2', type: 'splitter', model: 'plc-1x2-sca-typo', name: 'SPL B', lat: 51.5015, lon: -0.1 });
  plant.spans.push({ id: 's2', from: 'sp1', to: 'sp2', cable: 'g652d-loose-12', lengthM: 5 });
  const cap = network.capacity(plant, registry);
  assert.strictEqual(cap.splitterCascade, null, 'the deepest path runs through the unreadable site');
  assert.strictEqual(cap.splitterPorts.length, 2, 'both sites are reported');
  const read = cap.splitterPorts.filter(function (r) { return r.ratio !== null; });
  assert.strictEqual(read.length, 1, 'the readable one keeps its ratio: ' + JSON.stringify(read));
});

done();
