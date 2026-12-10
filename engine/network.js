'use strict';
/**
 * The plant: OLT -> feeder -> closures and splitters -> drop -> ONT.
 *
 * A design is a tree, not a graph. Every ONT has exactly one path back to one PON port, and that
 * path is what a power budget, a splice diagram and a cable order are all derived from. Making the
 * tree explicit (and refusing cycles) is what keeps those three numbers describing the same network.
 *
 *   nodes: [{ id, type: 'olt'|'closure'|'splitter'|'ont', model?, name, lat?, lon? }]
 *   spans: [{ id, from, to, cable, lengthM, strands?: [1, 7], splices?: n, closures?: n }]
 *
 * `spans[].strands` are the strand indices **in use** on that span (1-based, as `fiber.js` numbers
 * them). Omit it and the span carries nothing: spare capacity, not zero capacity.
 */

const budget = require('./budget');
const partsModule = require('./parts');
const fiber = require('./fiber');
const geo = require('./geo');
const cableClass = require('./cable-class');
// One decimal grammar for every text figure a caller can write (#759, #840, #848): a strand
// index is a decimal figure too, and `Number('0x7')` is 7.
const decimal = require('./decimal');
// The near-miss matcher every other refusal in the engine answers a one-keystroke type with
// (`engine/design-fields.ts`). A node type is a field-like token from the same vocabulary, so a
// typo in it is the same question: which word was meant (#584).
const designFields = require('./design-fields');
// The optic pair's own rule - rate, then window - composed once (`engine/optic-pair.ts`) so this
// gate and `budget.pointToPoint` refuse the same pairs (gh#1014).
const opticPair = require('./optic-pair');
// The two windows of one optic, for the cable rule below: an active link is budgeted at the
// window each end launches on (gh#1023), and that reading is `engine/optic-window.ts`'s.
const opticWindow = require('./optic-window');

// The drop class's length limit, from its one definition (engine/cable-class.ts; engine/design.js
// reads the same constant when it chooses a cable).
const DROP_CABLE_MAX_M = cableClass.DROP_CABLE_MAX_M;

const NODE_TYPES = ['olt', 'headend', 'closure', 'splitter', 'ont'];

/**
 * The fields a node and a span carry: one list per entry, shared by every writer.
 *
 * `project.apply`'s `add-node`/`add-span` refused a field the op does not store (`span.lenghtM`), and
 * that refusal is the right rule - a field nothing reads is a setting that never arrives, and the
 * caller holds a 200 for a node or a span saved without it. `PUT` merges the body into the saved
 * project and a project file is JSON somebody can edit, and neither door had the rule: a span holding
 * `bundle: 3` (one edit from `bundles`) validated clean and `/bom` bought one cable where the caller
 * asked for three (gh#667). The two lists live here, beside `validate`, so the writer and the gate
 * cannot drift apart on what the model holds.
 *
 * The gate refuses a key that is a **near miss** of one of these (the narrow rule `designFields`
 * documents), not every unknown key: a caller's own bookkeeping key is not a typo, and a project file
 * may carry one without being a contradiction.
 *
 * `ratio` is here because it is a stored field, not a derived value: a splitter node may echo the
 * figure its part publishes (SPEC section 1, and `validate` below refuses an echo that disagrees),
 * and `PUT` stores it whole. Without it in this list `/ops add-node` refused the one field the other
 * writer saves - two writers describing one node two ways, which is the drift this list stops.
 */
const NODE_FIELDS = ['id', 'type', 'model', 'name', 'lat', 'lon', 'ratio'];
const SPAN_FIELDS = ['id', 'from', 'to', 'cable', 'lengthM', 'strands', 'splices', 'closures',
  'bundles', 'dropReserveM', 'purpose', 'route', 'feedsOnts', 'feedsSplitters'];

// The root of the plant: a PON's OLT, or the aggregation point of an active network. Exactly one,
// and its type decides how every path under it is budgeted.
const ROOT_TYPES = ['olt', 'headend'];

/**
 * The purposes a span may carry - the vocabulary `GLOSSARY.md` defines, not a free-text label.
 *
 * Two readers match it by exact string: `orderSplitterCables` below reads `splitter-tail` to know a
 * 1 m tail into a splitter site is that splitter's **input** (gh#303), and `design.runsOf` reports a
 * `drop` span as the one that feeds a single ONT. A word one letter out (`spliter-tail`,
 * `home_run`, `Distribution`) is not a purpose either reader can use, and `add-span` refuses only a
 * value that is not a word at all - so until this list existed, a plant could carry a label nothing
 * read and nothing questioned.
 */
const SPAN_PURPOSES = ['feeder', 'distribution', 'drop', 'splitter-tail', 'tree', 'home-run', 'link'];

/**
 * The plant-level root rule, stated once.
 *
 * Two OLTs is not a design with a spare - it is two designs in one file. Everything the engine
 * derives (the path, the cascade, the port count) would silently be about whichever root happened to
 * be found first, so the count is checked rather than guessed, and the count is quoted so the fault
 * cannot be mistaken for one customer's problem.
 */
function rootCountMessage(found) {
  return 'exactly one olt or headend node is required, found ' + found;
}

/**
 * The root as a sentence that points at it should name it.
 *
 * A plant's root is the OLT on a PON and the head-end on an active network, and SPEC §1 makes the
 * root's type the thing that picks the technology. Two sentences - the budget's "not connected"
 * error and the validator's matching warning - called both "the head-end", so a PON planner with an
 * unplaced ONT was pointed at a node the project does not contain. The budget has told "the OLT
 * receiver" and "the head-end optic" apart for the same reason; this is the plant-level sentence
 * catching up.
 */
function rootNoun(root) {
  return root && root.type === 'headend' ? 'the head-end' : 'the OLT';
}

function rootNodes(plant) {
  return listOf(plant, 'nodes').filter(function (n) { return n && ROOT_TYPES.indexOf(n.type) !== -1; });
}

/**
 * Which catalogue kinds a node's `model` may name.
 *
 * A customer endpoint is an `ont` on a PON and a `transceiver` on an active network - same node type,
 * different hardware - because "the thing at the house" is one concept in the plant and two kinds in
 * the catalogue. Resolution goes by what the model actually is, never by assuming the type implies it.
 */
const MODEL_KINDS = {
  olt: ['olt'],
  headend: ['transceiver'],
  splitter: ['splitter'],
  ont: ['ont', 'transceiver'],
  closure: ['closure']
};

function isNum(v) { return typeof v === 'number' && isFinite(v); }

/**
 * A plant entry the lists can read: an object, not `null`, not an array.
 *
 * A project is a JSON file, and a JSON file can hold `null` where an object belongs - a hand edit
 * with a stray comma, a merge that dropped a line, an import that kept a blank. `validate` names
 * that entry (`nodes[3] is not a node object`); the derived readers - capacity, stats, the strand
 * ledger, the splice sheet - also run on files that never met the save gate, so they skip it rather
 * than dereference it. Measured before this guard, driven through the real server: a `null` beside a
 * valid OLT answered `500 Cannot read properties of null (reading 'type')` on `GET /api/projects/:id`
 * and on `PUT`, where the caller's own file was being blamed on the server.
 */
