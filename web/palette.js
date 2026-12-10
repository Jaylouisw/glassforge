/**
 * What a click in the Parts palette does.
 *
 * The palette is the catalogue, so it lists every kind the engine carries - cables, splitters, OLTs,
 * ONTs, closures, connectors (`web/app.js`, `renderPalette`). A click then has to do one of three
 * things, and the rule used to be a chain of ternaries that quietly collapsed everything else into
 * "closure": clicking a connector (`e2000-apc`) or a splice (`fusion`) answered 200 and added
 * `{ type: 'closure', model: 'e2000-apc' }`. An unknown closure model is a validator *warning*, so
 * the plant saved; once a span was drawn through that node it was a joint on the path and the budget
 * charged it. Measured on `main` at c15b775, OLT -> ONT over 180 m of `g657a2-drop-2`:
 *
 *   straight path             ODN 0.64 dB   fibre + 2 x sc-apc connector
 *   through the click-built node ODN 0.74 dB   fibre + 1 x fusion splice + 2 x sc-apc connector
 *
 * - a splice the budget was already charging at the ends, bought a second time, and a splice schedule
 * with a row at a node named after a connector.
 *
 * The same function had no project guard: with no project open the palette is still drawn, and
 * clicking a part threw `Cannot read properties of null (reading 'id')` out of the click handler - no
 * banner, so the palette read as dead rather than as "open a project first".
 *
 * The rule lives here, and not inside the render function, for the reason `dom.js` and `signal.js`
 * exist: a decision buried in a builder can only be asserted by grepping the builder. This one is a
 * kind in and a plan out, and `test/ui-palette-placement.test.js` drives it in Node.
 *
 * Works in the browser (`GFPalette`) and in Node (`module.exports`).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GFPalette = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * Kinds the canvas draws a node for, mapped to the type the plant stores.
   *
   * `transceiver` is the customer end of an active plant, and the plant models it as an `ont` node
   * carrying a transceiver model (`engine/network.js` `NODE_TYPES` has no `transceiver`); the root of
   * an active plant is a `headend` node, also modelled with an optic's model. Whether a transceiver
   * is legal at a customer end is the root's decision and the write gate's (`SPEC` section 1), not the
   * palette's - a PON root refuses one by name with a 400.
   */
  const NODE_TYPE = { olt: 'olt', closure: 'closure', splitter: 'splitter', ont: 'ont', transceiver: 'ont' };

  /**
   * The one kind that can be the root of an active plant.
   *
   * A `headend` node carries a transceiver model (`SPEC` section 1: an `olt` root takes an ONT
   * model, a `headend` root a transceiver model), and the catalogue has no `headend` kind for the
   * palette to list - the node type exists and the part kind does not. So the root is an *optic
   * placed as the root*, which is the shape `engine/design.js` emits for an active plant
   * (`{ type: 'headend', model: 'sfp-1g-lx-10km' }`) and the shape a project the API built
   * describes. Without this option the palette places an active plant's customers (`NODE_TYPE`
   * maps every optic to `ont`) and never its root, so a plant drawn by hand failed the write gate
   * with `exactly one olt or headend node is required, found 0` (gh#1140).
   */
  const HEADEND_KIND = 'transceiver';

  /**
   * The two placements a click can ask for: the customer end (the default, and what a plain click on
   * an optic still means) and an active plant's root.
   *
   * A role outside these two is refused by name rather than read as the customer end: the whole point
   * of the option is that it says which end of the plant is being drawn, and a role nobody can read
   * would answer a root request with a customer.
   */
  const ROLES = ['customer', 'headend'];

  /**
   * Every kind the catalogue carries, in the order the palette draws them.
   *
   * This was a literal inside `renderPalette` and it stopped at `ont`, so `transceiver` - the
   * customer end of an active plant, and a kind this module already places
   * (`NODE_TYPE.transceiver`) - had no row: `/api/parts` answers 37 transceiver parts and the page
   * drew none, while the write gate refuses a GPON ONT model on that node ("an active network
   * (headend root) needs a transceiver at the customer end, not an ONT"). A plant that can be
   * designed and imported could not be drawn end to end.
   *
   * One statement of one fact: the builder reads this list and `test/ui-palette-kinds.test.js`
   * holds its membership to `engine/parts.js` `KINDS`, so a kind added to the catalogue cannot go
   * unlisted. The order itself is display only - an OLT first, the parts the budget charges last.
   */
  const KIND_ORDER = ['olt', 'splitter', 'ont', 'transceiver', 'cable', 'closure', 'connector', 'splice'];

  /**
   * Kinds that are parts the budget charges, never a node the canvas draws: what the part is, and
   * where the budget charges it. The two sentences differ because the two parts are charged
   * differently - a connector at each end of the ODN and at both ends of a connectorised splitter, a
   * splice once at every closure node on the path.
   */
  const BUDGET_KIND = {
    connector: {
      what: 'a connector',
      where: 'at the OLT, the ONT and both ends of a connectorised splitter'
    },
    splice: {
      what: 'a splice',
      where: 'once at every closure node the path crosses'
    }
  };

  /** Classify a kind on its own, without a part or a project: what a row in the palette promises. */
  function actionFor(kind) {
    if (kind === 'cable') return { action: 'cable' };
    if (Object.prototype.hasOwnProperty.call(NODE_TYPE, kind)) {
      return { action: 'node', type: NODE_TYPE[kind] };
    }
    return { action: 'refuse' };
  }

  /** The part as the sentence names it: its label when the catalogue gives one, its model otherwise. */
  function nameOf(part, kind) {
    if (part && typeof part.label === 'string' && part.label) return part.label;
    if (part && typeof part.model === 'string' && part.model) return part.model;
    return String(kind);
  }

  /**
   * What clicking this part should do: `{ action, type?, model?, message? }`.
   *
   * `opts.hasProject` is required for a node, because a part is added to the plant of the project
   * that is open - and an absent project is exactly the shape that used to throw. A caller that
   * forgets the option gets the refusal, never the request.
   *
   * `opts.as` is which end of the plant is being drawn: `customer` (the default, a plain click) or
   * `headend` (an active plant's root, which is an optic placed as the root - `HEADEND_KIND`). It is
   * read before the kind is classified, so `cable` asked to be a head end is refused rather than
   * answering the cable branch and selecting a cable for new spans.
   */
  function placementFor(kind, part, opts) {
    const o = opts || {};
    const model = part && typeof part.model === 'string' ? part.model : null;
    const who = nameOf(part, kind);
    const role = o.as === undefined ? 'customer' : o.as;
    if (ROLES.indexOf(role) === -1) {
      return {
        action: 'refuse', model: model,
        message: 'the palette places a part as ' + ROLES.map(function (r) { return JSON.stringify(r); }).join(' or ') +
          ' and this request asks for ' + JSON.stringify(role) + ' - a role the rule cannot read is refused ' +
          'rather than read as the customer end, so the end the click meant is never a guess'
      };
    }
    if (role === 'headend') {
      if (kind !== HEADEND_KIND) {
        return {
          action: 'refuse', model: model,
          message: who + ' cannot be the head end of an active plant - the root is a "headend" node ' +
            'carrying a transceiver model (SPEC section 1), so the head end is an optic, and a ' + kind +
            ' is not one'
        };
      }
      if (o.hasProject !== true) {
        return {
          action: 'refuse', type: 'headend', model: model,
          message: 'open or create a project before placing a ' + kind + ' as the head end - a part is ' +
            'added to the plant of the project that is open, and none is'
        };
      }
      return { action: 'node', type: 'headend', model: model };
    }
    const verdict = actionFor(kind);
    if (verdict.action === 'cable') {
      return { action: 'cable', model: model, message: 'Cable for new spans: ' + who };
    }
    if (verdict.action === 'refuse') {
      const budgetPart = BUDGET_KIND[kind];
      if (budgetPart) {
        return {
          action: 'refuse', model: model,
          message: who + ' is ' + budgetPart.what + ' - the budget charges it ' + budgetPart.where + ', so it ' +
            'is a part on the bill, not a node on the map. Draw a closure where the glass is joined'
        };
      }
      return {
        action: 'refuse', model: model,
        message: 'the palette cannot place a "' + kind + '" part: it places OLT, closure, splitter and ONT ' +
          'nodes and selects the cable for new spans'
      };
    }
    if (o.hasProject !== true) {
      return {
        action: 'refuse', type: verdict.type, model: model,
        message: 'open or create a project before placing a ' + kind + ' - a part is added to the plant of ' +
          'the project that is open, and none is'
      };
    }
    return { action: 'node', type: verdict.type, model: model };
  }

  return { actionFor: actionFor, placementFor: placementFor, NODE_TYPE: NODE_TYPE, KIND_ORDER: KIND_ORDER };
});
