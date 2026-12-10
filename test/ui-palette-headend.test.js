'use strict';
// An active plant could be designed, imported, printed and budgeted - and never drawn.
//
// `parts/` carries no `headend` kind: the root of an active plant is a `headend` **node** carrying a
// transceiver model (SPEC section 1), while `web/palette.js` maps every optic row to the customer end
// (`NODE_TYPE.transceiver = 'ont'`). So the palette could place a plant's customers and never its
// root: measured on f5c8ee6, the tree a palette click builds fails the write gate with `exactly one
// olt or headend node is required, found 0`, and the engine accepts the shape the moment a `headend`
// root exists - `validate` clean, `capacity` `technology: "active"`, every ONT `p2p ... ok`.
//
// The role is a named option of the one rule that decides what a click does, not a second chain of
// ternaries in the builder, for the reason `web/palette.js` exists: a decision buried in a builder can
// only be asserted by grepping the builder.
const fs = require('fs');
const path = require('path');
const { test, assert, done } = require('./harness');
const palette = require('../web/palette');
const engine = require('../engine');
const scene = require('../web/scene');

const registry = engine.createRegistry();
const OPTIC = { kind: 'transceiver', model: 'sfp-1g-lx-10km', label: '1G LX, 10 km' };

test('a transceiver placed as the head end is a headend node carrying that optic', function () {
  const plan = palette.placementFor('transceiver', OPTIC, { hasProject: true, as: 'headend' });
  assert.strictEqual(plan.action, 'node', JSON.stringify(plan));
  assert.strictEqual(plan.type, 'headend', 'an active plant\'s root is a headend node, not an olt');
  assert.strictEqual(plan.model, 'sfp-1g-lx-10km');
});

test('a plain click on an optic is still the customer end', function () {
  // The role defaults to the customer end, and saying so changes nothing: gh#893's placement stays.
  assert.strictEqual(palette.placementFor('transceiver', OPTIC, { hasProject: true }).type, 'ont');
  assert.strictEqual(palette.placementFor('transceiver', OPTIC, { hasProject: true, as: 'customer' }).type, 'ont');
});

test('an unknown role is refused by name, never read as the default', function () {
  // A present-but-unusable value is refused, not defaulted: `as: 'root'` placing a customer end would
  // be the silent drop every option guard in this project exists to prevent.
  const plan = palette.placementFor('transceiver', OPTIC, { hasProject: true, as: 'root' });
  assert.strictEqual(plan.action, 'refuse', JSON.stringify(plan));
  assert.ok(plan.message.indexOf('headend') !== -1, 'the sentence names the role that exists: ' + plan.message);
});

test('a row that is not an optic cannot be the head end, and the refusal names it', function () {
  const cases = [
    { kind: 'closure', model: 'nap-8', label: 'NAP 8' },
    { kind: 'splitter', model: 'plc-1x8-sca', label: '1:8 cassette' },
    { kind: 'olt', model: 'gpon-c-plus-8', label: 'C+ 8-port OLT' },
    { kind: 'ont', model: 'gpon-ont-4ge', label: 'GPON ONT 4GE' },
    // A cable row is the one that would be silently answered by the cable branch, so it is the
    // control: asking it to be the head end must not select it for new spans.
    { kind: 'cable', model: 'g652d-loose-12', label: 'Loose tube 12F' }
  ];
  for (const part of cases) {
    const plan = palette.placementFor(part.kind, part, { hasProject: true, as: 'headend' });
    assert.strictEqual(plan.action, 'refuse', part.kind + ' was not refused: ' + JSON.stringify(plan));
    assert.strictEqual(plan.type, undefined, part.kind + ' refused but still carried a node type');
    assert.strictEqual(plan.message.indexOf(part.label), 0, part.kind + ' is not named first: ' + plan.message);
    assert.ok(plan.message.indexOf('transceiver') !== -1,
      part.kind + ' refusal does not say what a head end is: ' + plan.message);
  }
});

test('with no project open the head end is refused, not posted to a project that is not there', function () {
  const plan = palette.placementFor('transceiver', OPTIC, { hasProject: false, as: 'headend' });
  assert.strictEqual(plan.action, 'refuse', JSON.stringify(plan));
  assert.ok(plan.message.indexOf('open or create a project') !== -1, plan.message);
});

test('the plant that plan builds validates clean and budgets every customer as p2p', function () {
  const root = palette.placementFor('transceiver', OPTIC, { hasProject: true, as: 'headend' });
  const cpe = palette.placementFor('transceiver', OPTIC, { hasProject: true });
  const plant = {
    name: 'active, drawn from the palette',
    nodes: [
      { id: 'n1', type: root.type, model: root.model, name: 'PoP', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: cpe.type, model: cpe.model, name: 'House 1', lat: 51.5004, lon: -0.1 },
      { id: 'n3', type: cpe.type, model: cpe.model, name: 'House 2', lat: 51.5008, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 900 },
      { id: 's2', from: 'n1', to: 'n3', cable: 'g652d-loose-12', lengthM: 1200 }
    ]
  };
  const validated = engine.network.validate(plant, registry);
  assert.strictEqual(validated.errors.length, 0, validated.errors.join(' | '));
  assert.strictEqual(engine.network.capacity(plant, registry).technology, 'active');
  const verdicts = engine.network.allOntBudgets(plant, registry, {}).map(function (row) {
    return row.result.verdict + '/' + row.result.technology;
  });
  assert.deepStrictEqual(verdicts, ['ok/p2p', 'ok/p2p']);

  // Without the head end these customer ends are exactly the tree a palette click used to build,
  // which is why nothing could be drawn: the root is the node the menu could not produce.
  const customersOnly = { name: 'no root', nodes: plant.nodes.slice(1), spans: [] };
  const refused = engine.network.validate(customersOnly, registry);
  assert.ok(refused.errors.some(function (e) {
    return e.indexOf('exactly one olt or headend node is required') !== -1;
  }), refused.errors.join(' | '));
});

test('an optic row offers the head end, and the click runs the tested rule', function () {
  const app = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  assert.ok(app.indexOf("'as-headend'") !== -1, 'no head-end control is built beside an optic row');
  assert.ok(app.indexOf("pickPart(kind, part, 'headend')") !== -1,
    'the head-end control does not reach the placement rule through pickPart');
  assert.ok(app.indexOf('GFPalette.placementFor(kind, part') !== -1, 'pickPart does not use the tested rule');
});

test('the root is drawn as a root, not as the grey a closure uses', function () {
  // The palette could not place a head end and the canvas had no colour for one, so a plant that
  // carried one drew it in the closure grey - a root indistinguishable from a joint on the path.
  const head = scene.nodeColour({ type: 'headend' });
  assert.ok(typeof head === 'string' && head, 'a head end has no colour');
  assert.notStrictEqual(head, scene.nodeColour({ type: 'closure' }), 'a head end is drawn as a closure');
  assert.notStrictEqual(head, scene.nodeColour({ type: 'olt' }), 'the two technologies share one colour');
});

done();