function isEntry(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * A plant list, read as the list it is.
 *
 * `nodes` and `spans` are arrays in every plant this engine writes, but a project is also a JSON
 * file a person can edit, and `{}` or a string where a list belongs is a fault `validate` names by
 * field (`nodes must be an array`). The derived readers run on files that never met that gate -
 * `GET /api/projects/:id`, the printed plan, the picker - and a project the user cannot open is a
 * project they cannot fix, so a non-list is read as the empty list here and the sentence is left to
 * `validate`. Measured before this guard, driven through the real server against a file holding
 * `"nodes": {}` and a healthy OLT: `GET /api/projects/:id` answered `500 (project.nodes ||
 * []).filter is not a function`, the picker drew it as "(unreadable) <id>.json", the printed plan
 * threw from `stats`, and an edit threw out of `next.nodes.some`.
 */
function listOf(plant, key) {
  const value = plant ? plant[key] : undefined;
  return Array.isArray(value) ? value : [];
}

/**
 * A splice or closure count on a span.
 *
 * Absent means none - the design builders omit the field on a span with nothing to count - so
 * `undefined` is valid and the BOM reads it as 0. Otherwise it is a non-negative whole number, or a
 * list of splices, which the BOM counts by its length. Text, a negative, a fraction and `null` are
 * not priceable: `cableToBuy` throws its own sentence for them, and at `/bom` that sentence arrives
 * as a 500 blaming the server for the caller's field. Refused here instead, by span and by field.
 */
function isSpanCount(value) {
  if (value === undefined) return true;
  return Array.isArray(value) || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
}

/**
 * A span's splice or closure count as the number the BOM prices: a count, or a list counted by its
 * length.
 *
 * This is deliberately the same reading `length.billOfMaterials` makes (`Array.isArray -> .length`,
 * a number as itself, anything else as 0), so the warning below counts the joints the purchase order
 * pays for and not a second, hopeful reading of its own. A value `isSpanCount` has already refused
 * reads as 0 here: the plant is being refused, and a warning on one of its spans would be a second,
 * quieter verdict on the same mistake.
 */
function spanJointCount(span, field) {
  const value = span[field];
  if (Array.isArray(value)) return value.length;
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;
}

/** `1 splice`, `2 splices` - the noun the warning names. */
function jointPhrase(count, noun) {
  return count + ' ' + noun + (count === 1 ? '' : 's');
}

/**
 * How many cables run a span.
 *
 * A span is one route but not always one cable: auto-design sets `bundles` when the fibres it has to
 * carry do not fit the largest cable in the ladder, so a 160-fibre trunk is two 144-fibre cables over
 * the same measured route. Absent means one cable. Zero is not a cable count - it would buy no cable
 * for a span that is drawn on the map - and a fraction is not one either, so both are refused by name
 * rather than read as one.
 */
function isBundleCount(value) {
  if (value === undefined) return true;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/**
 * A count the designer writes on a span's run table: `feedsOnts` and `feedsSplitters`.
 *
 * `engine/design.js` writes both as whole counts (`feedsOnts: 0` on a splitter tail, `1` on a drop,
 * `edge.terminals` on a distribution or tree span, `null` on a feeder; `feedsSplitters` is
 * `edge.terminals` on a feeder), `docs/AUTO-DESIGN.md` describes them as counts, and `add-span`/`PUT`
 * keep them so a designed span can be re-added unchanged. Absent means "not annotated", `null` is how
 * the designer spells "not recorded on this span", and otherwise the value is a whole count at or
 * above 0 - never text, a fraction or a negative. The one reader that consumes the field
 * (`design.js`'s summary) reads it with `||`, so a value the gate never checked is the value the
 * summary reports.
 */
function isFeedsCount(value) {
  if (value === undefined || value === null) return true;
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/** What each of the two run-table counts counts, in the sentence that refuses a value. */
const FEEDS_MEANING = {
  feedsOnts: 'the number of ONTs the span feeds',
  feedsSplitters: 'the number of splitters the span feeds'
};

/**
 * A `feedsOnts`/`feedsSplitters` refused by the value that arrived - or `null` for a readable one.
 *
 * One sentence, built here, because the two readers of the field are the write gate and any surface
 * that quotes its faults; `add-span` keeps the door's own wording (`span.feedsOnts must be ...`)
 * because a span being added has no id to name yet, exactly as `bundles` and `dropReserveM` read.
 */
function feedsCountProblem(span, field) {
  if (isFeedsCount(span[field])) return null;
  return 'span "' + span.id + '" has an invalid ' + field + ' count ' + showValue(span[field]) +
    ' - ' + field + ' is ' + FEEDS_MEANING[field] + ', the count the designer records on its run ' +
    'table, so it is a whole count at or above 0, or null for "not recorded" - a value that is ' +
    'not a count is refused rather than read as none';
}

/**
 * A span's bundle count refused by the value that arrived - or `null` for a readable one.
 *
 * One rule, one sentence: `validate` refuses the plant with this, and `strandLedger` puts the same
 * words on the row the Strands tab prints. The ledger read a value `isBundleCount` refuses as one
 * cable (`bundles: 0`, `2.5`, `"2"` all reported `bundles: 1` with 12 spare), so a span the gate
 * will not save read as idle capacity on the tab - the disagreement between a read surface and the
 * gate that `closure-capacity.test.js` exists to prevent, one field over. The row reports the count
 * as `null` rather than one cable, because a capacity read from a count the span does not state is a
 * figure nobody can act on.
 */
function bundlesCountProblem(span) {
  if (isBundleCount(span.bundles)) return null;
  return 'span "' + span.id + '" has an invalid bundles count ' + showValue(span.bundles);
}

/**
 * A span's strand list refused by the value that arrived - or `null` for a readable one.
 *
 * `strands` is a list, or absent (a cable drawn with nothing assigned). Every reader walks it as
 * one: the ledger counts its length into `used`, the splice schedule addresses each entry, and a
 * design's `runs[].strands` is `.length`. A value that is not a list is not "no strands", and the
 * ledger read it as exactly that - `"1,2"` showed 0 of 12 used with no fault on the row while the
 * gate refused the same plant - so the sentence is written once here and both surfaces print it.
 */
function strandsListProblem(span) {
  if (span.strands === undefined || Array.isArray(span.strands)) return null;
  return 'span "' + span.id + '" has an invalid strands list "' + quotedValue(span.strands) +
    '" - strands is a list of the strand numbers in use, and a value that is not a list is ' +
    'refused rather than read as no strands';
}

/**
 * A span's additional reserve, in metres.
 *
 * `dropReserveM` is a term of the bill of materials: `billOfMaterials` hands it to `cableToBuy`,
 * which adds it to the design length, so it moves the purchase order exactly like `bundles` does.
 * Absent means none. Otherwise it is a non-negative finite number of metres - a negative reserve
 * shortens the order, and text is not a length. `add-span` has refused such a value by name, but
 * `PUT` copies the body into the saved project and this validator never looked at the field, so
 * `-5` was stored with a 200 and every `/bom` for it answered `500 dropReserveM must be a
 * non-negative number, got -5` - the server blamed for the caller's own span. One rule, one
 * sentence, for the write gate and for the BOM's hand-edited-file scan.
 *
 * `null` is none, exactly as `cableToBuy`'s `nonNegative` reads it (it falls back on `undefined` and
 * `null` alike). A file written by a tool that stores `null` for an unset reserve was priced by the BOM
 * - 1030 m for a 1000 m route, the overlength only - and refused by this gate as "an invalid
 * additional reserve null": two readers of one field disagreeing about whether the file is readable.
 * The gate accepts exactly what the purchase reads, so a value the purchase prices as zero reserve is
 * not a fault.
 */
function isReserveM(value) {
  if (value === undefined || value === null) return true;
  return typeof value === 'number' && isFinite(value) && value >= 0;
}

/** The sentence a bad `dropReserveM` is refused with, or `null` for a readable one. */
function reserveProblem(span) {
  if (isReserveM(span.dropReserveM)) return null;
  return 'span "' + span.id + '" has an invalid additional reserve ' + showValue(span.dropReserveM) +
    ' - dropReserveM is a non-negative number of metres the bill of materials adds to the span, ' +
    'so a value that is not metres is refused rather than priced as zero';
}

/**
 * A span's measured length, refused by the value that actually arrived - or `null` for a readable one.
 *
 * `lengthM` was the last span field with no renderer (gh#517). `add-span` has quoted the value since
 * gh#438, but the three readers that run on a *stored* file - `validate` (the project page and a
 * `PUT`), `length.billOfMaterials` and the `/bom` pre-scan in `server/index.js` - each answered one
 * sentence for four different states:
 *
 *   absent, `null`, `0`, `"300"`, `-5`  ->  `span "s1" has no measured length`
 *
 * A form that posts `"300"` was told to measure a route it had already measured, and a hand-edited
 * `-5` was told the field was missing, so the caller had to open the file to find a value the
 * sentence never printed. This is the same rule as gh#506 on `/api/design/length` and gh#438 on the
 * other span fields: render the value as the JSON that carried it, and call a field *missing* only
 * when the key is absent (or `null`: two writers of the file use `null` for "not set yet").
 *
 * One sentence for all three readers, because the server's scan exists to answer the same 400 the
 * BOM would throw - two wordings for one fault is how the API and the printed plan come to describe
 * one span differently. `fallbackLabel` keeps the `#<index>` name the BOM and the file scan use for a
 * span with no id, which `validate` has already refused by then.
 */
function measuredLengthProblem(span, fallbackLabel) {
  const label = span.id || fallbackLabel || '?';
  const value = span.lengthM;
  // A key that is not there, or is deliberately unset, is the field the file is missing. Zero is
  // also no measured length: a span that covers no ground cannot be priced, and `cableToBuy`'s own
  // 0 m route is a route somebody drew, not a span between two nodes.
  if (value === undefined || value === null || value === 0) {
    return 'span "' + label + '" has no measured length - measure the route in metres';
  }
  if (typeof value === 'number') {
    if (isFinite(value) && value > 0) return null;
    if (isFinite(value)) {
      return 'span "' + label + '" has measured length ' + showValue(value) +
        ' - a route runs forward from where it starts, so a negative is not a distance in metres';
    }
    return 'span "' + label + '" has measured length ' + showValue(value) +
      ', which is not a finite number of metres - a length is a finite distance';
  }
  // Text, a boolean, an array, an object. The value is quoted as the JSON that carried it, so the
  // quotes on `"300"` are visible as the fault rather than the number reading as missing.
  return 'span "' + label + '" has measured length ' + showValue(value) +
    ', which is not a number of metres - ' +
    (typeof value === 'string'
      ? 'the quotes are the fault, not a missing route'
      : 'a length is a number, and this is not one');
}

/**
 * The route a span pulls, in metres: its measured length once for every cable it runs - or `null`
 * when either figure cannot be read (the span's own fault, which `measuredLengthProblem` and
 * `bundlesCountProblem` already name).
 *
 * Two finite figures can still make an unrepresentable one - 1e+308 m over 100000 cables is
 * `Infinity` - and that product is returned rather than folded into `null`, because it is not the
 * same fault as an unreadable field: `routeOverflowsM` below is the test that names it, and `null`
 * would leave the validator silent about a span `length.billOfMaterials` refuses to price.
 *
 * This is the figure `length.billOfMaterials` prices, and `routeRoundsAwayM` / `routeOverflowsM`
 * below are the one place each of its two refusals is decided, so the BOM and the validator cannot
 * disagree about which spans are priceable (gh#743).
 */
function pulledRouteM(span) {
  const bundles = span.bundles === undefined ? 1 : span.bundles;
  if (!isNum(span.lengthM) || !isBundleCount(bundles)) return null;
  return span.lengthM * bundles;
}

/**
 * Is a pulled route beyond what a purchase order can carry?
 *
 * The product of two finite figures is not always finite (1e+308 m over 100000 cables), and
 * `length.billOfMaterials` refuses that span by name. This is the predicate behind that refusal, so
 * the warning `validate` raises at the write gate and the BOM's exception are one rule: it used to
 * be an `isFinite` test inside the BOM only, and a plant no purchase surface could price answered
 * `errors: [] warnings: []` on the project page. The truth table is the two infinities and nothing
 * else: `NaN` is not a route, so it is not a route that overflows either - `routeRoundsAwayM` below
 * answers `false` for it for the same reason - and a non-number is the unreadable-field channel the
 * validator already names.
 */
function routeOverflowsM(routeM) {
  return routeM === Infinity || routeM === -Infinity;
}

/**
 * Does a pulled route round to 0.00 m at the 2 dp a purchase order is quoted in?
 *
 * `Math.round(m * 100)` and not a `< 0.005` comparison, because that is the arithmetic
 * `length.billOfMaterials` prices with: 0.005 m quotes as 0.01 m, so it is a (very small) purchase,
 * and 0.0049 m is not. Callers pass a route their own readers have already found readable and
 * positive, so a non-finite or absent value is simply not a route that rounds away.
 */
function routeRoundsAwayM(routeM) {
  return isNum(routeM) && Math.round(routeM * 100) <= 0;
}

/**
 * A span's `purpose` outside the vocabulary, as the warning that reports it - or `null`.
 *
 * `purpose` is not decoration. The splice sheet reads `splitter-tail` to order a splitter's cables
 * (input first, outputs numbered) and `design.runsOf` reads `drop` to say which span feeds one ONT;
 * both compare the whole string, so `Splitter-Tail` or `splitter tail` is not a near miss to them -
 * it is a span with no purpose, and the label on the drawing is the only place the word would
 * appear. The two derived answers then describe a plant the label does not, which is the shape
 * gh#303 and gh#157 are both about.
 *
 * A warning and not an error: a word nobody defined is a question about the drawing, not a
 * contradiction in the plant, and a project a tool wrote with its own label must still open. The
 * warning rides the 200 (`/ops` and `PUT` return `warnings`), so the typo is visible where it is
 * made instead of only in the printed plan.
 *
 * `null` and an absent field are "not said yet" - a span added from the palette carries neither -
 * and are not a fault. The value is quoted through `showValue`, so a padded `" drop "` shows the
 * spaces that stop it matching, and `42` shows as a number rather than as the text `"42"`.
 */
function purposeProblem(span) {
  const value = span.purpose;
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && SPAN_PURPOSES.indexOf(value) !== -1) return null;
  return 'span "' + span.id + '" has purpose ' + showValue(value) + ', which is not a purpose the ' +
    'engine reads - the splice sheet matches "splitter-tail" exactly to order the cables at a ' +
    'splitter, and the run table matches "drop" to say which span feeds one ONT, so this span ' +
    'is read as an ordinary tree span and the word appears nowhere but the drawing: use one of ' +
    SPAN_PURPOSES.join(', ') + ', or drop the field';
}

/**
 * A value as the JSON body sent it: `1.5` is a number and `"1.5"` is text, `null` is null.
 *
 * A count refusal is only useful if the caller can read back which shape arrived. `1.5` and
 * `"1.5"` are two different mistakes with two different fixes - send a whole number, or stop
 * quoting it - and `String()` in a quoted template rendered both as `"1.5"`, so the text round
 * trip could not be seen. It is the same renderer `coordinateProblem` uses for `lat`/`lon`
 * (`engine/project.js`), so one value is described one way on both writers of this rule:
 * `add-span`, which refuses it while the caller is looking, and `validate`, which refuses it on a
 * `PUT` body or a hand-edited file.
 */
function showValue(value) {
  if (typeof value === 'number' && !isFinite(value)) return String(value);
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text;
}

/**
 * A node id a refusal could not find, rendered as the JSON that arrived.
 *
 * `unknown node "n9"` is built at five operations and in `validate`, and an id is not always the
 * string the caller meant to send: `{ from: { id: 'n1' } }` (the node instead of its id) read
 * `unknown node "[object Object]"`, `[]` read `unknown node ""` - the same sentence as the empty id
 * that has a different fix - and `5` read `unknown node "5"`, which cannot be told from `"5"`.
 * The rest of the engine renders a value as the JSON that arrived (`showValue`) and names the
 * remedy; a node is named by its id, the string such as "n1" the plant gives it.
 */
function unknownNodeProblem(value) {
  return 'unknown node ' + showValue(value) + ' - a node is named by its id, a string such as "n1"';
}

/**
 * A span id a refusal could not find, rendered the way `unknownNodeProblem` renders a node's.
 *
 * `remove-span` built this sentence by concatenation, so it kept the bug the node sentence was fixed
 * for (gh#591): `{ id: {} }` answered `unknown span "[object Object]"`, `[]` answered `unknown span
 * ""` - the same words as an id the caller left empty, which has a different fix - and `5` answered
 * `unknown span "5"`, which cannot be told from the string `"5"`. One renderer, one shape, for both
 * halves of the plant.
 */
function unknownSpanProblem(value) {
  return 'unknown span ' + showValue(value) + ' - a span is named by its id, a string such as "s1"';
}

/**
 * An entry id that cannot name its entry - or `null` when it can.
 *
 * `nodes` and `spans` are addressed by `id`: `/ops` looks an entry up with `===`, the splice sheet
 * and the strand ledger file their rows under it, and every sentence that names an entry prints it.
 * A JSON object or an array arriving as an id is none of those things. It prints as `[object
 * Object]` (an array as nothing at all), no `POST /ops` can address it, and a project holding two of
 * them is not a duplicate pair, because the `Set` the validator dedupes with compares references -
 * so two spans shared one id and `validate` answered `ok`. Driven through `PUT /api/projects/:id` on
 * `main` at fbf2ace: a span whose id was `{}` saved and validated clean, `/bom` and `/strands`
 * answered `"span": {}` for it, and `remove-span` answered `unknown span "[object Object]"`.
 *
 * Refused rather than coerced. `!id` cannot catch it (an object is truthy) and a string coercion
 * would invent an id the caller never wrote. A primitive is left alone: `5` and `true` render as
 * themselves and can be addressed, and whether a numeric id should be legal is a model question this
 * rule does not answer. So an id is a primitive, and this names the one that is not.
 */
function idProblem(value, label) {
  if (value === undefined || value === null || typeof value !== 'object') return null;
  return label + ' is ' + (Array.isArray(value) ? 'a list' : 'an object (' + showValue(value) + ')') +
    ' - an id is the string the plant gives an entry ("n1", "s2"), and this is not one: it prints ' +
    'as [object Object] (or as nothing) wherever the entry is named, no /ops call can address it, ' +
    'and two entries carrying two empty objects are not duplicates because a Set compares ' +
    'references. Name the entry with a string id such as "n1" or "s1"';
}

/**
 * How a span's `strands` or `route` value is quoted back when it is not the list it has to be.
 *
 * The value may be anything a JSON body can hold, so it is rendered as JSON where that reads
 * (`2`, `null`, `{}`), and as itself where it is text - `"1,2"` is what the caller typed, and
 * `\"1,2\"` is what they need to see. `String()` alone turns `{}` into `[object Object]`.
 */
function quotedValue(value) {
  if (typeof value === 'string') return value;
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch (err) {
    return String(value);
  }
}

/** A list of ids as a sentence: `"a"`, `"a" and "b"`, `"a", "b" and "c"`. */
function quotedList(ids) {
  const quoted = ids.map(function (id) { return '"' + id + '"'; });
  if (quoted.length < 2) return quoted.join('');
  return quoted.slice(0, -1).join(', ') + ' and ' + quoted[quoted.length - 1];
}

/**
 * Why a span that leaves a customer end is a contradiction, in the caller's words.
 *
 * An ONT terminates the fibre: the drop reaches the customer's equipment and stops. A plant drawn
 * through one - `h2` below `h1`, `h9` below `h8` - used to validate `ok` with no warning, and three
 * surfaces then described a network that does not exist (gh#308, measured on `main` at 8b656c1 with
 * nine ONTs chained off one 1:8 site): `capacity().splitterPorts` answered `portsUsed: 1,
 * overbooked: false`, because the port walk is right to stop counting at an ONT; nine budgets
 * answered `ok`, each charging the drops in front of it for light that never leaves the first house;
 * and the BOM bought cable to customers the fibre does not reach. Nine customers on a 1:8 is the
 * contradiction GLOSSARY already names - "a fibre with nowhere to go" - so the chain is refused where
 * it is drawn, naming the span to move and the site the far customer has to hang from.
 *
 * An error rather than a warning, unlike a cycle: a cycle still gives every customer one traceable
 * path, so the drawing is merely unfinished. A chain makes the topology and the purchase order
 * disagree about how many fibres leave a splitter, which is the number a warning list nobody reads
 * cannot rescue.
 */
function customerNotLeafProblem(node, beyond) {
  const spans = quotedList(beyond.map(function (edge) { return edge.span.id; }));
  const nodes = quotedList(beyond.map(function (edge) { return edge.to; }));
  return 'ont "' + node.id + '" is not a leaf: ' +
    (beyond.length === 1 ? 'span ' + spans + ' leaves' : 'spans ' + spans + ' leave') +
    ' it for ' + nodes + ' - an ONT is the customer end of the fibre, so the plant does not continue ' +
    'past it; attach ' + nodes + ' to the closure or splitter above "' + node.id + '"';
}

function nodeById(plant, id) {
  return listOf(plant, 'nodes').find(function (n) { return isEntry(n) && n.id === id; }) || null;
}

function adjacency(plant) {
  const adj = new Map();
  for (const node of listOf(plant, 'nodes')) if (isEntry(node)) adj.set(node.id, []);
  for (const span of listOf(plant, 'spans')) {
    if (!isEntry(span)) continue;
    if (adj.has(span.from)) adj.get(span.from).push({ span: span, to: span.to });
    if (adj.has(span.to)) adj.get(span.to).push({ span: span, to: span.from });
  }
  return adj;
}

/**
 * One read of a plant's shape, shared by a pass that walks it once per customer.
 *
 * `trace` answers "the path from the root to this ONT", and every caller with more than one ONT asks
 * it once per ONT: `/budget` for the signal page, `allOntBudgets` once per candidate (twice - down and
 * up), and `validate`'s drop-length check. Each answer rebuilt the node map and the adjacency list
 * from the plant's two lists, then looked every step of the path up by scanning `nodes` again - so one
 * pass over an N-ONT estate was N walks, each O(N) to build and O(path x N) to look up. Measured on
 * 2026-12-08, `design.synthesise` over 400 addresses and a 60 x 60 street grid took 5249 ms, with
 * `isEntry`, `adjacency`, `trace`'s `walk` and `splicesAtClosure` the top four entries of the profile.
 *
 * `nodes`, `spans`, `byId` and `adjacency` are exactly what `nodeById` and `adjacency` answer, built
 * once. Nothing on a plant changes while an index is in hand: a caller builds one, uses it for the
 * pass, drops it, so a plant edited between passes is read fresh. `splice`/`spliceRegistry` memoise
 * the per-box cable buckets `closureSpliceOverload` asks for, one entry per registry the index sees.
 */
function plantIndex(plant) {
  const nodes = listOf(plant, 'nodes');
  const spans = listOf(plant, 'spans');
  // The same two loops as `adjacency`, in the same order: a duplicate id overwrites its list there
  // (a plant `validate` refuses), and an index that reset it differently would answer a second graph.
  const adj = new Map();
  for (const node of nodes) if (isEntry(node)) adj.set(node.id, []);
  for (const span of spans) {
    if (!isEntry(span)) continue;
    if (adj.has(span.from)) adj.get(span.from).push({ span: span, to: span.to });
    if (adj.has(span.to)) adj.get(span.to).push({ span: span, to: span.from });
  }
  // `nodeById` keeps the first node with an id (`find`), so the index does too.
  const byId = new Map();
  for (const node of nodes) if (isEntry(node) && !byId.has(node.id)) byId.set(node.id, node);
  return { nodes: nodes, spans: spans, byId: byId, adjacency: adj,
    parents: null, splice: null, spliceRegistry: null };
}

/**
 * The spans that close a cycle, in plant order: each joins two nodes the spans before it had already
 * joined.
 *
 * A plant is a tree (SPEC section 1) because the budget, the splice diagram and the BOM all derive
 * from the OLT path; a span off that path is a cable somebody buys and no loss figure charges. The
 * check here used to be arithmetic - "n nodes should have n - 1 spans" - and a count cannot see a
 * cycle that a loose node cancels: four nodes and three spans read as a tree whether they are a
 * triangle plus an isolated ONT (a cycle, masked) or a chain plus a branch (a tree). Measured on
 * main at 81d7cf5, `n1-n2-n3-n1` beside an unconnected ONT validated with `errors: []` and one
 * warning about the ONT, and the BOM priced the third span while `trace` walked two.
 *
 * Union-find over the nodes, reading spans in the plant's own order, answers the span itself rather
 * than a difference, so the warning names the cable to remove and two plants with the same counts
 * are told apart. Deterministic: the first span that closes a cycle is the first in the file.
 */
function spansClosingCycles(nodes, spans) {
  const parent = new Map();
  nodes.forEach(function (node) { if (isEntry(node)) parent.set(node.id, node.id); });
  function find(id) {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    // Path compression: a long chain of spans stays one lookup per end after the first walk.
    let cursor = id;
    while (parent.get(cursor) !== root) {
      const next = parent.get(cursor);
      parent.set(cursor, root);
      cursor = next;
    }
    return root;
  }
  const closing = [];
  spans.forEach(function (span) {
    if (!isEntry(span) || !parent.has(span.from) || !parent.has(span.to)) return;
    const a = find(span.from);
    const b = find(span.to);
    if (a === b) closing.push(span);
    else parent.set(a, b);
  });
  return closing;
}

/**
 * The sentence a span that closes a cycle gets.
 *
 * A cycle is drawn in two everyday shapes and the remedy is not the same words. A **parallel span** -
 * two cables between the same pair of nodes - is fixed by deleting the second one, so the sentence
 * can point at its twin by id. A **shortcut** - `n1 -> n2 -> n3 -> n1`, where the closing span joins
 * two nodes a run already joins - duplicates no single span at all, and the sentence used to say
 * "remove it, or the span it duplicates" for both: a planner fixing a triangle went looking for a
 * span the file does not hold. The closing span is the right one to remove in either shape, because
 * `spansClosingCycles` only names a span whose two ends were already joined without it (the plant
 * stays connected), so only the reason has to be the one that is true.
 */
function cycleClosingProblem(span, spans) {
  const twin = spans.filter(function (other) {
    return other !== span && isEntry(other) &&
      ((other.from === span.from && other.to === span.to) ||
        (other.from === span.to && other.to === span.from));
  })[0] || null;
  return 'span "' + span.id + '" closes a cycle between "' + span.from + '" and "' + span.to + '" - ' +
    'the path from the OLT to a customer is one path, so this cable is bought by the bill of materials ' +
    'and charged by no budget or splice diagram: ' +
    (twin
      ? 'remove it, or the span it duplicates ("' + twin.id + '")'
      : 'remove it, or the run it shortcuts');
}

/**
 * The path from the OLT to one ONT.
 *
 * Depth-first from the single OLT node, carrying the trail. A node reached twice is a cycle and the
 * caller is told so rather than being handed one arbitrary path.
 */
function trace(plant, ontId) {
  if (!plant || !Array.isArray(plant.nodes) || !Array.isArray(plant.spans)) {
    throw new TypeError('trace needs a plant object with nodes and spans');
  }
  return traceIndexed(plantIndex(plant), ontId);
}

/**
 * `trace` against an index the caller already built - the same path and the same refusals, without
 * rebuilding the plant's node map and adjacency once per ONT. See `plantIndex`.
 */
function traceIndexed(index, ontId) {
  const target = index.byId.get(ontId) || null;
  if (!target) throw new Error('no node with id "' + ontId + '"');
  // Quote the types rather than splicing one into a fixed article: "is a " + "olt" reads "a olt",
  // and the server's own 400 says `has type "olt", not "ont" - /budget takes an ONT id`. Same sentence
  // shape here so a direct engine caller and an allOntBudgets error row carry the same wording.
  if (target.type !== 'ont') {
    throw new Error('node "' + ontId + '" has type "' + target.type + '", not "ont" - trace takes an ONT id');
  }

  const roots = index.nodes.filter(function (n) { return isEntry(n) && ROOT_TYPES.indexOf(n.type) !== -1; });
  if (roots.length !== 1) {
    throw new Error('a plant needs exactly one olt (or headend) node, found ' + roots.length);
  }
  const root = roots[0];

  // One traversal from the root answers every ONT's path on this index, so the second customer's
  // trace costs its own depth rather than the whole tree. `walk` used to re-explore the plant for
  // each id asked for: 400 addresses on a 60 x 60 grid spent 559 ms of a 3259 ms design in it.
  const parents = index.parents || (index.parents = parentEdges(index, root));
  const trail = [];
  let cursorId = ontId;
  while (cursorId !== root.id) {
    const edge = parents.get(cursorId);
    if (!edge) throw new Error('ont "' + ontId + '" is not connected to ' + rootNoun(root));
    trail.push(edge);
    cursorId = edge.from;
  }
  trail.reverse();

  const nodes = [root];
  const spans = [];
  let cursor = root.id;
  for (const edge of trail) {
    spans.push(edge.span);
    const next = index.byId.get(edge.to) || null;
    nodes.push(next);
    cursor = next.id;
  }
  if (cursor !== ontId) throw new Error('internal error: trail ended at "' + cursor + '", not "' + ontId + '"');

  return { nodes: nodes, spans: spans };
}

/**
 * The path tree `trace` reads: for every node the edge it was first reached by, from one traversal.
 *
 * The traversal is `trace`'s own search, repeated for every node instead of stopping at one: depth
 * first, in adjacency order, each node entered once. A DFS keeps the first path to a node it reaches,
 * and that is the path `trace` answered for it before this map existed - so a plant that is a tree
 * (every plant `validate` accepts) and a plant with a cycle (a file it warns about) both keep the
 * node order and the span list they had.
 *
 * Iterative rather than recursive, because a long chain is a legible plant and a recursion depth of
 * one frame per node is a stack a 10,000-node import can end.
 */
function parentEdges(index, root) {
  const parents = new Map();
  const visited = new Set([root.id]);
  const stack = [{ id: root.id, edges: index.adjacency.get(root.id) || [], next: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.next >= frame.edges.length) { stack.pop(); continue; }
    const edge = frame.edges[frame.next++];
    if (visited.has(edge.to)) continue;
    visited.add(edge.to);
    // The edge as the trail held it: `span` and the node it leads to. `from` is the parent, which is
    // what walking back to the root needs.
    parents.set(edge.to, { span: edge.span, to: edge.to, from: frame.id });
    stack.push({ id: edge.to, edges: index.adjacency.get(edge.to) || [], next: 0 });
  }
  return parents;
}

/**
 * A budget refusal about a span of a *traced path*, named the way the file's readers name it.
 *
 * `budget.computeOdn` reads a design object and names its own input: `design.spans[0].cable is
 * required`. That is right for `/api/design/budget`, where the caller sent a design - but
 * `designForOnt` builds that design from a project's traced path, and the sentence used to travel
 * into the ONT row (and the print page) unchanged. A caller was told to fix `design.spans[0]`: a
 * field of no file they have, and not the span's id, so the Signal tab pointed at an object only the
 * server holds while `/bom` and `derived.errors` on the same file named `span "s1"` (gh#513).
 *
 * Two faults are rewritten in the validator's own words - `has no cable model` and `has no
 * measured length` - because those are what `network.validate` and `billOfMaterials` say for the
 * same span. Any other span-indexed refusal keeps the budget's words after the span's name, and a
 * refusal that is not about a span comes back as the same sentence, untouched.
 */
function spanFaultNamed(plant, pathSpans, err) {
  const message = err && typeof err.message === 'string' ? err.message : '';
  const match = /^design\.spans\[(\d+)\](.*)$/.exec(message);
  if (!match) return err;
  const index = Number(match[1]);
  const span = pathSpans[index];
  const id = span && typeof span.id === 'string' && span.id !== '' ? span.id : null;
  // The bill of materials' fallback for a span with no id: its position in the plant's own list.
  // Hoisted because the length sentence reuses the same index when the span has no id.
  const plantIndex = span ? listOf(plant, 'spans').indexOf(span) : -1;
  let name;
  if (id) {
    name = 'span "' + id + '"';
  } else {
    name = 'span #' + (plantIndex === -1 ? index : plantIndex);
  }
  const rest = match[2];
  let sentence;
  if (rest === '.cable is required') {
    sentence = name + ' has no cable model';
  } else if (rest.indexOf('.lengthM must be a non-negative number') === 0 ||
             rest.indexOf('.lengthM is required') === 0) {
    // A prefix, not the whole remainder: the budget now quotes the value that arrived after the field
    // name (gh#517's rule), and an absent length is `is required` - both reach the same sentence,
    // because the span not having a length is one fact. This rewrite still answers with the span's
    // own value and the validator's sentence - the two surfaces must not drift on the wording again (gh#513).
    // The span's own value, in the one sentence the other three readers give (gh#517). This rewrite
    // used to answer "has no measured length" for text and a negative alike - the sentence gh#517
    // replaced on `validate`, the BOM and the `/bom` scan - so the Signal tab and the printed plan
    // told the caller to measure a route the file had measured, and split the surfaces gh#513 had
    // just joined. The span is in hand here, so the value that arrived can be quoted; an id-less
    // span keeps the file's own index, the same `#<n>` the bill of materials uses.
    sentence = (span && measuredLengthProblem(span, '#' + plantIndex)) ||
      (name + ' has no measured length');
  } else {
    sentence = name + ': ' + rest.replace(/^\./, '');
  }
  return err instanceof TypeError ? new TypeError(sentence) : new Error(sentence);
}

/**
 * Turn a traced path into a budget design.
 *
 * The modelling choices, stated because they are choices:
 * - one splice per closure the thread passes through (a through-splice at each end of the closure);
 * - one splice on the input side of a splitter whose spec says `termination: "spliced"`, and two
 *   connectors on it when the spec says `connectorised`;
 * - one connector at the OLT port and one at the ONT;
 * - fibre loss from every span's own cable spec and measured length.
 */
/**
 * How many splices a closure on a traced path holds.
 *
 * A splice joins two cable ends, so the count is a property of every cable in the box, not of the
 * one the path arrives on. For the two-cable case that is the smaller of the two: the last handhole
 * on a 12-fibre feeder closed by one drop holds one splice, not twelve.
 *
 * A branch is the case the "smaller cable" sentence cannot answer, and reading `min` there was a
 * silent undercount. Measured on this engine: a 24-fibre feeder branching into two 12-fibre legs at
 * a handhole-4 (capacity 12) validated clean and carried no budget note, while the box holds 24
 * splices - 24 strands in, 24 out, one splice each - and reads "at capacity". The same rule put a
 * third cable of one drop beside a 12-fibre through-joint at one splice, where the tray holds
 * twelve.
 *
 * So the count is the number of pairs the box can make: at most `total / 2` (every splice spends
 * two ends), and at most `total - largest` (the largest cable's ends cannot splice with themselves).
 * Two cables give `min(a, b)` there, which is what this function answered before, so no through-joint
 * moves. One cable is the dead end - it terminates in pigtails, so every strand is spliced - and is
 * the one case the pairing rule does not describe.
 *
 * A strand's own loss is a separate question and stays one splice per closure (see `designForOnt`).
 *
 * A span's `bundles` is how many whole cables run it, so every one of them enters the box: a
 * `2 x 12` feeder is 24 fibres at the tray, not 12 (`spanFibreCapacity`, the same capacity the
 * strand ledger counts). Reading only `fiberCount` put 24 fibres through a 12-splice handhole and
 * reported it exactly full, so the over-stuffed box the note exists to name stayed silent.
 */
/** The cables entering one box, as the figures `spliceCountOf` reads. */
function emptyCableBucket() {
  return { spans: 0, cables: 0, fibres: 0, largest: 0 };
}

/**
 * One span's cables, added to a box's bucket.
 *
 * A hand-edited file can hold `null` in its span list, and this is a read surface for files that
 * never met the save gate: the budget rows (`plant-entry-shape.test.js`) and `validate` both walk it
 * on the whole plant, so one unreadable entry is skipped here by the rule `strandLedger` and
 * `spliceTable` already apply - it is named by whoever refuses the plant, not by a crash.
 */
function addSpanCables(bucket, span, registry) {
  if (!isEntry(span)) return false;
  const cap = spanFibreCapacity(span, registry);
  if (cap.fiberCount === null) return false;
  // Every cable in the bundle carries its own fibres into the tray.
  const fibres = cap.fiberCount * cap.bundles;
  bucket.spans += 1;
  bucket.cables += cap.bundles;
  bucket.fibres += fibres;
  if (fibres > bucket.largest) bucket.largest = fibres;
  return true;
}

/**
 * The splices a box's bucket holds: the pairing rule, stated once.
 *
 * At most `fibres / 2` (every splice spends two ends) and at most `fibres - largest` (the largest
 * cable's ends cannot splice with themselves); a box holding one span is a cable ending in pigtails,
 * spliced at every strand it carries. Two cables give `min(a, b)`, so no through-joint moves.
 */
function spliceCountOf(bucket) {
  if (!bucket || !bucket.spans) return 0;
  // A cable that ends in the box is spliced to a pigtail at every strand it carries.
  if (bucket.spans === 1) return bucket.fibres;
  return Math.min(Math.floor(bucket.fibres / 2), bucket.fibres - bucket.largest);
}

function splicesAtClosure(nodeId, spans, registry) {
  const bucket = emptyCableBucket();
  for (const span of spans) {
    if (!isEntry(span)) continue;
    if (span.from !== nodeId && span.to !== nodeId) continue;
    addSpanCables(bucket, span, registry);
  }
  return spliceCountOf(bucket);
}

/**
 * Every box's cable bucket in one pass over the plant, so N budget rows cost one scan, not N.
 *
 * The answer is the one `splicesAtClosure` gives for the same box: `spliceCountOf` reads the bucket
 * both paths fill, and `addSpanCables` is the only place a span's cable count and fibre count are
 * read. A span whose two ends are the same node enters that box once, exactly as the per-node scan
 * counts it (`from !== nodeId && to !== nodeId` is false either way).
 */
function spliceBucketsByClosure(index, registry) {
  if (index.splice && index.spliceRegistry === registry) return index.splice;
  const buckets = new Map();
  for (const span of index.spans) {
    if (!isEntry(span)) continue;
    const ends = span.from === span.to ? [span.from] : [span.from, span.to];
    for (const id of ends) {
      // Only a node the plant actually has is a box a caller can name.
      if (!index.adjacency.has(id)) continue;
      let bucket = buckets.get(id);
      if (!bucket) { bucket = emptyCableBucket(); buckets.set(id, bucket); }
      addSpanCables(bucket, span, registry);
    }
  }
  index.splice = buckets;
  index.spliceRegistry = registry;
  return buckets;
}

/**
 * A closure holding more splices than its box has room for - `{ splices, capacity, text }`, or null.
 *
 * One fact about one box, so one sentence, from here: the budget row puts `text` in a `result.notes`
 * entry and `validate` puts the same `text` in the plant's `warnings`. Two copies of this sentence is
 * how a note said a box was four times full while the saved plant, `GET /api/projects/:id` and the
 * printed plan a crew signs off all said nothing - the tab and the gate disagreeing about a box is
 * the failure `closure-capacity.test.js` exists to prevent, one surface over.
 *
 * The count is the whole plant's cables at the box, not the ones on one ONT's path: a tray is a
 * property of the box, and a box is the same box for every customer behind it. `splicesAtClosure`
 * states the count; `spliceCapacity` is the part's, read only when the catalogue has the model.
 * Equal is at capacity, not over it.
 */
function closureSpliceOverload(plant, node, registry, index) {
  if (!node || node.type !== 'closure' || !node.model) return null;
  if (!registry.has('closure', node.model)) return null;
  const closure = registry.get('closure', node.model);
  if (!closure.spliceCapacity) return null;
  const splices = index
    ? spliceCountOf(spliceBucketsByClosure(index, registry).get(node.id))
    : splicesAtClosure(node.id, listOf(plant, 'spans'), registry);
  if (splices <= closure.spliceCapacity) return null;
  // A box with no name of its own is still a box somebody opens; the id is what validate and the
  // splice sheet call it, so it is what this sentence says (gh#347).
  return {
    splices: splices,
    capacity: closure.spliceCapacity,
    text: 'closure "' + (node.name || node.id) + '" would carry ' + splices +
      ' splices, capacity ' + closure.spliceCapacity
  };
}

function designForOnt(plant, ontId, registry, opts, index) {
  const o = opts || {};
  const path = index ? traceIndexed(index, ontId) : trace(plant, ontId);
  // An active network has no splitter, and the budget says so instead of walking past it.
  //
  // `validate` refuses "a splitter in an active plant", but a budget is reachable from a stored project
  // that predates the save-time validation, and an ACTIVE design has no `splitters` field - so a splitter
  // on the traced path used to contribute its spliced tail (0.10 dB) and none of its insertion loss
  // (10.50 dB for a 1:8). Measured: A - 1 km - splitter - 1 km - B on 100G-LR4 reported ODN 1.40 dB and
  // verdict "marginal", with no reason, on a link 10.5 dB short of what the plant costs. The same plant
  // under an OLT charges 11.64 dB, because a PON design carries its splitters. Refused by node - the
  // splitter is plant somebody drew, and deleting its loss is the optimistic answer this project keeps
  // in the refusal list (SPEC 8).
  if (path.nodes[0].type === 'headend') {
    for (const node of path.nodes) {
      if (node.type !== 'splitter') continue;
      throw new Error('splitter node "' + node.id + '" is on the path to ont "' + ontId +
        '" - an active network (headend root) cannot contain a splitter - splitters are a PON element, ' +
        'so this path cannot be budgeted');
    }
  }
  // A span the plant's own validator calls "no measured length" cannot be priced here either, and
  // the sentence it gives is the one `/bom`, the project page and the printed plan already answer.
  //
  // `budget.computeOdn` accepts `lengthM >= 0` on purpose: `/api/design/budget` sends a design, where
  // a 0 m span may be a measured zero. The project reader is different - its spans are the file's,
  // and `measuredLengthProblem` calls zero "no measured length" because "a span that covers no ground
  // cannot be priced". Without this scan a hand-edited (or pre-write-gate) 0 m span was priced at
  // 0 dB of fibre and `/budget` answered a *verdict* on a route the validator, the BOM and
  // `derived.errors` all said was never measured (gh#980).
  //
  // The scan runs **after** the cable checks `computeOdn` makes, so a span wrong twice still names
  // its cable first - the order `billOfMaterials` and the `/bom` scan use (`registry.get` throws for
  // an unknown model before the length is read). Only a span whose cable the catalogue has is
  // checked for length; an absent or unknown cable is left to `computeOdn` and `spanFaultNamed`,
  // whose sentences are unchanged.
  for (const span of path.spans) {
    if (!span.cable || !registry.has('cable', span.cable)) continue;
    // A span with an id names itself; only the id-less fallback reads the plant's list (`#<n>`, the
    // same position the BOM uses), so the 1,200-ONT pass below pays one array scan per un-named span
    // rather than one per span per customer.
    const label = span.id ? undefined : '#' + listOf(plant, 'spans').indexOf(span);
    const problem = measuredLengthProblem(span, label);
    if (problem) throw new Error(problem);
  }
  const spans = path.spans.map(function (s) { return { cable: s.cable, lengthM: s.lengthM }; });
  const splitters = [];
  let splices = 0;
  let connectors = 2;
  const notes = [];

  for (const node of path.nodes) {
    if (node.type === 'closure') {
      splices += 1;
      // The box holds one splice per strand it joins, so the question is how many fibres pass
      // through *this* closure - not how many splices the whole path has made by the time it
      // arrives. A cumulative counter told the thirteenth handhole on a feeder that it carried
      // thirteen splices when it carried twelve, and it could never see a 48-fibre cable dragged
      // through a 12-splice box. Warnings that are wrong in both directions stop being read.
      //
      // Counted over the plant's cables at the box (`closureSpliceOverload`), which is also the
      // sentence `validate` warns with: a note and a warning that count two different sets of
      // cables would describe one box two ways.
      const overload = closureSpliceOverload(plant, node, registry, index);
      if (overload) notes.push(overload.text);
    } else if (node.type === 'splitter') {
      if (!node.model) throw new Error('splitter node "' + node.id + '" has no model');
      const part = registry.get('splitter', node.model);
      splitters.push({ model: part.model });
      if (part.termination === 'connectorised') connectors += 2;
      else splices += 1;
    }
  }

  const root = path.nodes[0];
  const endNode = index ? (index.byId.get(ontId) || null) : nodeById(plant, ontId);
  const common = {
    direction: o.direction || 'down',
    wavelength: o.wavelength,
    spans: spans,
    splices: splices,
    connectors: connectors,
    connectorModel: o.connectorModel,
    spliceModel: o.spliceModel,
    allowanceDb: o.allowanceDb,
    marginDb: o.marginDb,
    // The launch power is a design field, and this is the third place that has to pass it through:
    // without it `/budget {"txDbm":7}` budgeted at the OLT's minimum and echoed `txDbm: 3`, a 200
    // whose answer contradicted the request - the #161 defect one endpoint over. Absent stays absent;
    // the budget's own floor applies and is echoed.
    txDbm: o.txDbm
  };

  let result;
  if (root.type === 'headend') {
    // Active network: the customer end is an optic, not an ONT, and there are no splitters on the
    // path (validate refuses them). The budget is the optic pair's, not a PON class.
    if (!root.model) throw new Error('the headend node has no model');
    if (!endNode.model) throw new Error('ont "' + ontId + '" has no model');
    if (!registry.has('transceiver', endNode.model)) {
      // The model is quoted, never posed after a fixed article. 'is a ' + 'adtran-sdx-630' reads
      // 'a adtran', and the catalogue holds models that begin with a vowel (parts/ont/adtran-sdx-630,
      // parts/connector/e2000-apc): the same 'a olt' splice that trace and update-node were fixed
      // for (gh#568, gh#579). A model is a name, so it says 'has model' and carries the slug.
      throw new Error('ont "' + ontId + '" has model "' + endNode.model + '", which is not a transceiver - an active network needs optics at both ends');
    }
    const design = Object.assign({}, common, {
      headEnd: { model: root.model },
      cpe: { model: endNode.model }
    });
    try {
      result = budget.pointToPoint(design, registry);
    } catch (err) {
      // A span the active budget cannot price is the file's span, named by the span (gh#513).
      throw spanFaultNamed(plant, path.spans, err);
    }
  } else {
    const design = Object.assign({}, common, {
      olt: { model: root.model },
      ont: { model: endNode.model },
      splitters: splitters
    });
    if (!design.olt.model) throw new Error('the olt node has no model');
    if (!design.ont.model) throw new Error('ont "' + ontId + '" has no model');
    try {
      result = budget.opticalBudget(design, registry);
    } catch (err) {
      throw spanFaultNamed(plant, path.spans, err);
    }
  }

  result.path = path.nodes.map(function (n) { return { id: n.id, type: n.type, name: n.name }; });
  result.notes = notes;
  return result;
}

/**
 * One ONT's budget, in the row shape every caller of the budget endpoint receives.
 *
 * `{ ont, name, result }` on a link, `{ ont, name, error }` when the path cannot be budgeted at all,
 * and `ont` is always the **node id**. Stated once here because it was not: the endpoint's list form
 * answered this row, while its `ontId` form answered the bare `result` - no wrapper, `ont` holding
 * the ONT *model*, so a caller reading the documented `budgets[0].result` got `undefined`, and a
 * path that cannot be budgeted escaped the handler as a 500 while the list call reported the same
 * fault as an error row. Two shapes for one endpoint is a contract nobody can code against.
 */
function budgetRow(plant, ontId, registry, opts, index) {
  const node = index ? (index.byId.get(ontId) || null) : nodeById(plant, ontId);
  const name = node ? (node.name === undefined ? null : node.name) : null;
  try {
    return { ont: ontId, name: name, result: designForOnt(plant, ontId, registry, opts, index) };
  } catch (err) {
    return { ont: ontId, name: name, error: err.message };
  }
}

/** Every ONT's budget, in one pass. This is the "signal" page of the planner. */
function allOntBudgets(plant, registry, opts) {
  // One index for the whole pass: every row walks the same plant, and building the node map and the
  // adjacency once is what keeps a 400-address design a design rather than 400 plant reads.
  const index = plantIndex(plant);
  const onts = index.nodes.filter(function (n) { return isEntry(n) && n.type === 'ont'; });
  return onts.map(function (node) { return budgetRow(plant, node.id, registry, opts, index); });
}

/**
 * A strand entry as the index it names, or `null` when it names no strand.
 *
 * `spans[].strands` is a list of 1-based indices on **that cable**, and the list is written by a
 * hand-edited project as often as by a builder, so an entry is checked as a value and not trusted to
 * be a number. Text that is a whole number is the index it spells (`'7'`), read through the decimal
 * grammar every other text figure in the engine is read through (`engine/decimal.ts`): `Number()`
 * reads three syntaxes a planner never writes, so `"0x7"` was counted as strand 7, addressed by the
 * splice sheet as `T01-F07` and answered `validate` clean - a fibre on a tray nobody wrote. `'7'`,
 * `' 7 '`, `'7.0'` and `'+7'` still read; a radix spelling names no strand, as `'x'`, `true`,
 * `null`, `''` and `[]` never have.
 */
function strandIndexOf(raw) {
  if (typeof raw === 'number') return Number.isInteger(raw) && raw >= 1 ? raw : null;
  if (typeof raw === 'string') {
    const n = decimal.decimalLiteral(raw);
    return Number.isInteger(n) && n >= 1 ? n : null;
  }
  return null;
}

/**
 * How many strands a span's cable holds, and the part behind it.
 *
 * A span's `bundles` is how many cables run it, so its capacity is every cable's fibres: 18 strands
 * in use on a 2 x 12 span is three-quarters full, and a 13th strand is the second cable's first. An
 * unknown cable model leaves the capacity unknown rather than guessing zero.
 */
function spanFibreCapacity(span, registry) {
  const cable = span && span.cable && registry.has('cable', span.cable) ? registry.get('cable', span.cable) : null;
  const fiberCount = cable && isNum(cable.fiberCount) ? cable.fiberCount : null;
  const bundles = span && span.bundles !== undefined && isBundleCount(span.bundles) ? span.bundles : 1;
  return {
    cable: cable,
    fiberCount: fiberCount,
    bundles: bundles,
    capacityFibres: fiberCount === null ? null : fiberCount * bundles
  };
}

/**
 * `12 strands its 12-fibre cable carries` / `24 strands its 2 x 12-fibre cables carry`.
 */
function strandRangePhrase(capacityFibres, fiberCount, bundles) {
  const cable = bundles > 1
    ? bundles + ' x ' + fiberCount + '-fibre cables carry'
    : fiberCount + '-fibre cable carries';
  return (capacityFibres === 1 ? '1 strand' : capacityFibres + ' strands') + ' its ' + cable;
}

/**
 * The strand indices a span actually carries: unique, in fibre order, and inside the cable.
 *
 * Fibre order is canonical because this list is what the splice sheet walks, and a port is numbered
 * in the cable's own order: `bundleAddressFor` addresses F01 first, so the first tray a crew opens is
 * strand 1 and port P1 belongs on it. The order the JSON array happens to list is an edit artefact -
 * strands added one at a time leave `[12, 3, 1]` - and walking it numbered P1 on fibre 12 while the
 * closure rows beside it, which sort their strand map, printed 1, 3, 12: one plant, two orders, and
 * the splitter's ports on the wrong fibres.
 *
 * The splice sheet and the ledger both read a span's strands through this, so the sheet cannot
 * address a tube the cable does not have while the tab counts it as busy - the disagreement that had
 * a 12-fibre cable print `T09-F03` beside "1 of 12 used". The sheet skips a bad entry rather than
 * refusing the plant: it also renders stored projects that predate the save gate, and a row for a
 * strand nobody can find is worse than no row. `strandLedger` reports the same entries as `invalid`,
 * and `validate` refuses the plant by name.
 */
function carriedStrands(span, registry) {
  const capacityFibres = spanFibreCapacity(span, registry).capacityFibres;
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(span.strands) ? span.strands : []) {
    const index = strandIndexOf(raw);
    if (index === null || seen.has(index)) continue;
    if (capacityFibres !== null && index > capacityFibres) continue;
    seen.add(index);
    out.push(index);
  }
  return out.sort(function (a, b) { return a - b; });
}

/**
 * Strand accounting per span.
 *
 * Overbooking is the failure this exists to catch: a 12-fibre cable with 14 strands assigned to it
 * is not a drawing with a red pixel, it is a cable somebody will order and not be able to splice.
 *
 * The bound is the cable's **strand indices**, not just the number of entries. Counting entries let
 * `[99]` on a 12-fibre cable read as "1 of 12 used, 11 spare" and answer `validate` clean, because
 * one entry is under twelve; the splice sheet then addressed tube 9 of a one-tube cable. A value the
 * cable does not carry - 13 on a 12, 25 on 2 x 12, or an entry that is not a strand number at all -
 * is reported in `invalid` and named in the row's `error`, which the save gate quotes verbatim
 * (SPEC section 6: the tab and the gate cannot disagree about what is overbooked).
 */
function strandLedger(plant, registry) {
  const rows = [];
  let totalStrands = 0;
  let totalUsed = 0;

  listOf(plant, 'spans').forEach(function (span, i) {
    // A list entry that is not a span is named by `validate` (`spans[i] is not a span object`); the
    // ledger is a read surface for files that never met that gate, so it counts the spans it can
    // read instead of throwing on the one it cannot.
    if (!isEntry(span)) return;
    const cap = spanFibreCapacity(span, registry);
    // `spanFibreCapacity` reads an absent `bundles` as one cable, which is the model's rule; a
    // present count it refuses is a different state, and the row must not quote a capacity the span
    // does not state. Named below, and `spare`/`utilisation` are `null` like a cable the catalogue
    // does not have (the reading a missing figure always gets here).
    const bundlesFault = bundlesCountProblem(span);
    const capacityFibres = bundlesFault ? null : cap.capacityFibres;
    const entries = Array.isArray(span.strands) ? span.strands.slice() : [];
    const carried = new Set();
    const listed = new Set();
    const notStrands = [];
    const beyond = [];
    const invalid = [];
    for (const raw of entries) {
      const index = strandIndexOf(raw);
      if (index === null) {
        notStrands.push(raw);
        invalid.push(raw);
        continue;
      }
      listed.add(index);
      if (capacityFibres !== null && index > capacityFibres) {
        beyond.push(index);
        invalid.push(raw);
      } else {
        carried.add(index);
      }
    }
    const row = {
      span: span.id || '#' + i,
      cable: span.cable,
      bundles: bundlesFault ? null : cap.bundles,
      fiberCount: cap.fiberCount,
      used: carried.size,
      spare: capacityFibres === null ? null : Math.max(0, capacityFibres - carried.size),
      utilisation: capacityFibres ? Math.round((carried.size / capacityFibres) * 1000) / 10 : null,
      overbooked: capacityFibres !== null && (listed.size > capacityFibres || beyond.length > 0),
      invalid: invalid
    };
    const faults = [];
    // The shape faults first: they are the cause of whatever the count below reads, and they are
    // the gate's own sentences, so the tab and the save gate cannot say different things about one
    // span (a value that is not a list is not "no strands").
    if (bundlesFault) faults.push(bundlesFault);
    const strandsFault = strandsListProblem(span);
    if (strandsFault) faults.push(strandsFault);
    if (capacityFibres !== null && listed.size > capacityFibres) {
      // The sentence this row has always used, and the one strand-overbooking-gate asserts.
      faults.push('span "' + row.span + '" uses ' + listed.size + ' strands of ' +
        (cap.bundles > 1 ? cap.bundles + ' x ' + cap.fiberCount + '-fibre cable' : 'a ' + cap.fiberCount + '-fibre cable'));
    } else if (beyond.length) {
      const phrase = strandRangePhrase(capacityFibres, cap.fiberCount, cap.bundles);
      beyond.forEach(function (index) {
        faults.push('span "' + row.span + '" lists strand ' + index + ', beyond the ' + phrase);
      });
    }
    if (notStrands.length) {
      const values = notStrands.map(function (value) {
        return value === undefined ? 'undefined' : JSON.stringify(value);
      }).join(', ');
      faults.push('span "' + row.span + '" lists ' + values + ', which ' +
        (notStrands.length === 1 ? 'is not a strand number' : 'are not strand numbers'));
    }
    if (faults.length) row.error = faults.join('; ');
    rows.push(row);
    if (capacityFibres !== null) totalStrands += capacityFibres;
    totalUsed += carried.size;
  });

  // `totalStrands` counts only the spans whose cable the catalogue has, so a plant with one unreadable
  // span has no denominator for a utilisation - and the percentage was still quoted over the spans it
  // could read, while `totalUsed` counted the strands assigned on the one it could not: 5 of 12 read
  // as 41.7% for a plant whose second cable may be a one-fibre drop, on which those three strands are
  // overbooked rather than spare. A ratio that cannot be stated is `null`, the reading that row's
  // `spare` already takes; the two counts stay, because a readable capacity and an assigned strand are
  // facts either way. The cause is one lookup from here - the row's `cable` is the model the catalogue
  // does not have, and `/bom` refuses the same plant by naming it.
  const capacityKnown = rows.every(function (r) { return r.fiberCount !== null && r.spare !== null; });
  return {
    rows: rows,
    totalStrands: totalStrands,
    totalUsed: totalUsed,
    utilisation: capacityKnown
      ? (totalStrands ? Math.round((totalUsed / totalStrands) * 1000) / 10 : 0)
      : null,
    overbooked: rows.filter(function (r) { return r.overbooked; }).length
  };
}

/** Capacity of the plant against the OLT's limits and each splitter's own: ports, split ratio, ONTs
 * per port, branches per splitter. */
function capacity(plant, registry) {
  const onts = listOf(plant, 'nodes').filter(function (n) { return isEntry(n) && n.type === 'ont'; });
  const splitters = listOf(plant, 'nodes').filter(function (n) { return isEntry(n) && n.type === 'splitter'; });
  const roots = rootNodes(plant);
  if (roots.length !== 1) {
    // Refuse to pick a root. Reporting the first OLT's ports for a plant that has two of them (or
    // none yet) would let an ambiguous plant read as healthy: `stats` and `project.summary` run on
    // projects that were never validated, and the signal page prints this next to the ONT count.
    return {
      technology: null,
      olt: null,
      headend: null,
      ports: null,
      maxSplitRatio: null,
      onts: onts.length,
      splitters: splitters.length,
      splitterCascade: 1,
      theoreticalMaxOnts: null,
      splitterPorts: [],
      ponPorts: null,
      problems: ['capacity needs exactly one olt/headend root, found ' + roots.length]
    };
  }
  const root = roots[0];
  const oltNode = root.type === 'olt' ? root : null;
  const headendNode = root.type === 'headend' ? root : null;

  if (!oltNode && headendNode) {
    // An active network's limit is the aggregation switch's port count and its uplink budget, neither
    // of which this model carries: a transceiver is an optic, not a chassis. Say so rather than
    // inventing a ceiling of one.
    //
    // `splitters` is the plant's own count, not the 0 an active network "should" hold: this branch
    // used to answer 0 whatever the plant held, while `validate` refused the same plant by name
    // ("an active network (headend root) cannot contain a splitter"). A count is a fact about the
    // plant handed in - the branch above (no single root) already reports `splitters.length` - and the
    // topology contradiction is the validator's to refuse, not the count's to hide. A caller reading
    // `derived.capacity` without running the gate was told the splitter node was not there.
    return {
      technology: 'active',
      headend: headendNode.model || null,
      ports: null,
      maxSplitRatio: null,
      onts: onts.length,
      splitters: splitters.length,
      splitterCascade: 1,
      theoreticalMaxOnts: null,
      splitterPorts: [],
      ponPorts: null,
      problems: []
    };
  }

  const olt = oltNode && oltNode.model && registry.has('olt', oltNode.model) ? registry.get('olt', oltNode.model) : null;

  // The deepest cascade is the worst *path*, not the product of every splitter in the plant.
  // Multiplying them all turned six 1:8 splitters at six different sites into a 1:262144 cascade that
  // no ONT was actually behind - and refused a perfectly good PON design.
  let maxCascade = 1;
  // A cascade is a product, so one splitter the catalogue cannot read makes every ratio below it
  // unknowable. A mistyped model answered `splitterCascade: 1` - this view stating "no split" about a
  // site that spends an OLT fibre - while `validate` refused the same node by name ("uses unknown
  // splitter model ..."). The tab and the gate were describing one plant two ways, which is how the
  // port count drifted before gh#636. `null` is the reading `ports`, `utilisation` and
  // `theoreticalMaxOnts` already take for "cannot be stated"; a figure nobody can look up is not 1.
  let cascadeUnknown = false;
  const adj = adjacency(plant);
  {
    const oltOrHead = listOf(plant, 'nodes').find(function (n) {
      return isEntry(n) && (n.type === 'olt' || n.type === 'headend');
    });
    const stack = oltOrHead ? [{ id: oltOrHead.id, ratio: 1, seen: new Set([oltOrHead.id]) }] : [];
    while (stack.length) {
      const step = stack.pop();
      // Guarded like every sibling read: `find` walks the list in order, so an entry before
      // the match is dereferenced by the predicate. A `null` at index 0 is reached on the first
      // step and threw `Cannot read properties of null (reading 'id')` out of `capacity`, which
      // `project.summary` calls for `GET /api/projects/:id` - a 500 on a project the user cannot
      // open to fix. Appending the entry hid this; the test now puts it first.
      const node = listOf(plant, 'nodes').find(function (n) { return isEntry(n) && n.id === step.id; });
      let ratio = step.ratio;
      if (node && node.type === 'splitter') {
        if (node.model && registry.has('splitter', node.model)) {
          ratio *= registry.get('splitter', node.model).ratio;
          if (ratio > maxCascade) maxCascade = ratio;
        } else {
          cascadeUnknown = true;
        }
      }
      for (const edge of adj.get(step.id) || []) {
        if (step.seen.has(edge.to)) continue;
        const next = new Set(step.seen);
        next.add(edge.to);
        stack.push({ id: edge.to, ratio: ratio, seen: next });
      }
    }
  }

  // A splitter's own output ports, counted per site.
  //
  // A 1:8 cassette has eight outputs; a ninth customer behind it is a fibre with nowhere to go, and
  // the OLT-level checks above cannot see it: nine ONTs on one 1:8 site is a cascade of 8, inside any
  // maxSplitRatio, and 9 is inside ports x ratio too.
  //
  // Ports are counted in FIBRES, because that is what a port is: one cassette output feeds exactly one
  // fibre. Counting cabled outputs instead reported a splitter whose eight customers share one
  // distribution cable - the shape `emitTerminalTree` produces, one strand per ONT - as "1 of 8 ports
  // used", so a ninth customer added to that cable passed `validate`, budgeted `ok`, and went on the
  // bill of materials as a fibre nobody could light. The splice schedule had always numbered those
  // ports per strand (P1..P8 on that cable); the capacity view disagreed with it.
  //
  // So a walk from the splitter counts one output per ONT below it and one per downstream splitter,
  // where it stops: a downstream splitter spends one fibre and its own ports are counted at its site -
  // the mistake the cascade rule already exists to avoid, one level down. A strand merely listed on a
  // cable with no ONT behind it is spare, not an output in use, and costs nothing. A node that is
  // drawn but never connected to the root is not behind the splitter at all, keeps its own "not
  // connected" warning from `validate`, and is not charged to a port here.
  const splitterPorts = [];
  let ponPorts = null;
  let splitterSites = 0;
  let homeRunOnts = 0;
  // Filled inside the walk below and pushed onto `problems` after it, with the other chassis
  // sentences: an enclosure that cannot carry the drops drawn off it.
  const fanOutProblems = [];
  {
    const parentOf = new Map();
    const seen = new Set();
    const stack = [root.id];
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      for (const edge of adj.get(id) || []) {
        if (seen.has(edge.to) || parentOf.has(edge.to)) continue;
        parentOf.set(edge.to, id);
        stack.push(edge.to);
      }
    }
    const children = new Map();
    for (const [child, parent] of parentOf) {
      const list = children.get(parent) || [];
      list.push(child);
      children.set(parent, list);
    }
    const typeOf = new Map(listOf(plant, 'nodes').filter(isEntry).map(function (n) { return [n.id, n.type]; }));
    // Outputs in use, in fibres: an ONT is one, a downstream splitter is one and ends the walk.
    const outputsInUse = function (splitterId) {
      const walked = new Set([splitterId]);
      const pending = (children.get(splitterId) || []).slice();
      let used = 0;
      while (pending.length) {
        const id = pending.pop();
        if (walked.has(id)) continue;
        walked.add(id);
        const type = typeOf.get(id) || null;
        if (type === 'ont' || type === 'splitter') { used += 1; continue; }
        for (const child of children.get(id) || []) pending.push(child);
      }
      return used;
    };
    for (const node of listOf(plant, 'nodes')) {
      if (!isEntry(node) || node.type !== 'splitter') continue;
      const used = outputsInUse(node.id);
      if (!node.model || !registry.has('splitter', node.model)) {
        // The site is on the plant and its customers are counted, so it is reported - with no ratio
        // to judge them against. Skipping it answered `splitterPorts: []` for a plant that holds a
        // splitter site, so a tab reading only this list saw no site to check. `ratio: null` and
        // `overbooked: null` say what is missing; the model is echoed as the file spells it, and
        // `validate` names the same string in its refusal, so the remedy is in the answer.
        splitterPorts.push({
          node: node.id,
          name: node.name || node.id,
          model: typeof node.model === 'string' && node.model ? node.model : null,
          ratio: null,
          portsUsed: used,
          overbooked: null
        });
        continue;
      }
      const part = registry.get('splitter', node.model);
      splitterPorts.push({
        node: node.id,
        name: node.name || node.id,
        model: part.model,
        ratio: part.ratio,
        portsUsed: used,
        overbooked: used > part.ratio
      });
    }

    // The OLT's ports, counted in fibres (gh#636, gh#1087).
    //
    // A port is one fibre leaving the OLT, and it ends on one of two things: a splitter's input, or
    // a customer's ONT. Both spend a port, and the gate counted only the first. gh#636: nine
    // splitter sites on an eight-port OLT validated clean, budgeted nine ONTs `ok` and priced a
    // bill of materials - a plant with a fibre that lands on no port. gh#1087 is the same fault for
    // the customer: nine ONTs, each on its own span from an eight-port `gpon-c-plus-8`, answered
    // `errors: []` with `ponPorts: 0`, because nothing on the plant was a splitter site.
    // `engine/design.js` counts the same figure for the candidates it ranks
    // (`settings.ponPortsNeeded`), and its PON topologies always reach a customer through a site,
    // so its `metrics.splitters` is still that count.
    //
    // The unit is the fibre, and the count stops where a fibre stops. A cascade is legal and
    // shares a port, because the second splitter is fed by the first one's output; a customer
    // behind a splitter is that splitter's output, not a port of its own; and a customer behind an
    // enclosure is the enclosure's - the same "ends the walk" rule the splitter-port count above
    // uses one level down. The enclosure is this model's fibre-management point: what it fans out
    // is its own cable-port count (`ports`) and the cable's `strands`, and those are the surfaces
    // that bound a 12-drop NAP - this count reads 0 for a plant of boxes and no splitter, which is
    // the honest answer when no fibre count is declared. A node drawn but not connected to the
    // root is not a port either - nothing feeds it yet, it already carries validate's "not
    // connected" warning, and charging it would refuse a drawing that is still in progress.
    ponPorts = 0;
    const behind = function (id, kinds) {
      for (let up = parentOf.get(id); up !== undefined; up = parentOf.get(up)) {
        if (kinds.indexOf(typeOf.get(up)) !== -1) return true;
      }
      return false;
    };
    for (const node of listOf(plant, 'nodes')) {
      if (!isEntry(node) || !parentOf.has(node.id)) continue;
      if (node.type === 'splitter') {
        if (behind(node.id, ['splitter'])) continue;
        splitterSites += 1;
      } else if (node.type === 'ont') {
        // One fibre unless a splitter or an enclosure is between it and the OLT: both end the walk.
        if (behind(node.id, ['splitter', 'closure'])) continue;
        homeRunOnts += 1;
      } else {
        continue;
      }
      ponPorts += 1;
    }

    // A box is not a splitter, and its feeder's fibre count is what says so.
    //
    // The two walks above end at an enclosure - a customer behind a box is the box's, a box's drops
    // are not chassis fibres - and that is true of the CABLE entering it (a NAP's feeder is one
    // cable however many drops hang off it) and false of the light. Nothing in a closure shares a
    // wavelength: a box with sixteen drops and no splitter on its path needs sixteen fibres from the
    // OLT, and a twelve-fibre feeder cannot carry them. Measured on main at 8a5a5ba: OLT - 12 km of
    // g652d-loose-12 - nap-16 - 16 x 40 m g657a2-drop-1, no `splitter` node anywhere, answered
    // `errors: []`, `warnings: []`, `capacity().ponPorts: 0` and an ODN of 3.349 dB - sixteen
    // customers on twelve fibres at 1:1, priced without the cassette the plant needs (10.5 dB at
    // 1:8) and with nothing said.
    //
    // The gate is the fibre count, not a count of boxes, because it is arithmetic rather than a
    // judgement: a box that fans K customers and is fed by fewer than K fibres has no light path to
    // them, whatever chassis it is drawn on. It is an error, like the `splitter` key a closure is
    // refused for (the same cassette, missing instead of misplaced). A box fed by a cable that does
    // carry its drops is left alone: twelve drops on a twelve-fibre feeder are twelve direct fibres,
    // which is a chassis question, not a plant that cannot be built.
    const dropsBelow = function (closureId) {
      let count = 0;
      const seen = new Set([closureId]);
      const pending = (children.get(closureId) || []).slice();
      while (pending.length) {
        const id = pending.pop();
        if (seen.has(id)) continue;
        seen.add(id);
        const type = typeOf.get(id) || null;
        if (type === 'ont') { count += 1; continue; }
        // A splitter's customers share the one fibre that feeds it, so the splitter ends the walk -
        // its outputs are counted at its own site, not as fibres this box carries.
        if (type === 'splitter') continue;
        // A downstream box is transparent, not a fan-out of its own: its drops are fibres of their
        // own the whole way back, so they load this box's feeder too. The downstream box is checked
        // against its own feeder as well; a spine fed by fewer fibres than the box behind it needs
        // carries none of them, and each cable must carry them. Stopping here (the old rule) let a
        // 4-fibre spine feed a 12-fibre box with twelve drops and validate clean.
        for (const child of children.get(id) || []) pending.push(child);
      }
      return count;
    };
    // The fibres on the feeder side: every cable between this box and the node the walk reached it
    // from, summed, because two cables into one box are two cables' worth of fibres (`bundles` is
    // the same figure on one span - docs/PARTS.md counts cables, not spans). A model the registry
    // does not hold is `validate`'s own error and is not blamed here.
    const feeder = function (closureId) {
      const parent = parentOf.get(closureId);
      let fibres = 0;
      const models = [];
      for (const edge of adj.get(closureId) || []) {
        if (edge.to !== parent) continue;
        const span = edge.span;
        if (!span || !span.cable || !registry.has('cable', span.cable)) continue;
        const cable = registry.get('cable', span.cable);
        const bundles = span.bundles === undefined ? 1 : span.bundles;
        if (!Number.isInteger(cable.fiberCount) || !Number.isInteger(bundles) || bundles < 1) continue;
        fibres += cable.fiberCount * bundles;
        if (models.indexOf(span.cable) === -1) models.push(span.cable);
      }
      return fibres ? { fibres: fibres, model: models.join(', ') } : null;
    };
    for (const node of listOf(plant, 'nodes')) {
      if (!isEntry(node) || node.type !== 'closure' || !parentOf.has(node.id)) continue;
      // A splitter anywhere above shares the fibre already: the drops are its outputs, counted at
      // its own site.
      if (behind(node.id, ['splitter'])) continue;
      const drops = dropsBelow(node.id);
      if (drops < 2) continue;
      const feed = feeder(node.id);
      if (!feed || drops <= feed.fibres) continue;
      const who = node.name && node.name !== node.id
        ? '"' + node.name + '" (' + node.id + ')'
        : '"' + node.id + '"';
      fanOutProblems.push('closure ' + who + ' fans ' + drops + ' customers onto a ' +
        feed.fibres + '-fibre feeder (' + feed.model + ') with no splitter on the path: ' +
        drops + ' drops need ' + drops + ' fibres from the OLT and the cable carries ' + feed.fibres +
        ', so the plant cannot be built as drawn - draw the splitter as its own node on a short tail ' +
        'from this closure, so one fibre serves the branch, or feed the box from a cable with at ' +
        'least ' + drops + ' fibres');
    }
  }

  const ports = olt ? olt.ports : null;
  const problems = [];
  // One reader for the split limit, shared with `budget.opticalBudget` (parts.splitLimitProblem).
  // A part that publishes none used to be read two ways: `maxCascade > undefined` is false here,
  // so the plant was checked against no limit at all, while the budget read `|| 128` and checked
  // it against a limit nobody stated. One plant, two readings - and a 1:128 cascade on a 1:64
  // part passed both. The sentence names the part and the file it is added to.
  const limitProblem = olt ? partsModule.splitLimitProblem(olt) : null;
  const limitRatio = limitProblem ? null : (olt ? olt.maxSplitRatio : null);
  if (limitProblem) problems.push(limitProblem);
  const theoreticalMax = ports && limitRatio ? ports * limitRatio : null;
  if (limitRatio !== null && maxCascade > limitRatio) {
    problems.push('the deepest splitter cascade is 1:' + maxCascade + ', beyond the ' + olt.model + ' limit of 1:' + limitRatio);
  }
  splitterPorts.forEach(function (row) {
    if (!row.overbooked) return;
    // Name the node by its label and its id: the label is what the planner sees on the canvas, the id
    // is what an API caller greps for, and an unnamed node has only the id.
    const who = row.name === row.node ? '"' + row.node + '"' : '"' + row.name + '" (' + row.node + ')';
    const extra = row.portsUsed - row.ratio;
    problems.push('splitter ' + who + ' has ' + row.portsUsed + ' fibres leaving it on ' + row.ratio +
      ' output ports (' + row.model + ') - ' + extra + (extra === 1 ? ' fibre has' : ' fibres have') + ' no port');
  });
  if (theoreticalMax !== null && onts.length > theoreticalMax) {
    problems.push(onts.length + ' ONTs exceed ' + ports + ' ports x 1:' + limitRatio + ' = ' + theoreticalMax);
  }
  // The other limit the chassis has, and the one gh#636 found missing: a port is one fibre, so a
  // plant that spends more of them than the OLT has ports cannot be built. The sentence names the
  // count, the terms it is made of (a splitter site and a home run have different ways out, so
  // "9 PON port(s)" alone leaves the caller guessing), the model and its ports. It is an error,
  // like every other `capacity` problem, because `validate` pushes these onto its own list: a
  // warning would leave a saveable plant whose printed plan looks reviewed.
  //
  // The chassis count in the last remedy is a FLOOR, and the sentence says so: the catalogue port
  // counts are 1, 4, 8, 16, 32, 64, 112, 128 and 256, so "name an OLT with 9 ports" for nine sites
  // named a part the planner cannot buy. Nine sites are served by any chassis of nine or more.
  if (typeof ports === 'number' && ponPorts !== null && ponPorts > ports) {
    const terms = [];
    if (splitterSites) terms.push(splitterSites + (splitterSites === 1 ? ' splitter site' : ' splitter sites'));
    if (homeRunOnts) terms.push(homeRunOnts + (homeRunOnts === 1 ? ' customer fed straight from the OLT' : ' customers fed straight from the OLT'));
    const termList = terms.length < 2 ? terms[0] : terms.slice(0, -1).join(', ') + ' and ' + terms[terms.length - 1];
    const ways = [];
    if (homeRunOnts) ways.push('put a splitter in front of those customers, so one port serves the whole branch');
    if (splitterSites > 1) ways.push('feed one site from another splitter, which spends one port for the pair');
    ways.push('name an OLT with at least ' + ponPorts + ' ports');
    const wayOut = ways.length === 1 ? ways[0] : ways.slice(0, -1).join(', ') + ', or ' + ways[ways.length - 1];
    problems.push('the plant needs ' + ponPorts + ' PON port(s) - ' + termList +
      ', one fibre each - but ' + olt.model + ' has ' + ports + ': ' + wayOut);
  }
  fanOutProblems.forEach(function (p) { problems.push(p); });

  return {
    technology: 'pon',
    olt: olt ? olt.model : null,
    ports: ports,
    maxSplitRatio: limitRatio,
    onts: onts.length,
    splitters: splitters.length,
    splitterCascade: cascadeUnknown ? null : maxCascade,
    theoreticalMaxOnts: theoreticalMax,
    splitterPorts: splitterPorts,
    ponPorts: ponPorts,
    problems: problems
  };
}

