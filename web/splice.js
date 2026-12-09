/**
 * The Splice tab's thread: the strands at one splice point, addressed in the cable they are in.
 *
 * The tab read the cable geometry out of state.registry, the payload the palette is drawn from.
 * loadParts(term) replaces that payload with /api/parts?q=..., so after anything is typed in the
 * Parts search the span's cable is not in the list at all: fibersPerTube fell back to the engine's
 * twelve-per-tube default and fiberCount to "unknown". Measured on this engine with the
 * `atlas-lite-airblown-24` cable (24 fibres per tube) carrying strand 13 through a closure:
 *
 *   the printed plan (GET /print/project/:id)   T01-F13   black
 *   the Splice tab after a search               T02-F01   blue
 *
 * - the tab addressed tube 2 of a one-tube cable, and coloured the wrong position, on a sheet a crew
 * splices from. The capacity guard was lost with fiberCount too, so a hand-edited strand past the
 * cable's end was drawn instead of skipped. It is the disagreement web/signal.js, palette.js and
 * dom.js exist to prevent: a figure buried in a render function can only be asserted by grepping
 * the render function.
 *
 * Two readers, one table: the row's label and colour are fiber.bundleAddressFor's, called with the
 * geometry the catalogue states - the same call engine/network.js's spliceTable makes for the
 * printed schedule - so the tab and the page cannot address one strand two ways.
 *
 * An entry that is not a strand number, or one past the cable's end, is skipped rather than drawn
 * (the engine's carriedStrands does the same, and validate names it on save). A stored
 * strands: [0] used to reach bundleAddressFor and throw out of the click handler.
 *
 * Works in the browser (GFSplice) and in Node (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.GFSplice = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // The colour table and the addressing are the engine's own copy, served verbatim at /fiber.js
  // (index.html loads it first). In Node the module reads the same file.
  const fiber = typeof module !== 'undefined' && module.exports ? require('../engine/fiber') : null;

  function fiberOf() {
    return fiber || (typeof self !== 'undefined' && self.GFFiber) || null;
  }

  function isNum(value) {
    return typeof value === 'number' && isFinite(value);
  }

  /**
   * A strand number, or null, read the way the ledger reads one.
   *
   * The comment here used to claim this agreed with `strandIndexOf` while converting with
   * `Number()`, and it did not: `strandIndexOf` reads the engine's one decimal grammar
   * (`engine/decimal.ts`), so `"0x10"` is not a strand to the ledger and 16 to this tab. Measured
   * on a 24-fibre span holding `strands: ["0x10"]`: the ledger (and `validate`, and the printed
   * schedule) named it "not a strand number" and used 0 of 24, while the tab drew one row,
   * strand 16, T02-F04 - one plant scheduling two different fibres on paper and on screen (gh#926).
   * `"1e1"` is 10 on both sides: an exponent is a decimal literal, a radix is not.
   *
   * The grammar is copied because this file is served to the browser as it is and cannot `require()`
   * the engine, the same copy `web/app.js` carries for its head-end boxes;
   * `test/splice-tab-strand-grammar.test.js` holds this reader and `fiber`'s to
   * `decimal.decimalLiteral` spelling by spelling.
   */
  const DECIMAL_FIGURE = /^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$/;

  function strandIndex(raw) {
    if (typeof raw === 'number') return Number.isInteger(raw) && raw >= 1 ? raw : null;
    if (typeof raw === 'string') {
      const text = raw.trim();
      if (!DECIMAL_FIGURE.test(text)) return null;
      const n = Number(text);
      return Number.isInteger(n) && n >= 1 ? n : null;
    }
    return null;
  }

  /** The cable catalogue by model, from the unfiltered list the caller passes in. */
  function byModel(cables) {
    const index = new Map();
    for (const cable of cables || []) {
      if (cable && typeof cable.model === 'string') index.set(cable.model, cable);
    }
    return index;
  }

  /**
   * The geometry this span's cable states, or null where it states none. A cable the catalogue does
   * not carry - or one that publishes no fiberCount - leaves the capacity unknown rather than
   * guessing zero, exactly as spanFibreCapacity reads it.
   */
  function geometryFor(span, index) {
    const cable = span && typeof span.cable === 'string' ? index.get(span.cable) : undefined;
    const bundles = span && Number.isInteger(span.bundles) && span.bundles >= 1 ? span.bundles : 1;
    return {
      fiberCount: cable && isNum(cable.fiberCount) ? cable.fiberCount : null,
      fibersPerTube: cable && isNum(cable.fibersPerTube) ? cable.fibersPerTube : null,
      bundles: bundles
    };
  }

  /**
   * The rows of one splice point: the caller's span order, and **fibre order inside each span**.
   *
   * Fibre order is the printed schedule's order, and the two readers share it the way they share the
   * addressing. `carriedStrands` sorts a span's strands ascending because `strands: [12, 3, 1]` is
   * what an edit that appended 12 first leaves behind, and P1 on fibre 12 beside a closure printing
   * F01 first is exactly the defect gh#791 fixed for the printed schedule. The tab walked
   * the array as it found it, so one plant printed `T01-F01` first on paper and `T01-F12` first on
   * screen - the same defect one reader over, invisible to the sheet's own test (gh#808). The span
   * order is the caller's and is not sorted globally: the table has a Span column and reads across a
   * cable, and interleaving two cables into one ascending list is a sheet nobody can work from.
   *
   * `spans` are the spans touching the node ({ id, cable, bundles, strands }); `cables` is the
   * catalogue's cable list. A row is { span, index, label, fiberColor }; `skipped` counts the entries
   * that are not a strand the cable carries, which the tab does not draw.
   */
  function thread(spans, cables) {
    const GFFiber = fiberOf();
    if (!GFFiber) throw new Error('GFSplice.thread needs the engine colour table (fiber.js)');
    const index = byModel(cables);
    const rows = [];
    let skipped = 0;
    for (const span of spans || []) {
      if (!span || !Array.isArray(span.strands)) continue;
      const geometry = geometryFor(span, index);
      const seen = new Set();
      const carried = [];
      for (const raw of span.strands) {
        const strand = strandIndex(raw);
        if (strand === null) {
          skipped++;
          continue;
        }
        // Listed twice is one strand, not a fault.
        if (seen.has(strand)) continue;
        seen.add(strand);
        // Past the end of the cable (every fibre of every bundle): the ledger calls it invalid and
        // the printed schedule skips it, so the tab does too.
        if (geometry.fiberCount !== null && strand > geometry.fiberCount * geometry.bundles) {
          skipped++;
          continue;
        }
        carried.push(strand);
      }
      // The printed schedule's order: `carriedStrands` sorts ascending, and a row's port, tube and
      // tray position are all read in that order (gh#808).
      carried.sort(function (a, b) { return a - b; });
      for (const strand of carried) {
        const at = GFFiber.bundleAddressFor(strand, geometry.fiberCount, geometry.bundles,
          geometry.fibersPerTube === null ? undefined : { fibersPerTube: geometry.fibersPerTube });
        rows.push({ span: span.id, index: strand, label: at.label, fiberColor: at.address.fiberColor });
      }
    }
    return { rows: rows, skipped: skipped };
  }

  return { thread: thread, strandIndex: strandIndex };
});
