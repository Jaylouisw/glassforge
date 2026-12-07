'use strict';
// The Parts palette offered parts the canvas cannot draw, and placed them as closures (gh#543).
//
// `web/app.js` listed every catalogue kind - connectors and splices included - and `pickPart` turned
// every kind it did not name into a `closure` node. A clicked connector (`e2000-apc`) answered 200 and
// saved `{ type: 'closure', model: 'e2000-apc' }`: an unknown closure model is a validator *warning*,
// not an error, so the plant saved. Once a span was drawn through that node it was a joint on the
// path and the budget charged a splice at it. The same function threw
// `Cannot read properties of null (reading 'id')` out of the click handler when no project was open.
//
// The rule now lives in `web/palette.js` as a value in, a plan out - the `dom.js` / `signal.js` pattern
// - so it can be driven in Node. Rendering itself is still checked on the real page.
const fs = require('fs');
const path = require('path');
const { test, assert, done } = require('./harness');
const palette = require('../web/palette');
const engine = require('../engine');

const registry = engine.createRegistry();

test('cable selects the cable for new spans, with or without a project', function () {
  const part = { kind: 'cable', model: 'g652d-loose-24', label: 'Loose tube 24F' };
  const withProject = palette.placementFor('cable', part, { hasProject: true });
  assert.strictEqual(withProject.action, 'cable');
  assert.strictEqual(withProject.model, 'g652d-loose-24');
  assert.ok(withProject.message.indexOf('Loose tube 24F') !== -1, withProject.message);
  // A default cable for new spans is not a plant edit, so it does not need a project open.
  assert.strictEqual(palette.placementFor('cable', part, { hasProject: false }).action, 'cable');
});

test('the four kinds the canvas draws become a node of their own type', function () {
  const types = { olt: 'olt', closure: 'closure', splitter: 'splitter', ont: 'ont' };
  for (const kind of Object.keys(types)) {
    const plan = palette.placementFor(kind, { model: 'm-' + kind, label: 'L ' + kind }, { hasProject: true });
    assert.strictEqual(plan.action, 'node', kind);
    assert.strictEqual(plan.type, types[kind], kind);
    assert.strictEqual(plan.model, 'm-' + kind, kind);
  }
});

test('a transceiver is placed as an ont node - the plant has no transceiver node type', function () {
  // engine/network.js NODE_TYPES is olt/headend/closure/splitter/ont, and an active plant's customer
  // end is an ont node carrying a transceiver model (engine/design.js emitTerminalTree). Whether that
  // model is legal there is the root's decision and the write gate's, not the palette's.
  const plan = palette.placementFor('transceiver', { model: 'sfp-plus-10g-lr-10km', label: '10G LR' }, { hasProject: true });
  assert.strictEqual(plan.action, 'node');
  assert.strictEqual(plan.type, 'ont');
});

test('a connector is refused by name: it is on the bill, not a node on the map', function () {
  const part = { kind: 'connector', model: 'e2000-apc', label: 'E2000/APC connector pair' };
  const plan = palette.placementFor('connector', part, { hasProject: true });
  assert.strictEqual(plan.action, 'refuse');
  assert.strictEqual(plan.type, undefined, 'a refused part must not carry a node type to place');
  assert.strictEqual(plan.message.indexOf('E2000/APC connector pair'), 0, 'the part is named first: ' + plan.message);
  assert.ok(plan.message.indexOf('at the OLT, the ONT and both ends of a connectorised splitter') !== -1,
    'the sentence says where the budget charges it: ' + plan.message);
  assert.ok(plan.message.indexOf('not a node on the map') !== -1, plan.message);
});

test('a splice is refused by name: a closure node is where it is charged', function () {
  const plan = palette.placementFor('splice', { kind: 'splice', model: 'fusion', label: 'fusion' }, { hasProject: true });
  assert.strictEqual(plan.action, 'refuse');
  assert.strictEqual(plan.type, undefined);
  assert.ok(plan.message.indexOf('once at every closure node the path crosses') !== -1, plan.message);
  assert.ok(plan.message.indexOf('Draw a closure') !== -1, 'the remedy is named: ' + plan.message);
});