/**
 * A name is a string or it is absent - the one rule every write that carries one keeps.
 *
 * `what` names the field in the refusal; it defaults to the project's own name, and a node passes
 * `node "<id>" name`.
 *
 * `rename` has always stringified (`String(name).trim()`), but `createProject` and `PUT` copied the
 * field through unchanged: `{ name: { a: 1 } }` saved a project whose name is an object, because an
 * object is truthy and JSON-safe and nothing downstream reads the name for anything. The proof is the
 * page a crew takes to site - `GET /print/project/:id` titled itself "[object Object] - plan" - and the
 * project list rendered the same. It is a caller mistake that only becomes visible in print, so it is
 * refused at the write gate, by name, before it lands.
 *
 * Returns the refusal, or null when the field is fine. A missing name is fine: `createProject` defaults
 * it, a design candidate being validated has no name at all, and a node added from the palette is
 * unnamed until somebody names it.
 */
function nameProblem(name, what) {
  if (name === undefined || name === null || typeof name === 'string') return null;
  return (what || 'the project name') + ' must be a string, got ' + jsonTypeName(name);
}

/**
 * A present project name that carries no non-space character - spaces and nothing else.
 *
 * `nameProblem` above is about the *shape*: an object or a number is refused, and an absent name is
 * fine because `createProject` defaults it and a design candidate has none. A name made only of
 * whitespace passes that check and is not a name either, because every surface reads it as empty:
 * the picker draws a row with no text, and the printed plan - the page a crew takes to site -
 * titles itself "<spaces> - plan" instead of the project (`server/index.js` titles it from
 * `project.name || project.id`, and a run of spaces is truthy).
 *
 * The value was already refused at one door: `rename` has said `rename needs a name` for it since
 * #129, which is the sentence for a field the caller did not send, so the caller looking for it
 * finds it present. The create and `PUT` stored it. One rule at the three doors that write the
 * name, and the refusal quotes the value so the caller can see what they sent.
 *
 * The empty string is not this rule: a create reads it as an untouched field and defaults it, and
 * `rename` calls it no name at all. A *node's* name is a label on a drawing - a demand list's label
 * column may be spaces - so this is read for `plant.name` only.
 */
