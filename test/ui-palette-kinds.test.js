'use strict';
// The palette listed seven of the catalogue's eight kinds, and the missing one was the customer end of
// an active plant.
//
// `web/app.js` carried the display order as a literal inside `renderPalette`:
// `['olt', 'splitter', 'ont', 'cable', 'closure', 'connector', 'splice']`. `web/palette.js` already
// knew `transceiver` is a node - `NODE_TYPE.transceiver = 'ont'`, and
// `test/ui-palette-placement.test.js` holds `placementFor('transceiver', ...)` to a node plan - so the
// palette could place a transceiver and never offered one to click. An active plant's customer end is
// an ONT node carrying a transceiver model (engine/design.js `emitTerminalTree`, engine/network.js
// `NODE_TYPES` has no transceiver), and a GPON ONT model on that node is refused by the write gate,
// so the one part that is legal there could not be picked from the page at all.
//
// The order is a value in `web/palette.js` now, beside the rule that reads a kind, so a kind added to
// the catalogue and not shown here is a failing test rather than a palette nobody can explain.
const fs = require('fs');
const path = require('path');
const { test, assert, done } = require('./harness');
const palette = require('../web/palette');
const parts = require('../engine/parts');

function appSource() {
  return fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
}

test('the palette lists every kind the catalogue carries, once each', function () {
  const order = palette.KIND_ORDER;
  assert.ok(Array.isArray(order), 'KIND_ORDER must be a list');
  // By set: the display order is the palette's to choose (an OLT first, a connector last), the
  // membership is not.
  assert.deepStrictEqual(order.slice().sort(), parts.KINDS.slice().sort(),
    'the palette lists ' + order.join(', ') + ' and the catalogue carries ' + parts.KINDS.join(', '));
  assert.strictEqual(new Set(order).size, order.length, 'a kind is listed twice: ' + order.join(', '));
});

test('a transceiver is listed, because it is the customer end of an active plant', function () {
  // gh: the literal in `renderPalette` stopped at `ont`, so the 37 transceiver rows `/api/parts`
  // answers were never drawn - and the palette can place one (`placementFor` -> node type `ont`).
  assert.ok(palette.KIND_ORDER.indexOf('transceiver') !== -1,
    'the palette offers no transceiver row: ' + palette.KIND_ORDER.join(', '));
  const plan = palette.placementFor('transceiver', { model: 'x', label: 'X' }, { hasProject: true });
  assert.strictEqual(plan.action, 'node');
  assert.strictEqual(plan.type, 'ont');
});

test('every listed kind is answered by the rule the click runs', function () {
  for (const kind of palette.KIND_ORDER) {
    const plan = palette.placementFor(kind, { model: 'm', label: 'M' }, { hasProject: true });
    assert.ok(plan && typeof plan.action === 'string', kind + ' has no action');
    assert.ok(['node', 'cable', 'refuse'].indexOf(plan.action) !== -1, kind + ': ' + plan.action);
  }
});

test('the page reads the one order, and carries no second copy of it', function () {
  const app = appSource();
  assert.ok(app.indexOf('palette.KIND_ORDER') !== -1 || app.indexOf('GFPalette.KIND_ORDER') !== -1,
    'renderPalette does not read the shared order');
  assert.strictEqual(app.indexOf("['olt', 'splitter', 'ont'"), -1,
    'app.js carries a second copy of the kind order');
});

done();