test('a kind the palette does not know is refused by its name, not placed as a closure', function () {
  const plan = palette.placementFor('banana', { model: 'x', label: 'X' }, { hasProject: true });
  assert.strictEqual(plan.action, 'refuse');
  assert.ok(plan.message.indexOf('"banana"') !== -1, plan.message);
  assert.ok(plan.message.indexOf('OLT, closure, splitter and ONT') !== -1, plan.message);
});

test('placing a node with no project open says so instead of throwing', function () {
  const plan = palette.placementFor('splitter', { model: 'plc-1x8-sca', label: 'PLC 1x8' }, { hasProject: false });
  assert.strictEqual(plan.action, 'refuse');
  assert.strictEqual(plan.message.indexOf('open or create a project'), 0, plan.message);
  // An omitted option is the same shape as no project: the caller gets a refusal, never the request.
  const omitted = palette.placementFor('ont', { model: 'gpon-ont-4ge', label: 'ONT' });
  assert.strictEqual(omitted.action, 'refuse');
});

test('a part with no label or model is still answered, never thrown at', function () {
  const plan = palette.placementFor('connector', undefined, { hasProject: true });
  assert.strictEqual(plan.action, 'refuse');
  assert.strictEqual(plan.model, null);
  assert.ok(plan.message.indexOf('connector is a connector') !== -1, plan.message);
});

test('what the refusal prevents, measured on the engine: a phantom closure node charges a splice', function () {
  // The defect's cost, as a regression number: the plant the bug built (a connector's model on a
  // closure node) is a joint, and a joint is one fusion splice = 0.1 dB. ODN 0.64 -> 0.74 dB on a
  // 180 m g657a2-drop-2 drop (0.22 dB/km: 180 x 0.22 / 1000 = 0.04 dB of fibre, plus 2 x sc-apc).
  const clean = {
    name: 'clean',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.502, lon: -0.1 }
    ],
    spans: [{ id: 's1', from: 'n1', to: 'n2', cable: 'g657a2-drop-2', lengthM: 180 }]
  };
  const phantom = {
    name: 'phantom',
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n3', type: 'closure', model: 'e2000-apc', name: 'E2000/APC connector pair', lat: 51.501, lon: -0.1 },
      { id: 'n2', type: 'ont', model: 'gpon-ont-4ge', lat: 51.502, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n3', cable: 'g657a2-drop-2', lengthM: 100 },
      { id: 's2', from: 'n3', to: 'n2', cable: 'g657a2-drop-2', lengthM: 80 }
    ]
  };
  const a = engine.network.allOntBudgets(clean, registry, {})[0].result;
  const b = engine.network.allOntBudgets(phantom, registry, {})[0].result;
  assert.strictEqual(a.odnLossDb, 0.64);
  assert.strictEqual(b.odnLossDb, 0.74);
  // And the model is not even a closure: the validator warns, which is why the save went through.
  const validated = engine.network.validate(phantom, registry);
  assert.strictEqual(validated.ok, true);
  assert.ok(validated.warnings.some(function (w) { return w.indexOf('unknown closure model "e2000-apc"') !== -1; }),
    validated.warnings.join(' | '));
});

test('the page loads the rule and the click uses it', function () {
  const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'), 'utf8');
  const app = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  assert.ok(html.indexOf('<script src="/palette.js"></script>') !== -1, 'index.html does not load palette.js');
  assert.ok(html.indexOf('/palette.js') < html.indexOf('/app.js'), 'palette.js must load before app.js');
  assert.ok(app.indexOf('GFPalette.placementFor(kind, part') !== -1, 'pickPart does not use the tested rule');
  assert.ok(app.indexOf('GFPalette.actionFor(kind)') !== -1, 'the palette row does not mark a budget part');
  // The chain of ternaries that collapsed every unnamed kind into a closure node is gone.
  const fallthrough = "'ont' : 'closure'";
  assert.strictEqual(app.indexOf(fallthrough), -1, 'pickPart still falls through to a closure node');
});

done();