function blankProjectNameProblem(name, options) {
  // The PUT merge reads the empty string as a name it would *store*, not as an untouched field:
  // `createProject` defaults it and `rename` calls it no name, so only the merge door asks for
  // `emptyIsBlank`. The sentence is the same one, because the fault is the same one - a name no
  // surface can show.
  const o = options || {};
  if (typeof name !== 'string') return null;
  if (name === '' && o.emptyIsBlank !== true) return null;
  if (name.trim() !== '') return null;
  return 'the project name is ' + JSON.stringify(name) + ', which has no non-space character - a ' +
    'name is what the project list and the printed plan show, so a project saved with it is a row ' +
    'with no text and a page titled ' + JSON.stringify(name + ' - plan') + '. Send a name with at ' +
    'least one non-space character, or omit the field';
}

function jsonTypeName(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'object') return 'an object';
  if (typeof value === 'number') return 'a number';
  if (typeof value === 'boolean') return 'a boolean';
  return 'a ' + typeof value;
}

/**
 * The list fields a plant is read through, named when they are not lists.
 *
 * One definition, because the validator and the readers must not describe one file two ways: the
 * write gate names the field, and a derived surface that cannot be computed from the file (a purchase
 * order, an optical verdict) refuses with the same sentence rather than reading the list as empty.
 * `nodes: {}` and `spans: "oops"` are hand edits, an interrupted merge and a tool that wrote a
 * string - states only a file on disk can be in, because every write door refuses them.
 */
function listShapeProblems(plant) {
  const problems = [];
  if (!plant || typeof plant !== 'object') return problems;
  if (!Array.isArray(plant.nodes)) problems.push('nodes must be an array');
  if (!Array.isArray(plant.spans)) problems.push('spans must be an array');
  return problems;
}

/** The noun and shape an entry fault is described with, one per plant list. */
const ENTRY_SHAPES = {
  nodes: { noun: 'node', shape: 'an object with an id, a type and a model' },
  spans: { noun: 'span', shape: 'an object with an id, a cable and a length in metres' }
};

/**
 * One entry of a plant list that is not an object, in the validator's words.
 *
 * `listOf` filters such an entry out so a hand-edited file stays openable, and a reader that walks
 * the plant then sees a missing node or span instead of the corrupt one: `/budget` answered
 * `ont "n2" is not connected to the OLT` for a file whose only fault was `spans: [null]`, sending
 * the caller to rewire a house that is wired. Indexed, so the fault can be found in the file, and one
 * definition, so the budget, the project page and the printed plan use the same sentence.
 */
function entryProblem(kind, index) {
  const spec = ENTRY_SHAPES[kind];
  return kind + '[' + index + '] is not a ' + spec.noun + ' object - a ' + spec.noun + ' is ' + spec.shape;
}

/**
 * The entry faults in a plant's lists, for a reader that is about to walk them.
 *
 * The companion to `listShapeProblems`: that one names a field that is not a list, this one names an
 * entry inside a list that is not an object - the shape an interrupted save leaves, or an array where
 * an object belongs. Same rule: the validator's sentence, once, before any row, because a plant the
 * file cannot describe is not one an optical verdict can be read from.
 *
 * `kinds` narrows the walk to the lists a reader actually reads. The budget and the write gate walk
 * both and call this with no second argument; a reader that walks one list asks for that one, so a
 * `null` node is not a refusal from a ledger that states cable facts. Not walking a list is not the
 * same as reading it as empty: the list-field fault is still `listShapeProblems`' to name.
 */
function entryShapeProblems(plant, kinds) {
  const problems = [];
  if (!plant || typeof plant !== 'object') return problems;
  for (const kind of kinds || ['nodes', 'spans']) {
    if (!Array.isArray(plant[kind])) continue;
    plant[kind].forEach(function (entry, index) {
      if (!isEntry(entry)) problems.push(entryProblem(kind, index));
    });
  }
  return problems;
}

/**
 * A type this engine does not read, refused with the remedy the value earns (#584).
 *
 * The sentence used to be one clause - `node "x" has unknown type "transceiver"` - and the three
 * values a planner actually writes each need one more word:
 *
 *   `spliter`      one keystroke from `splitter`, and every other near miss in the engine is answered
 *                  with the word that was meant (`suggestField`); a node type is the same question
 *   `transceiver`  GLOSSARY.md's word for an active network's customer end - its own line says the
 *                  node type is `ont` in both - so a plant drawn the way the glossary reads was
 *                  refused as if the word were made up, and the change the caller has to make (the
 *                  type, with the model staying) was not said
 *   `{}`           rendered by string concatenation as `[object Object]`, the one shape no other
 *                  refusal in this repo shows a caller; `showValue` quotes the JSON that arrived
 *
 * The vocabulary is named every time, because the fifth value a caller writes is `ONU` - three
 * letters, below the floor where `suggestField` will call anything a near miss, so the list of types
 * is the only remedy that value can honestly be given. A word that is neither a near miss nor the
 * other technology's term gets the list and nothing else: the engine cannot be sure what was meant.
 */
function unknownTypeProblem(node) {
  const opened = 'node "' + node.id + '" has unknown type ' + showValue(node.type);
  const vocabulary = 'A node type is one of ' + NODE_TYPES.join(', ') + '.';
  const suggestion = typeof node.type === 'string'
    ? designFields.suggestField(node.type, NODE_TYPES)
    : null;
  if (suggestion !== null) return opened + ' - did you mean "' + suggestion + '"? ' + vocabulary;
  if (node.type === 'transceiver') {
    return opened + ' - a transceiver is a model an "ont" node carries, not a type. ' + vocabulary;
  }
  return opened + ' - a node type is one of ' + NODE_TYPES.join(', ') + '.';
}

/**
 * A node with no `type` at all, refused by the key it lacks (#950).
 *
 * The type lookup ran on `node.type` whatever it held, so a node saved without the key - or with
 * `null`, this model's other spelling of "not set" (`measuredLengthProblem`, `add-span`'s
 * `!input.from`) - was answered:
 *
 *   node "n2" has unknown type undefined - a node type is one of olt, headend, closure, splitter, ont.
 *
 * `undefined` is not a value the caller sent - `showValue(undefined)` is the four letters - and the
 * type was not *unknown*, it was *absent*. The sentence sent the caller to look for a wrong type
 * when the change is to add the key.
 *
 * Only the two absent spellings take this refusal. `""`, `0`, `false`, `5`, `{}` and `"spliter"`
 * arrived as values and keep `unknownTypeProblem`'s sentence, quote and remedy - the same division
 * gh#951 drew for a span's ends: a value that was sent is quoted, a field that is not there is named.
 */
function missingTypeProblem(node) {
  if (node.type !== undefined && node.type !== null) return null;
  return 'node "' + node.id + '" has no type - a node type is one of ' + NODE_TYPES.join(', ') +
    ', and the key is required';
}

/**
 * A field on a node or a span that is a near miss of one the model reads, or null.
 *
 * The sentence names the key, the field it was meant to be and the fields the entry does carry, the
 * way `project`'s `strayFieldProblem` does for an op. Only a near miss is refused (`suggestField`);
 * a key with no suggestion is a caller's own, and the plant may hold it.
 */
function unknownFieldProblem(entry, fields, what, noun) {
  for (const key of Object.keys(entry)) {
    if (fields.indexOf(key) !== -1) continue;
    const suggestion = designFields.suggestField(key, fields);
    if (suggestion === null) continue;
    return what + ' carries a field "' + key + '" this model does not read - did you mean "' +
      suggestion + '"? A field the engine ignores is a setting that never arrives, so it is refused ' +
      'rather than stored; a ' + noun + ' carries ' + fields.join(', ') + '.';
  }
  return null;
}

/**
 * The windows this plant's own budgets ask for, downstream first, or `[]` when there are none to ask.
 *
 * A PON is priced at 1490 nm downstream and 1310 nm upstream (`budget.PON_PLANT_WINDOWS`); an active
 * link at the window each end launches on - downstream is the head-end optic's transmit window, and
 * upstream is the customer's, which the pair rule makes the head end's receive window. `[]` means the
 * plant states no window yet (no optic the catalogue holds), and the rule that needs one stays silent
 * rather than inventing a figure.
 */
function plantBudgetWindows(root, headEndOptic) {
  if (root.type === 'olt') return budget.PON_PLANT_WINDOWS.slice();
  if (!headEndOptic) return [];
  let windows;
  try {
    windows = opticWindow.of(headEndOptic);
  } catch (err) {
    // A row with no readable window is refused by name where the pair is read (`optic-pair`), with the
    // catalogue's own sentence; a second, worse sentence here would hide it.
    return [];
  }
  return [String(windows.tx), String(windows.rx)];
}

/** What a span's cable is asked to carry, in the sentence above. */
function plantWindowClause(root, windows) {
  if (root.type === 'olt') {
    return 'a PON is budgeted at ' + windows[0] + ' nm downstream and ' + windows[1] + ' nm upstream';
  }
  if (windows[0] === windows[1]) {
    return "an active link is budgeted at its optic pair's launch window, " + windows[0] +
      ' nm in both directions';
  }
  return "an active link is budgeted at each optic's launch window - " + windows[0] +
    ' nm downstream and ' + windows[1] + ' nm upstream';
}

/** `1490 and 1310`, or `1310` when the pair runs one window both ways. */
function windowList(windows) {
  const unique = windows.filter(function (w, i) { return windows.indexOf(w) === i; });
  return unique.join(' and ');
}

/** Structural validation. Errors refuse a save; warnings are the things a planner should look at. */
function validate(plant, registry) {
  const errors = [];
  const warnings = [];

  if (!plant || typeof plant !== 'object') return { ok: false, errors: ['plant is not an object'], warnings: warnings };
  const nameFault = nameProblem(plant.name);
  if (nameFault) errors.push(nameFault);
  // The shape above; this is the value a shape check cannot see - spaces are a string and are not
  // a name (the create and `PUT` used to store it, and `rename` refused it as a missing field).
  const blankNameFault = blankProjectNameProblem(plant.name);
  if (blankNameFault) errors.push(blankNameFault);
  // The lists, by the same helper the derived surfaces answer with: a validator sentence and a
  // /budget sentence for one file must be the same words (see `listShapeProblems`).
  for (const problem of listShapeProblems(plant)) errors.push(problem);
  if (errors.length) return { ok: false, errors: errors, warnings: warnings };
  const nodes = plant.nodes;
  const spans = plant.spans;

  const ids = new Set();
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index];
    if (!isEntry(node)) {
      errors.push(entryProblem('nodes', index));
      continue;
    }
    if (!node.id) { errors.push('node #' + index + ' has no id'); continue; }
    // An id is how every later edit addresses the node, so an id that is not a primitive is a node
    // nothing can name. The gate is where both writers (`PUT` and `/ops`) meet it; see `idProblem`.
    const nodeIdFault = idProblem(node.id, 'node #' + index + ' id');
    if (nodeIdFault) { errors.push(nodeIdFault); continue; }
    // gh#667: a near miss of a node field (`nmae`, `modle`) is a setting that never arrives - the
    // printed plan titles the node by its id, and nothing says why. See `unknownFieldProblem`.
    const nodeFieldFault = unknownFieldProblem(node, NODE_FIELDS, 'node "' + node.id + '"', 'node');
    if (nodeFieldFault) errors.push(nodeFieldFault);
    // A coordinate under a name `suggestField` cannot reach. `lng` and `long` are one edit from
    // `lon`, so the near-miss gate names them; `latitude`/`longitude` are six edits away and fell
    // through it - a `PUT` stored both keys, the engine read `lat`/`lon` as absent, and the node was
    // drawn at the centre of the canvas with nothing to say why. `designFields` already names these
    // aliases for a demand row, a design's head-end and a link site; the write gate is the fourth
    // reader of a coordinate object, and the only one that stores the file.
    const nodeAliasFault = designFields.latitudeAliasProblem(node, 'node "' + node.id + '"') ||
      designFields.longitudeAliasProblem(node, 'node "' + node.id + '"');
    if (nodeAliasFault) errors.push(nodeAliasFault);
    if (ids.has(node.id)) errors.push('duplicate node id "' + node.id + '"');
    ids.add(node.id);
    // Absent before unknown: the lookup below would render `undefined`/`null` as a type nobody sent.
    const typeFault = missingTypeProblem(node);
    if (typeFault) {
      errors.push(typeFault);
      continue;
    }
    if (NODE_TYPES.indexOf(node.type) === -1) {
      errors.push(unknownTypeProblem(node));
      continue;
    }
    const allowed = MODEL_KINDS[node.type] || [];
    if (allowed.length) {
      if (!node.model) {
        if (node.type !== 'closure') errors.push(node.type + ' node "' + node.id + '" has no model');
      } else {
        // A model that arrived as an object, a list or a number used to be stringified into the
        // lookup below: `{ model: 'gpon-c-plus-8' }` read `"[object Object]"` and
        // `['gpon-c-plus-8']` read `"gpon-c-plus-8"` - a real model reported missing. The
        // create's `olt` field was fixed for this; a node is the same fact on `/ops`, `PUT` and
        // the printed plan. A closure's unknown model is a warning below, so its shape is one too.
        const shape = partsModule.modelShape(node.model);
        if (shape) {
          const message = 'node "' + node.id + '" carries its model as ' + shape.clause +
            ' - a node names its part by the model id itself, a string, so ' +
            partsModule.modelShapeRemedy(shape);
          if (node.type === 'closure') warnings.push(message);
          else errors.push(message);
        } else if (!allowed.some(function (k) { return registry.has(k, node.model); })) {
          // The remedy is the catalogue, not just the verdict: this sentence is what `/ops`, `PUT`,
          // the project's own `errors` and the printed plan show, and it used to name no model at
          // all while `registry.get` named eight for the same fact (SPEC §8). An `ont` accepts an
          // ONT or a transceiver, so both catalogues are offered - the message says "ont/transceiver".
          const message = 'node "' + node.id + '" uses unknown ' + allowed.join('/') + ' model "' + node.model + '"' +
            registry.wrongKindClause(node.model, allowed) + registry.knownModelsTail(allowed);
          if (node.type === 'closure') warnings.push(message);
          else errors.push(message);
        }
      }
    }
    // A `splitter` key on a node is not a splitter.
    //
    // A splitter is its own node type (SPEC section 1), and `designForOnt` charges a cassette's
    // insertion loss by walking those nodes. A closure carrying `splitter: "plc-1x8-sca"` - the
    // shape a caller reaches for when they mean "the box the cassette is screwed into" - was
    // stored, validated clean and drawn, and no reader looked at the key: measured on main at
    // 1a88fa9, OLT - 100 m - closure(nap-8, splitter: "plc-1x8-sca-conn") - 30 m - ONT charged
    // 0.729 dB of ODN where the same plant with a `type: "splitter"` node charges 11.729 dB. The
    // 10.5 dB is the cassette, and the verdict that came back was `fail` for overload because
    // nothing sat in the way - a remedy that fits a pad, not the splitter the plant is missing.
    //
    // Refused rather than honoured: a closure holding a splitter would be a second plant model,
    // and the canvas and the auto-design (closure + splitter, two nodes) already describe one site
    // this way. `null` is the absent spelling this model uses for `lat`/`lon`, so a template that
    // always emits the key is not refused for it.
    if (node.type !== 'splitter' && node.splitter !== undefined && node.splitter !== null) {
      errors.push('node "' + node.id + '" carries a "splitter" field (' + showValue(node.splitter) +
        '), which this model does not read - a splitter is its own node on the path, not a key on a ' +
        node.type + ': add { "id": "<splitter>", "type": "splitter", "model": ' + showValue(node.splitter) +
        ' } to the path and splice it into this ' + node.type + '. A budget that never walks that ' +
        'node charges no splitter loss, so the plan quotes an ODN short by the cassette.');
    }
    // A splitter node's `ratio` is the part's figure or it is a different part - and it used to be
    // dropped in silence.
    //
    // `budget.js` refuses a disagreeing ratio on a design entry (`design.splitters[0] carries
    // "ratio" 16, but plc-1x8-sca is 1:8 ... a splitter with a different ratio is a different model`)
    // because the part is what the budget cascades. The saved plant is the same figure one surface
    // over: `capacity()` reads `registry.get('splitter', node.model).ratio`, `designForOnt` charges
    // the part's split loss and the splice sheet numbers that many ports, so a node carrying
    // `ratio: 16` beside a 1:8 cassette validated clean, stored, and was budgeted as 1:8 - measured on
    // main at 70648f2, that plant answered `capacity().splitterPorts[0].ratio: 8` and an ODN of
    // 11.319 dB, the 1:8 split, for a file that says 1:16. A 1:16 cassette is 3 dB more split loss and
    // half the ports per site, so the plant would be designed, ranked and bought on a figure the file
    // does not state, with nothing said on any surface.
    //
    // Refused rather than honoured (the part is the model - SPEC section 1), and refused rather than
    // ignored, for the reason the budget gives: a plant that says 1:16 is a different plant. An
    // agreeing figure is accepted, exactly as the budget entry accepts a re-sent answer, so a site
    // lifted out of a `capacity()` row and written back is not refused; `null` is this model's spelling
    // of "not set", so a template that always emits the key is still accepted. A model that does not
    // exist is already an error above, and is not blamed on a ratio for a part that is not there.
    if (node.type === 'splitter' && node.ratio !== undefined && node.ratio !== null &&
        typeof node.model === 'string' && registry.has('splitter', node.model)) {
      const part = registry.get('splitter', node.model);
      if (node.ratio !== part.ratio) {
        errors.push('node "' + node.id + '" carries "ratio" ' + showValue(node.ratio) + ', but ' +
          node.model + ' is 1:' + part.ratio + ' - the plant names the part, and the ratio the part ' +
          'publishes is what the cascade limit, the split loss and the splice sheet ports are read ' +
          'from. A disagreeing ratio would be ignored and the part budgeted instead, so it is refused ' +
          'rather than dropped: a splitter with a different ratio is a different model');
      }
    }
    // `null` means "not placed on a map yet", which is a legitimate state for a node added from the
    // palette. Only a present-but-wrong value is an error - and one coordinate is not "not placed
    // yet": `lat` and `lon` are one placement, and `web/scene.js` draws a node it cannot place at the
    // centre of the canvas (`placed: false`). A node stored with `lat` and no `lon` - the shape a
    // `lng` key leaves behind when a writer drops it - was therefore reported ok and drawn somewhere
    // it is not. Half a pair is an error; two nulls are not.
    const latGiven = node.lat !== undefined && node.lat !== null;
    const lonGiven = node.lon !== undefined && node.lon !== null;
    if (latGiven !== lonGiven) {
      errors.push('node "' + node.id + '" is placed with ' +
        (latGiven ? 'a latitude and no longitude' : 'a longitude and no latitude') +
        ' - lat and lon are one placement, and null on both means "not on a map yet"; a node is at both or neither, and half a pair is drawn at the centre of the canvas');
    }
    if (node.lat !== undefined && node.lat !== null && (typeof node.lat !== 'number' || !isFinite(node.lat) || Math.abs(node.lat) > 90)) {
      errors.push('node "' + node.id + '" has an invalid latitude');
    }
    if (node.lon !== undefined && node.lon !== null && (typeof node.lon !== 'number' || !isFinite(node.lon) || Math.abs(node.lon) > 180)) {
      errors.push('node "' + node.id + '" has an invalid longitude');
    }
    // A node's name is printed too: the canvas label, the splice page title, the closure-capacity
    // warning. `apply()` copied it out of the request body raw, so `{ name: {} }` was stored as an
    // object and drawn as "[object Object]". The project's own name has been refused since #129 for
    // exactly this reason; a node name is a string or it is absent (`null` = not named yet).
    const nodeNameFault = nameProblem(node.name, 'node "' + node.id + '" name');
    if (nodeNameFault) errors.push(nodeNameFault);
  }

  const roots = nodes.filter(function (n) { return n && ROOT_TYPES.indexOf(n.type) !== -1; });
  // A plant with nothing in it has no root to contradict, and it is a state this API makes on
  // purpose: `POST /api/projects` takes a name alone ("omit olt, or send null, for a project with no
  // root yet", docs/API.md) and the shipped UI creates every project that way before anything is
  // drawn. The rule is about *which* root a derived number belongs to, so it only has work to do
  // once there is a plant; refusing the empty one made the first edit after the create - a rename -
  // a 400 reading "exactly one olt or headend node is required, found 0", a sentence about a plant
  // the write never touched. A plant *with* nodes and no root, or with two roots, is still the
  // contradiction it always was.
  if (roots.length !== 1) {
    // ... and only once there is a plant to root: see the comment above.
    if (nodes.length) errors.push(rootCountMessage(roots.length));
  } else {
    const active = roots[0].type === 'headend';
    if (active && nodes.some(function (n) { return isEntry(n) && n.type === 'splitter'; })) {
      errors.push('an active network (headend root) cannot contain a splitter - splitters are a PON element');
    }
    if (!active && nodes.some(function (n) {
      return isEntry(n) && n.type === 'ont' && n.model &&
        registry.has('transceiver', n.model) && !registry.has('ont', n.model);
    })) {
      errors.push('a PON plant needs ONT models at the customer end, not transceivers');
    }
    // ... and the mirror, which this gate did not keep: the customer end's model *kind* follows the
    // root (SPEC §1: `olt` -> `ont` model, `headend` -> `transceiver` model). An ONT model under a
    // head-end root is the same contradiction as a transceiver under an OLT, and it used to validate
    // clean, save, and price a BOM - the budget then failed one row per ONT (`is not a transceiver -
    // an active network needs optics at both ends`), so the file was on disk and the purchase order
    // read complete before anything said the path cannot light (gh#335). Refused by node and model,
    // as an error, for the same reason the PON rule above is: a model kind is plant structure, and a
    // structure fault belongs at the write gate rather than in a budget row.
    //
    // A model in both catalogues is not a contradiction - the node can be the transceiver the root
    // needs - so the test is "an ONT and not a transceiver", the exact mirror of the rule above.
    const ontEnds = active ? nodes.filter(function (n) {
      return isEntry(n) && n.type === 'ont' && n.model &&
        registry.has('ont', n.model) && !registry.has('transceiver', n.model);
    }) : [];
    if (ontEnds.length) {
      const first = ontEnds[0];
      // Quoted, and never after 'is a': the model is a name, and several catalogue ONT models start
      // with a vowel (adtran-sdx-630, uf-instant), so 'node "n5" is a adtran-sdx-630' was the 'a olt'
      // splice in the rule's mirror (gh#568, gh#579).
      // The count stays a count, but it counts nodes now that the model is the thing quoted beside it.
      const more = ontEnds.length > 1 ? ' (and ' + (ontEnds.length - 1) + ' more node' + (ontEnds.length > 2 ? 's' : '') + ')' : '';
      errors.push('an active network (headend root) needs a transceiver at the customer end, not an ONT - ' +
        'node "' + first.id + '" has model "' + first.model + '"' + more +
        ', and the root type picks the budget: a head end budgets an optic pair, so the customer end is ' +
        'the optic it is patched to');
    }

    // An ONT of another PON is the model-kind rule one field over: the root picks the PON type, and
    // an OLT's launch window, class budget and its ONT's receive window are that type's own - a gpon
    // OLT launches downstream at 1490 nm into an xgs-pon ONT that reads 1577 nm, so the path cannot
    // light. It validated clean, saved with a 200 and priced a cable BOM; only `/budget` refused it,
    // one row per ONT (`the OLT is gpon and the ONT is xgs-pon - they cannot share a PON`). The
    // sentence is `parts.ponPairProblem`'s, the one the budget throws, so the gate and the budget
    // cannot disagree about which plants can light - and it is an error for the reason the kind rule
    // above is one: a PON type is plant structure, not a fact about one customer's model.
    const oltPart = !active && roots[0].model && registry.has('olt', roots[0].model)
      ? registry.get('olt', roots[0].model) : null;
    if (oltPart) {
      const otherPons = nodes.filter(function (n) {
        return isEntry(n) && n.type === 'ont' && n.model && registry.has('ont', n.model) &&
          partsModule.ponPairProblem(oltPart, registry.get('ont', n.model)) !== null;
      });
      if (otherPons.length) {
        const otherFirst = otherPons[0];
        const otherFirstPart = registry.get('ont', otherFirst.model);
        // One sentence with a count, like the mirror rule above, because a list that repeats one
        // fault buries the next. The other PON types are named when the estate holds more than one,
        // because "and 2 more nodes" beside a sentence about xgs-pon says nothing about an xg-pon
        // customer and would read as the same fault.
        const otherTypes = [];
        for (let i = 1; i < otherPons.length; i++) {
          const pon = registry.get('ont', otherPons[i].model).pon;
          if (pon !== otherFirstPart.pon && otherTypes.indexOf(pon) === -1) otherTypes.push(pon);
        }
        const otherMore = otherPons.length > 1
          ? ' (and ' + (otherPons.length - 1) + ' more node' + (otherPons.length > 2 ? 's' : '') +
            (otherTypes.length ? ', on ' + otherTypes.join(' and ') : '') + ')'
          : '';
        errors.push('node "' + otherFirst.id + '" has model "' + otherFirst.model + '" on a ' +
          oltPart.pon + ' OLT ("' + oltPart.model + '")' + otherMore + ': ' +
          partsModule.ponPairProblem(oltPart, otherFirstPart) +
          ", and a PON's windows and class budget are its root's, so the customer end is an ONT of " +
          "the OLT's own type (" + oltPart.pon + ')');
      }
    }
  }
  // From here the root count is exactly one, nothing is planted yet, or it is already an error - and
  // the per-ONT pass further down lives inside `if (!errors.length && nodes.length)`. That ordering is
  // what keeps a root-count fault a *plant* fault: no customer ONT can ever be blamed for it, so the
  // message a caller greps for is unambiguous.

  const spanIds = new Set();
  for (let index = 0; index < spans.length; index++) {
    const span = spans[index];
    if (!isEntry(span)) {
      errors.push(entryProblem('spans', index));
      continue;
    }
    if (!span.id) { errors.push('span #' + index + ' has no id'); continue; }
    // The same rule, one list down: an object id would be stored, printed and never addressable.
    const spanIdFault = idProblem(span.id, 'span #' + index + ' id');
    if (spanIdFault) { errors.push(spanIdFault); continue; }
    // gh#667: `bundle` for `bundles` is one cable in three, and the BOM prices it without a word.
    const spanFieldFault = unknownFieldProblem(span, SPAN_FIELDS, 'span "' + span.id + '"', 'span');
    if (spanFieldFault) errors.push(spanFieldFault);
    if (spanIds.has(span.id)) errors.push('duplicate span id "' + span.id + '"');
    spanIds.add(span.id);
    // An end that is absent is named by the field, not rendered as the value `undefined` - and it is
    // not a self-loop.
    //
    // `span.from` was read straight into the id lookup, so a span saved without the key answered
    // `span "s1" starts at unknown node undefined - a node is named by its id, a string such as
    // "n1"`: a sentence about a value no caller sent, sending them to check an id that is not in
    // their file instead of the key they left out (`showValue(undefined)` is the text `undefined`).
    // The self-loop check then fired too, because it compared the two ends before either was known
    // to be a node - `undefined === undefined` - so one missing key was also reported as
    // `span "s1" connects a node to itself`: a topology fault the file does not state, beside the
    // real one. Measured on this engine at 7589246, a span with neither key answered those three
    // errors and named `from`/`to` in none of them.
    //
    // `add-span` refuses the absent pair with `span.from and span.to are required` (one sentence,
    // because the untouched form sends neither); the write gate names the key it lacks and keeps
    // `null` with it, the way the rest of the model spells "not set". An id the caller did send -
    // `""`, `5`, `{ id: "n1" }` - is still quoted by `unknownNodeProblem`, and a span whose two
    // ends are the same node the plant holds is still refused.
    const fromMissing = span.from === undefined || span.from === null;
    const toMissing = span.to === undefined || span.to === null;
    if (fromMissing || toMissing) {
      errors.push('span "' + span.id + '" has no ' +
        (fromMissing && toMissing ? 'from or to' : (fromMissing ? 'from' : 'to')) +
        ' - a span names each of its ends with a node id, as { "from": "n1", "to": "n2" }, and both' +
        ' ends are required');
    } else {
      if (!ids.has(span.from)) errors.push('span "' + span.id + '" starts at ' + unknownNodeProblem(span.from));
      if (!ids.has(span.to)) errors.push('span "' + span.id + '" ends at ' + unknownNodeProblem(span.to));
      // Only a node the plant has can be the same node twice: two absent ends, or two unknown ids,
      // are already refused above, and joining nothing to nothing is not a self-loop.
      if (ids.has(span.from) && span.from === span.to) {
        errors.push('span "' + span.id + '" connects a node to itself');
      }
    }
    if (!span.cable) errors.push('span "' + span.id + '" has no cable model');
    else {
      // The same stringification one list down: an object cable read `"[object Object]"` and a
      // list read the model inside it, so `['g652d-loose-12']` was reported as a cable that does
      // not exist.
      const shape = partsModule.modelShape(span.cable);
      if (shape) {
        errors.push('span "' + span.id + '" carries its cable as ' + shape.clause +
          ' - a span names its cable by the model id itself, a string, so ' +
          partsModule.modelShapeRemedy(shape));
      } else if (!registry.has('cable', span.cable)) {
        errors.push('span "' + span.id + '" uses unknown cable model "' + span.cable + '"' +
          registry.wrongKindClause(span.cable, 'cable') + registry.knownModelsTail('cable'));
      }
    }
    const lengthFault = measuredLengthProblem(span);
    if (lengthFault) errors.push(lengthFault);
    else {
      // The other half of the same rule. A length that *is* measured can still pull a route the price
      // calculation rounds away - 4 mm, or a node dropped on top of another - and this function used
      // to answer `errors: []` for a plant whose own `/bom` and printed plan answer 400 naming the
      // span (gh#743). A warning and not an error: the write gate accepts a positive length on purpose
      // (a plant is often mid-draw, and test/bom-unpriceable-span-400.test.js pins that), so the
      // disagreement is reported where it is made rather than left for the purchase order to find.
      // The threshold is `routeRoundsAwayM`, the same predicate the BOM refuses on.
      const pulled = pulledRouteM(span);
      // The product half of the same rule. Two finite figures can still pull a route no purchase
      // order can carry - 1e+308 m over 100000 cables is `Infinity` - and `length.billOfMaterials`
      // refuses that span while this function used to answer `warnings: []`: the project page called
      // a plant healthy that every purchase surface answers 400 for (`/bom`), or prints as "Cable to
      // buy unavailable" (`/print`). Same shape as the rounded-away sentence below and the same
      // decision: a warning, so the plant stays savable, in words that say what it cannot do.
      if (pulled !== null && routeOverflowsM(pulled)) {
        const bundles = span.bundles === undefined ? 1 : span.bundles;
        warnings.push('span "' + span.id + '" runs ' + bundles + ' cable(s) over ' + showValue(span.lengthM) +
          ' m, so its route is beyond what the bill of materials can price: the product overflows to ' +
          'Infinity, and a purchase order cannot carry it - a plant is saved with a positive length, ' +
          'but this one cannot be bought until the span measures a route a double can hold: correct the ' +
          'length or the bundles count, or delete the span');
      } else if (pulled !== null && routeRoundsAwayM(pulled)) {
        const measured = span.bundles === undefined || span.bundles === 1
          ? 'measures ' + showValue(pulled) + ' m'
          : 'runs ' + span.bundles + ' cables over ' + showValue(span.lengthM) + ' m, so it pulls ' + showValue(pulled) + ' m';
        warnings.push('span "' + span.id + '" ' + measured + ', which rounds to 0.00 m - a span this ' +
          'short is saved, because a plant is often mid-draw, but the bill of materials and the printed ' +
          'plan quote a route at 2 decimal places and refuse one that rounds away, so this plant cannot ' +
          'be bought until the span measures at least 0.01 m: measure the route, or delete the span');
      }
    }
    if (span.lengthM > 20000) warnings.push('span "' + span.id + '" is over 20 km - is the length in metres?');
    if (!isSpanCount(span.splices)) {
      errors.push('span "' + span.id + '" has an invalid splices count ' + showValue(span.splices));
    }
    if (!isSpanCount(span.closures)) {
      errors.push('span "' + span.id + '" has an invalid closures count ' + showValue(span.closures));
    }
    // A joint named inside a span buys cable and reaches no verdict - and nothing used to say so.
    //
    // `span.splices` and `span.closures` are the bill of materials' reserve, and only that:
    // `cableToBuy` prices 30 m a splice and 20 m a closure, and `length.billOfMaterials` passes
    // exactly this field in. The optical budget reads the other evidence - one splice per closure
    // *node* on the path (SPEC 3) and a row in the splice sheet only at a node - so a 10 km span
    // declaring `splices: 5, closures: 2` bought 190 m of cable (10300 x 1.03 + 5 x 30 + 2 x 20 =
    // 10490) while its ODN was 2.8 dB, the same figure with the counts removed. Two derived answers
    // reading one plant's joints from different evidence is the thing the tree rule exists to
    // prevent, and the plant said nothing about it on any surface.
    //
    // Reported, not refused and not charged. A joint inside a span is a real thing to draw, so
    // refusing it would delete a legitimate way to say "there is a box here"; and whether a declared
    // count is a loss event is a model decision SPEC 3 does not make, so charging it here would move
    // every verdict on every plant that uses the field. The conservative half - the shape gh#280 used
    // for the ladder ceiling - is one sentence naming the span, the figures, what is and is not
    // priced, and the model that does charge it.
    const declaredSplices = spanJointCount(span, 'splices');
    const declaredClosures = spanJointCount(span, 'closures');
    if (declaredSplices || declaredClosures) {
      const joints = [];
      if (declaredSplices) joints.push(jointPhrase(declaredSplices, 'splice'));
      if (declaredClosures) joints.push(jointPhrase(declaredClosures, 'closure'));
      // The rates are named as the bill of materials' own defaults, not as this plant's purchase
      // order: `validate` has no BOM options in hand, and `/bom` may be called with its own.
      warnings.push('span "' + span.id + '" declares ' + joints.join(' and ') +
        ' - the bill of materials reserves cable for them (30 m per splice and 20 m per closure by ' +
        'default), but the optical budget charges a splice only for a closure node on the path and ' +
        'the splice sheet has a row only at a node, so the cable is bought and their loss is in no ' +
        'verdict: draw the joint as a closure node, or drop the count');
    }
    const bundlesFault = bundlesCountProblem(span);
    if (bundlesFault) errors.push(bundlesFault);
    // The run-table counts were the last two span fields with no rule at all (gh#1112): text, a
    // fraction and a negative were stored by `/ops` and answered clean by this gate, and the field
    // they land in is a count every reader treats as one.
    for (const feedsField of ['feedsOnts', 'feedsSplitters']) {
      const feedsFault = feedsCountProblem(span, feedsField);
      if (feedsFault) errors.push(feedsFault);
    }
    // A purpose outside the vocabulary is reported, not refused: it is read by the splice sheet and
    // the run table by exact string, so a typo is not a label nobody reads - it is a span both
    // surfaces silently treat as an unlabelled one.
    const purposeFault = purposeProblem(span);
    if (purposeFault) warnings.push(purposeFault);
    // Drop cable is the last leg: one cable, at most `DROP_CABLE_MAX_M` (SPEC 5). The design path
    // has held a span to that since gh#127 - `cableForSpan` sends a long span to the ladder's
    // 12-fibre floor and `dropClassRefusals` refuses a candidate built otherwise - but a cable
    // picked by hand never passes through the chooser, and the write gate had no such check: a
    // 1 km span of `g657a2-drop-1` validated clean and `/bom` bought 1,600 m of flat drop (gh#456).
    // A warning, not an error: a long rural drop is a real thing to draw, and the shape is priced,
    // not unbuildable - the same half-measure the declared-splices sentence takes. Bundles alone are
    // deliberately not the fault here: two 1-fibre drops sharing one route are two drops, which is
    // what `bundles` means, not one span bundled out of drop cable.
    if (span.cable && registry.has('cable', span.cable) &&
        isNum(span.lengthM) && span.lengthM > DROP_CABLE_MAX_M) {
      const cable = registry.get('cable', span.cable);
      if (cableClass.isDropCable(cable)) {
        warnings.push('span "' + span.id + '" is ' + span.lengthM + ' m of ' + cable.model + ', a ' +
          cable.fiberCount + '-fibre drop cable - drop cable is the last leg, one cable at most ' +
          DROP_CABLE_MAX_M + ' m, so the bill of materials prices this run on a product that is not ' +
          'pulled that far; use a distribution cable of 12 fibres or more');
      }
    }
    const reserve = reserveProblem(span);
    if (reserve) errors.push(reserve);
    // A strand list is a list, or it is absent (a cable drawn with nothing assigned, which is spare
    // capacity, not zero capacity). Every reader walks it as one: the strand ledger counts its
    // length into `used`, the splice schedule addresses each entry, and a design's `runs[].strands`
    // is `.length`. A value that is not a list is not "no strands" - `"1,2"` read as zero in the
    // tab and as three in a run - so it is refused by name, like splices, closures and bundles.
    // `PUT` stored it raw and validated clean; `/ops` coerced it to `[]`, a 200 that dropped the
    // field. An entry that is not a strand number is the ledger's own sentence, further down.
    const strandsFault = strandsListProblem(span);
    if (strandsFault) errors.push(strandsFault);
    // A span's drawn route is geometry, and both readers project every point of it: the canvas
    // (web/scene.js) and the printed plan (planSvg in server/index.js). PUT stored the body raw and
    // /ops kept any array, so a route holding null - or a latitude of 91 - passed the gate and
    // GET /print/project/:id answered 500 ("Cannot read properties of null (reading 'lon')").
    // A route is optional drawing, not a term in any loss or price, so the rule is the readers':
    // present-but-wrong is refused by span and point index, absent stays absent, and the list rule
    // is the one strands above is held to.
    if (span.route !== undefined && span.route !== null) {
      if (!Array.isArray(span.route)) {
        errors.push('span "' + span.id + '" has an invalid route "' + quotedValue(span.route) +
          '" - route is the drawn geometry, a list of { lat, lon } points, and a value that is not a ' +
          'list is refused rather than read as a line the readers draw straight');
      } else {
        for (let point = 0; point < span.route.length; point++) {
          const at = span.route[point];
          if (geo.isCoordinate(at)) continue;
          // gh#895, the drawn-route form's rule (`engine/length.js`) one surface over: a point placed
          // under `lng` or `latitude` is a coordinate one key from where the readers look, not a point
          // with no axis - and `lng` is the key every map library but GeoJSON writes. The alias
          // sentence names the key the caller wrote; a point that really is short an axis keeps the
          // shape sentence below, which no suggestion improves.
          const where = 'span "' + span.id + '" route point ' + point;
          errors.push(designFields.latitudeAliasProblem(at, where) ||
            designFields.longitudeAliasProblem(at, where) ||
            (where + ' is not a { lat, lon } coordinate - the canvas and the printed plan project ' +
              'every point of the route, so a point they cannot place is refused rather than drawn ' +
              'as a straight line'));
          break;
        }
      }
    }
  }

  // Nothing planted means nothing to derive: an empty plant is valid (see the root rule above), and
  // the passes below are about the root - `capacity()` refuses to report ports for a plant with no
  // root, which is the right answer for a signal page and the wrong one to save as an error on a
  // project somebody has only named.
  if (!errors.length && nodes.length) {
    // Connectivity and cycles, from the OLT outward. One index for this pass: the tree walk, the
    // per-ONT drop check and the per-box splice count below all read the same shape.
    const shape = plantIndex(plant);
    const adj = shape.adjacency;
    const seen = new Set();
    // Who reached a node first, walking out from the root: an edge whose far end names this node as
    // its parent is a span *beyond* it. `trace` finds the same path one customer at a time; this map
    // is what lets the customer-is-a-leaf rule below tell a child from the span that fed the node.
    const parentOf = new Map();
    let stack = roots.map(function (n) { return n.id; });
    while (stack.length) {
      const id = stack.pop();
      if (seen.has(id)) continue;
      seen.add(id);
      for (const edge of adj.get(id) || []) {
        if (!seen.has(edge.to) && !parentOf.has(edge.to)) parentOf.set(edge.to, id);
        stack.push(edge.to);
      }
    }
    for (const node of nodes) {
      if (!seen.has(node.id)) warnings.push('node "' + node.id + '" is not connected to ' + rootNoun(roots[0]));
    }
    // A cycle is named by the span that closes it, because the count that used to stand here could
    // not see one an isolated node cancelled (see `spansClosingCycles`). One sentence, one span.
    spansClosingCycles(nodes, spans).forEach(function (span) {
      warnings.push(cycleClosingProblem(span, spans));
    });

    // An active plant is one optic pair at each customer, and the pair has to work: the rate both
    // ends run at and the window each receiver sits on. `budget.pointToPoint` has always refused a
    // mismatch per ONT - one `error` row per customer, inside a 200 - while this gate answered
    // `errors: []` for the same plant, so it saved, priced a cable BOM and printed a plan for a
    // circuit that cannot light. It is the PON-type rule above one field over: #1012 is the *type*
    // pair, this is the *optics* pair, and gh#335 is the same drift one kind over. The sentences are
    // `engine/optic-pair.ts`'s, the ones the budget throws, so the gate cannot accept a pair the
    // budget then refuses - and an error rather than a warning, for the reason #1012's rule is one:
    // a warning would leave a saveable plant whose printed plan looks reviewed.
    const headEndOptic = roots[0].type === 'headend' && roots[0].model &&
      registry.has('transceiver', roots[0].model) ? registry.get('transceiver', roots[0].model) : null;

    // ---- every span carries a window this plant is budgeted at -----------------
    // The budget refuses a cable that publishes no attenuation at the window it prices
    // (`budget.attenuationProblem`, the sentence `cableAttenuation` throws), and this gate answered
    // `errors: []` for the same plant: a G.654.E span - a legitimate catalogue row, and the right cable
    // for a 1550 nm long-haul - validated clean, saved, bought cable and printed a plan in which the one
    // number the plan exists to compute was missing, and only `/budget` said why (gh#1023). It is
    // #1012's rule one field over: the gate must not accept a plant the budget then refuses.
    //
    // An error, for #1012's reason: a warning would leave a saveable plant whose printed plan looks
    // reviewed, and this one cannot be priced *at all*. Scoped to spans that are on the plant - a cable
    // drawn beside the root carries no window yet, keeps its "not connected" warning above, and does not
    // refuse a drawing that is still in progress.
    const plantWindows = plantBudgetWindows(roots[0], headEndOptic);
    if (plantWindows.length) {
      for (const span of spans) {
        if (!span.cable || !registry.has('cable', span.cable)) continue; // the span rule above names it
        if (!seen.has(span.from) || !seen.has(span.to)) continue;
        const cable = registry.get('cable', span.cable);
        for (const nm of plantWindows) {
          const problem = budget.attenuationProblem(cable, nm);
          if (!problem) continue;
          errors.push('span "' + span.id + '": ' + problem + ' - ' +
            plantWindowClause(roots[0], plantWindows) + ', so this span cannot be priced and the plant ' +
            'cannot be built: use a cable that publishes ' + windowList(plantWindows) +
            ' nm, or remove the span');
          break; // one span, one sentence
        }
      }
    }

    for (const node of nodes) {
      if (node.type !== 'ont') continue;
      // An ONT that is not connected yet is a design in progress, not a contradiction: it already
      // gets the "not connected" warning above, and refusing the save would lose the rest of the
      // drawing. It is the *budget* that fails loudly for it, on the signal page.
      if (!seen.has(node.id)) continue;
      // A customer is a leaf. An ONT with a span leaving it is a chain, and a chain is where the
      // ninth customer on a 1:8 spends one port and budgets `ok` (gh#308) - refused by name here
      // rather than left to `capacity()` to under-count.
      const beyond = (adj.get(node.id) || []).filter(function (edge) {
        return parentOf.get(edge.to) === node.id;
      });
      if (beyond.length) errors.push(customerNotLeafProblem(node, beyond));
      // Per customer, not per plant: two customers can fail for two different reasons, and one
      // sentence with a count would hide the second fault behind the first. A model the catalogue
      // does not hold as a transceiver is left to the kind rule above, which names it already.
      if (headEndOptic && node.model && registry.has('transceiver', node.model)) {
        const pairFault = opticPair.linkProblem(headEndOptic, registry.get('transceiver', node.model));
        if (pairFault) {
          errors.push('ont "' + node.id + '" has model "' + node.model + '", paired with the head end ' +
            'optic "' + headEndOptic.model + '" (node "' + roots[0].id + '"): ' + pairFault +
            ' - an active plant is one optic pair, so the customer optic runs at the head end rate and ' +
            'hears the window it launches on');
        }
      }
      try {
        const path = traceIndexed(shape, node.id);
        const last = path.spans[path.spans.length - 1];
        const label = node.name || node.id;
        // The 500 m figure is the PON's own - `pon.maxDropM`, "the longest run from a splitter site to a
        // house" (docs/API.md) - and an active plant has neither a splitter nor a drop. Its customer end
        // is a site the head end is cabled to, so a multi-kilometre run is a normal circuit. The note was
        // pushed for every `ont` whatever the root was, so a 1 520 m BiDi circuit validated with
        // 'drop to "Customer 1" is 1520 m - check the run' - on the printed plan, in PON language for a
        // plant that holds no PON element, and calling a route inside its optic's reach one to "check"
        // (gh#1035). Reach is `budget.pointToPoint`'s verdict and already refuses a route past `reachM`
        // by name, so an active plant loses nothing by dropping the sentence.
        if (roots[0].type === 'olt' && last && last.lengthM > 500) {
          warnings.push('drop to "' + label + '" is ' + last.lengthM + ' m - check the run');
        }
      } catch (err) {
        errors.push('ont "' + node.id + '": ' + err.message);
      }
    }

    const cap = capacity(plant, registry);
    cap.problems.forEach(function (p) { errors.push(p); });

    // Strand overbooking is the same contradiction as an overbooked splitter site: a span that lists
    // a strand its cable does not carry is a drum somebody orders and cannot splice (SPEC section 6),
    // not a red number in one tab. The ledger's row now carries that fault for a value as well as for
    // a count - `[99]` on a 12-fibre cable is one entry and still no strand - and its own sentence is
    // reused here (it names the span, the value and the cable), so the gate and the tab cannot
    // disagree about what is overbooked. Reading `row.error` rather than `row.overbooked` is the
    // whole gate: the row sets the flag from the same two faults that build the sentence.
    const ledger = strandLedger(plant, registry);
    ledger.rows.forEach(function (row) {
      if (row.error) errors.push(row.error);
    });

    listOf(plant, 'nodes').forEach(function (node) {
      if (node.type !== 'closure' || !node.model || !registry.has('closure', node.model)) return;
      const closure = registry.get('closure', node.model);
      // A span is one route, not always one cable: `bundles` cables enter the box, which is what its
      // `ports` counts (docs/PARTS.md). Counting spans read a `2 x 12` feeder as a single cable, so
      // six cables into a four-port handhole passed silent while the warning's own sentence said
      // "cables". `validate` only reaches here when every span's bundles count already passed the
      // gate above, so the value is a positive whole number.
      const touching = spans.reduce(function (n, s) {
        if (s.from !== node.id && s.to !== node.id) return n;
        return n + (s.bundles === undefined ? 1 : s.bundles);
      }, 0);
      if (closure.ports && touching > closure.ports) {
        warnings.push('closure "' + (node.name || node.id) + '" has ' + touching + ' cables into ' + closure.ports + ' ports');
      }
      // The other limit a box has, and the one a plant could be saved with silently: cables fit the
      // ports and the box still holds fewer splices than the strands passing through it. The budget
      // row has carried this sentence as `notes` since the capacity fix, but `notes` reaches no save
      // gate and no printed page - so a 48-fibre cable dragged through a 12-splice handhole was
      // named on a signal page and nowhere a crew reads it. Same sentence, same count.
      const overload = closureSpliceOverload(plant, node, registry, shape);
      if (overload) warnings.push(overload.text);
    });
  }

  return { ok: errors.length === 0, errors: errors, warnings: warnings };
}

/**
 * Every span's measured length, in metres - and only the spans that carry a length.
 *
 * One definition, two callers: `stats` and `project.summary` answer the same question about the same
 * plant, and they used to answer it with two rules. `GET /api/projects/:id` carries both under
 * `derived`, and `summary` tested the length for truthiness, so a project file whose span carried
 * `"lengthM": "100"` - a hand edit, or a tool that stringified the number - was summed by JavaScript's
 * `+`, which concatenates a string: two 100 m spans answered **100100 m** in `derived.summary.routeM`
 * while `derived.stats.routeM` beside it answered 0 and `derived.errors` named both spans
 * ("has no measured length"). `Infinity` read
 * the same way in the other direction, and a non-finite sum is not a route either.
 *
 * A length that is not a number is not a length, and the plant already says so: this is the rule
 * `validate` refuses with, so the counts agree with the refusal instead of inventing metres beside it.
 * A `null` among the spans is skipped here too - `validate` names that entry, and the summary is
 * built for the same project, so it must not dereference it.
 */
function routeLengthM(plant) {
  const spans = (plant && Array.isArray(plant.spans)) ? plant.spans : [];
  return spans.reduce(function (n, s) { return n + (isEntry(s) && isNum(s.lengthM) ? s.lengthM : 0); }, 0);
}

function stats(plant, registry) {
  const spans = listOf(plant, 'spans');
  const routeM = routeLengthM(plant);
  return {
    nodes: listOf(plant, 'nodes').length,
    spans: spans.length,
    onts: listOf(plant, 'nodes').filter(function (n) { return isEntry(n) && n.type === 'ont'; }).length,
    splitters: listOf(plant, 'nodes').filter(function (n) { return isEntry(n) && n.type === 'splitter'; }).length,
    closures: listOf(plant, 'nodes').filter(function (n) { return isEntry(n) && n.type === 'closure'; }).length,
    routeM: Math.round(routeM * 10) / 10,
    routeKm: Math.round((routeM / 1000) * 1000) / 1000,
    capacity: capacity(plant, registry),
    strands: strandLedger(plant, registry)
  };
}


/**
 * The tube geometry of the cable a strand is in, as `fiber.addressFor`'s options.
 *
 * TIA-598 numbers a strand by its tube and its position inside it, and how many fibres a tube holds is a
 * property of the cable - a 12-per-tube loose tube and a 24-per-tube ribbon are different trays. Every
 * cable part publishes `fibersPerTube` and `parts.validate` holds it to 1..24, but the addresses here
 * used to be computed with no options at all, i.e. always twelve: a 24-fibre ribbon's strand 25 printed
 * as `T03-F01` when the tray it is in says `T02-F01`. A splice sheet that names the wrong tube is the
 * one error a crew cannot work around, so the address follows the cable. An unknown model keeps the
 * standard default rather than hiding the strand: the sheet still has to list it.
 */
function tubeOptions(span, registry) {
  if (!span || !span.cable || !registry.has('cable', span.cable)) return undefined;
  const cable = registry.get('cable', span.cable);
  if (!isNum(cable.fibersPerTube)) return undefined;
  return { fibersPerTube: cable.fibersPerTube };
}

/**
 * The splice schedule: for every splice point (a closure or a splitter), the strands arriving on each
 * cable and how each one is terminated.
 *
 * This is what a crew works from on paper, and it is derived from the same `span.strands` the strand
 * ledger and the canvas address.
 *
 * A **closure** is a splice: a strand on two cables is joined to its counterpart (`via: 'splice'`,
 * `splicedTo` naming the span on the other side), and a strand on one cable arrives and leaves on no
 * cable, so it is parked (`splicedTo: []`).
 *
 * A **splitter** is not a splice. The feeder fibre is terminated on the splitter's input, and every
 * fibre below it leaves from an output port; nothing is joined to anything. Reporting the feeder
 * strand as `splicedTo` the distribution cable is the one mistake this sheet exists to prevent - a
 * crew that follows it splices the PON port straight to a customer and bypasses the split. So a
 * splitter's rows carry `via: 'splitter-input'` (the cable nearer the head end) or
 * `via: 'splitter-port'` with a 1-based `port`, never a `splicedTo`. Which cable is the input is a
 * fact about the plant - the one nearer the head end by hop count - not about the order the spans
 * happen to be listed in; a splitter tail wins the tie when the plant is not traceable from a root.
 *
 * Indices that are not positive integers are skipped, so one bad hand-edited project cannot make the
 * print page die.
 */
function spliceTable(plant, registry) {
  const nodes = listOf(plant, 'nodes');
  const spans = listOf(plant, 'spans');
  const idOf = new Map();
  const spanById = new Map();
  spans.forEach(function (span, i) {
    if (!isEntry(span)) return;
    const id = span.id || '#' + i;
    idOf.set(span, id);
    spanById.set(id, span);
  });

  const depth = nodeDepths(plant);
  const points = [];
  let totalStrands = 0;

  for (const node of nodes) {
    if (!isEntry(node) || (node.type !== 'closure' && node.type !== 'splitter')) continue;
    const local = spans.filter(function (s) { return isEntry(s) && (s.from === node.id || s.to === node.id); });
    if (!local.length) continue;

    if (node.type === 'splitter') {
      const point = splitterPoint(node, local, idOf, depth, registry);
      if (!point.rows.length) continue;
      totalStrands += point.rows.length;
      points.push(point);
      continue;
    }

    const byStrand = new Map();
    for (const span of local) {
      for (const index of carriedStrands(span, registry)) {
        const list = byStrand.get(index) || [];
        list.push(idOf.get(span));
        byStrand.set(index, list);
      }
    }
    if (!byStrand.size) continue;

    const rows = [];
    Array.from(byStrand.keys()).sort(function (a, b) { return a - b; }).forEach(function (index) {
      const carriers = byStrand.get(index).slice().sort();
      carriers.forEach(function (spanId) {
        const span = spanById.get(spanId);
        const others = carriers.filter(function (id) { return id !== spanId; });
        // Each row is the strand *in its own cable*: two cables of different tube sizes splice the same
        // strand index under two different addresses, which is exactly what the crew reads off the trays.
        // On a bundled span the index is continuous across the bundle but a tray is not, so the row also
        // names the cable it is in and a cable-qualified `label` (`C02/T01-F06`); without it strand 18
        // of a `2 x 12` span printed `T02-F06`, a tube neither cable has (gh#95).
        const cap = spanFibreCapacity(span, registry);
        const at = fiber.bundleAddressFor(index, cap.fiberCount, cap.bundles, tubeOptions(span, registry));
        rows.push({
          span: spanId,
          strand: index,
          cable: at.cable,
          strandInCable: at.strandInCable,
          address: at.address.label,
          label: at.label,
          colour: at.address.fiberColor.name,
          hex: at.address.fiberColor.hex,
          // The base colour alone names a fibre twice once a position repeats: 13-24 are the same
          // twelve with a black tracer, 25-36 with a double one. The sheet carries the marking as a
          // field and the marked name as the string a plan prints. `colour` stays the base name for
          // every caller that already reads it (the swatch is that colour).
          marking: at.address.fiberColor.marking || null,
          colourLabel: at.address.fiberColor.label || at.address.fiberColor.name,
          via: others.length ? 'splice' : 'parked',
          port: null,
          splicedTo: others
        });
      });
    });
    totalStrands += rows.length;
    points.push({
      node: node.id,
      name: node.name || node.id,
      type: node.type,
      model: node.model || null,
      ratio: null,
      termination: null,
      spans: local.map(function (s) { return idOf.get(s); }),
      rows: rows
    });
  }

  return { points: points, totalStrands: totalStrands };
}

/**
 * Hop count from the head end, for every node it can reach.
 *
 * A splitter's input is the cable on the head-end side. `nodeDepths` answers that with the plant's
 * own topology; an empty map (no single root yet) leaves the caller to fall back on a splitter tail.
 */
function nodeDepths(plant) {
  const depth = new Map();
  const roots = rootNodes(plant);
  if (roots.length !== 1) return depth;
  const adj = adjacency(plant);
  depth.set(roots[0].id, 0);
  const queue = [roots[0].id];
  while (queue.length) {
    const id = queue.shift();
    for (const edge of adj.get(id) || []) {
      if (depth.has(edge.to)) continue;
      depth.set(edge.to, depth.get(id) + 1);
      queue.push(edge.to);
    }
  }
  return depth;
}

/**
 * Order the cables at a splitter: the input first, then the outputs, deterministically.
 *
 * The input is the cable on the head-end side - the smallest hop count. Only a plant with no single
 * root (so no hop counts at all), or two cables equally far from it, falls back on "a splitter
 * tail is the input", then on the span id. Which of those two tests runs first is the whole rule:
 * a tail also leads *away* from a splitter, into the next site of a cascade (gh#303).
 */
function orderSplitterCables(node, local, idOf, depth) {
  function farDepth(span) {
    const other = span.from === node.id ? span.to : span.from;
    return depth.has(other) ? depth.get(other) : null;
  }
  return local.slice().sort(function (a, b) {
    const da = farDepth(a);
    const db = farDepth(b);
    // A cable with no depth is not on the traced tree: it sorts after any cable that is.
    if ((da === null) !== (db === null)) return da === null ? 1 : -1;
    // While the plant is traceable, the hop count decides: the cable nearer the head end is the
    // input. This ran *after* the splitter-tail rule until gh#303, so at the upstream splitter of a
    // cascade the 1 m tail leading *away* to the next site was called the input and the feeder from
    // the OLT was given output port 1 - a sheet that asks a crew to terminate the PON feeder on an
    // output port and drive the downstream chip from the input.
    if (da !== null && da !== db) return da - db;
    // No hop count to sort by (the plant has no single root), or the two cables are equally far from
    // it: a splitter tail into the splitter is the input by definition (it is 1 m of fibre into the
    // box), then the id keeps the order deterministic.
    const ta = a.purpose === 'splitter-tail' ? 0 : 1;
    const tb = b.purpose === 'splitter-tail' ? 0 : 1;
    if (ta !== tb) return ta - tb;
    const ia = String(idOf.get(a));
    const ib = String(idOf.get(b));
    return ia < ib ? -1 : ia > ib ? 1 : 0;
  });
}

/**
 * One splitter's sheet: its input fibre, then one row per fibre it terminates on an output port.
 *
 * A port is a physical output, so the number of them is the **part's `ratio`**, not the number of
 * strands a cable happens to list. The counter used to be `++port` on every listed output strand, so
 * a 1:8 cassette with a stocked 12-fibre distribution cable off it (eight customers lit, four fibres
 * spare) printed `splitter port P9` to `P12` - ports an eight-way device does not have, on the sheet a
 * crew opens the box with. `capacity` was already right about the same plant: it counts an output per
 * ONT below the splitter, not per listed strand ("a strand merely listed on a cable with no ONT
 * behind it is spare, not an output in use, and costs nothing"), and reports `portsUsed: 8`.
 *
 * So the first `ratio` output strands take the ports - which for a coherent plant are the lit ones,
 * in sheet order - and the rest are **parked**: a spare fibre that arrives on the cable and is
 * terminated on nothing at this node, which is what the sheet has always said for a strand that
 * leaves on no cable. A splitter whose model the catalogue does not have keeps the old numbering,
 * because a missing ratio stays missing (`validate` refuses the model by name).
 *
 * The input has the same shape and needed the same fix (gh#1049). `via` was read off the *cable* -
 * `isInput = span === ordered[0]` - so every strand assigned on the input cable was `splitter-input`:
 * the sheet said a `g652d-loose-12` feeder with strands `[1..12]` assigned terminates twelve feeder
 * fibres on one input port, and a crew following it splices eleven fibres the design holds spare for
 * the next circuit. GLOSSARY states the rule the device has: "**the feeder fibre** terminates on the
 * splitter", and at a splitter "`parked` is a fibre on the cable that terminates on nothing there"
 * (gh#786). So exactly one row on the input cable is the input - the lowest assigned fibre, the same
 * fibre order the ports are numbered in (gh#791) - and the rest of that cable's assigned strands are
 * parked. Reading it off the cable was invisible on a one-strand feeder (every fixture in
 * `test/splitter-sheet-input.test.js`, and every auto-designed PON, whose site is reached by a 1 m
 * one-strand tail), which is why it survived.
 */
function splitterPoint(node, local, idOf, depth, registry) {
  const part = node.model && registry.has('splitter', node.model) ? registry.get('splitter', node.model) : null;
  const ordered = orderSplitterCables(node, local, idOf, depth);
  const rows = [];
  let port = 0;
  // The device's own output count. `null` when the part is absent or publishes no whole ratio, and
  // then nothing is capped - inventing a limit for a part that states none is the one answer the
  // missing-figure rule refuses.
  const portLimit = part && Number.isInteger(part.ratio) && part.ratio > 0 ? part.ratio : null;

  // The device's one input, once it has been found: the first assigned fibre of the input cable, in
  // fibre order. `carriedStrands` sorts, so "first" is the lowest number and not the order the JSON
  // array lists.
  let inputTaken = false;

  for (const span of ordered) {
    const isInput = span === ordered[0];
    const cap = spanFibreCapacity(span, registry);
    for (const index of carriedStrands(span, registry)) {
      // Same row shape as a closure: the cable the strand is in, then the tray inside that cable.
      const at = fiber.bundleAddressFor(index, cap.fiberCount, cap.bundles, tubeOptions(span, registry));
      // A splitter has one input port, so the input cable's first assigned fibre is the feeder fibre
      // and the rest travel as spares through the site (gh#1049).
      const isInputStrand = isInput && !inputTaken;
      if (isInputStrand) inputTaken = true;
      // Past the device's last output there is no port to name: the fibre is spare at this node.
      const beyondPorts = !isInput && portLimit !== null && port >= portLimit;
      if (!isInput && !beyondPorts) port += 1;
      rows.push({
        span: idOf.get(span),
        strand: index,
        cable: at.cable,
        strandInCable: at.strandInCable,
        address: at.address.label,
        label: at.label,
        colour: at.address.fiberColor.name,
        hex: at.address.fiberColor.hex,
        marking: at.address.fiberColor.marking || null,
        colourLabel: at.address.fiberColor.label || at.address.fiberColor.name,
        via: isInputStrand ? 'splitter-input' : isInput || beyondPorts ? 'parked' : 'splitter-port',
        port: isInputStrand || isInput || beyondPorts ? null : port,
        splicedTo: []
      });
    }
  }

  return {
    node: node.id,
    name: node.name || node.id,
    type: node.type,
    model: node.model || null,
    ratio: part ? part.ratio : null,
    termination: part ? (part.termination || 'spliced') : null,
    spans: ordered.map(function (s) { return idOf.get(s); }),
    rows: rows
  };
}

module.exports = {
  NODE_TYPES: NODE_TYPES,
  NODE_FIELDS: NODE_FIELDS,
  SPAN_FIELDS: SPAN_FIELDS,
  isEntry: isEntry,
  listOf: listOf,
  trace: trace,
  designForOnt: designForOnt,
  allOntBudgets: allOntBudgets,
  budgetRow: budgetRow,
  strandLedger: strandLedger,
  spliceTable: spliceTable,
  capacity: capacity,
  validate: validate,
  nameProblem: nameProblem,
  blankProjectNameProblem: blankProjectNameProblem,
  listShapeProblems: listShapeProblems,
  entryShapeProblems: entryShapeProblems,
  isSpanCount: isSpanCount,
  isFeedsCount: isFeedsCount,
  feedsCountProblem: feedsCountProblem,
  isBundleCount: isBundleCount,
  isReserveM: isReserveM,
  reserveProblem: reserveProblem,
  measuredLengthProblem: measuredLengthProblem,
  routeRoundsAwayM: routeRoundsAwayM,
  routeOverflowsM: routeOverflowsM,
  SPAN_PURPOSES: SPAN_PURPOSES,
  purposeProblem: purposeProblem,
  showValue: showValue,
  unknownNodeProblem: unknownNodeProblem,
  unknownSpanProblem: unknownSpanProblem,
  idProblem: idProblem,
  routeLengthM: routeLengthM,
  // The joint a box makes, so a design can choose a closure that holds it (engine/design.js).
  splicesAtClosure: splicesAtClosure,
  stats: stats
};
