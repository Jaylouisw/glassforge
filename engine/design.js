'use strict';
/**
 * Topology synthesis: a list of addresses and a head-end in, a designed plant out.
 *
 * Three topologies, built from the same demand, then scored against each other:
 *
 *   pon                head-end ── feeder tree ── splitters ── distribution tree ── ONTs
 *   active-tree        head-end ── one cable tree with closures ── ONTs on dedicated fibres
 *   active-home-run    head-end ── one dedicated cable per ONT
 *
 * **Every build is a tree over a routing provider**, and there are two providers:
 *
 *   euclid   minimum spanning tree over straight-line distances x `routeFactor` (default 1.2)
 *   street   union of shortest paths over an imported street/duct graph (`engine/street.js`)
 *
 * Supplying `opts.network` switches the provider, and every response says which one measured the
 * runs (`routeMethod`, and per run in `runs[]`). With a street graph the geometry is carried on the
 * span as `route`, so a drawing follows the streets and the BOM follows the drawing.
 *
 * Each candidate is a real plant: it goes through `network.validate`, every ONT on it gets its own
 * budget, and a candidate that fails either is reported with the reason and its numbers rather than
 * dropped from the comparison. The winner is the cheapest feasible candidate by fibre-metres (or by
 * money, when a cost model is supplied), with cable metres, splices, closures and optic speed as
 * tie-breaks.
 *
 * Nothing here is random. Centres, tie-breaks and iteration order are all in index order, so the same
 * demand and options always produce the same design - which is what makes the tests worth having and
 * a re-run comparable.
 */

const geo = require('./geo');
const network = require('./network');
const demandModule = require('./demand');
const designFields = require('./design-fields');
const partsModule = require('./parts');
const cableClass = require('./cable-class');
const lengthModule = require('./length');
const street = require('./street');
const budgetModule = require('./budget');
// How many strands an optic pair crosses: one for a single-fibre (BiDi) pair, two for duplex. The
// link planner and this module must not disagree - a BiDi circuit is one fibre, and buying two-fibre
// cable for it is a purchase order the crew cannot justify. The rule is `engine/optic-strands.ts`'s.
const opticStrands = require('./optic-strands');

const DEFAULT_LADDER = [
  'g652d-loose-144', 'g652d-loose-96', 'g652d-loose-48', 'g652d-loose-24', 'g652d-loose-12',
  'g657a2-drop-2', 'g657a2-drop-1'
];

const DEFAULTS = {
  technology: 'auto',
  routeFactor: 1.2,
  marginDb: 3,
  network: null,
  maxSnapM: street.DEFAULT_MAX_SNAP_M,
  joinToleranceM: street.DEFAULT_JOIN_M,
  pon: {
    ratios: [8, 16, 32],
    olt: 'gpon-c-plus-8',
    ont: 'gpon-ont-4ge',
    maxDropM: 500
  },
  active: {
    headEndOptic: 'sfp-plus-10g-lr-10km',
    cpeOptic: 'sfp-plus-10g-lr-10km',
    optics: [
      { headEndOptic: 'sfp-1g-lx-10km', cpeOptic: 'sfp-1g-lx-10km' },
      { headEndOptic: 'sfp-plus-10g-lr-10km', cpeOptic: 'sfp-plus-10g-lr-10km' },
      { headEndOptic: 'sfp-plus-10g-er-40km', cpeOptic: 'sfp-plus-10g-er-40km' }
    ]
  },
  ladder: DEFAULT_LADDER,
  overlengthPct: 3,
  kmeansIterations: 8
};

function isNum(v) { return typeof v === 'number' && isFinite(v); }
/**
 * A figure rounded to the places it is reported at - or, when scaling it for that rounding would
 * overflow the double, the figure as it arrived.
 *
 * `1e308 * 100` is Infinity, and `JSON.stringify` writes Infinity as `null`: a caller's finite price
 * multiplied by the drums a design buys (8e306 for `1e304`/m over an 800 m drum) came back as
 * `metrics.cost: null` under `objective: "cost"`, and the rationale beside it read `costs Infinity
 * against Infinity`. `engine/budget.js` and `engine/length.js` already carry this guard for the same
 * measured defect; a figure this large is already whole at one decimal, so it is handed back rather
 * than destroyed by the scaling. A term that really overflowed is refused where the money model is
 * priced (`synthesise`).
 */
function round(n, places) {
  const f = Math.pow(10, places === undefined ? 1 : places);
  const scaled = n * f;
  if (!isFinite(scaled)) return n;
  return Math.round(scaled) / f;
}
function cmpIds(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

/**
 * Order two points by where they are, never by what they are called.
 *
 * A node id is the caller's row number (`demand.prepare` numbers rows d1, d2, ...), so a tie broken on
 * id is a tie broken on the order of the CSV: the same estate re-sorted designed differently. Latitude
 * then longitude is a fact about the estate, and two points at one coordinate are the same point.
 */
function cmpCoords(a, b) {
  if (a.lat !== b.lat) return a.lat < b.lat ? -1 : 1;
  if (a.lon !== b.lon) return a.lon < b.lon ? -1 : 1;
  return 0;
}

/**
 * The order the demand is clustered in: outwards from the head end, then clockwise from due west.
 *
 * `kmeansPartition` breaks each of its ties by *array position*, not by anything about the estate: the seed is
 * the point nearest the head end with a strict `<` (the first of two equidistant houses wins), a
 * cluster's medoid is the first candidate whose total distance does not beat the incumbent by more
 * than 1e-6, and an assignment tie goes to the lowest centre index. The array is the caller's row
 * order - `demand.prepare` numbers rows d1, d2, ... - so a list sorted by postcode, or the same export
 * reversed, was a different design: on eight houses in four quadrants around the head end the list one
 * way quoted 35,061.6 fibre-metres and the reverse 52,588.8, and on two houses 111 m and 445 m from the
 * head end the reverse put the splitter on the far house and quoted 11,211 instead of 6,407.4.
 *
 * The canonical order is the one a planner writes a PON in: nearest house first, then a clockwise
 * sweep from due west. A row order is not a design input; the head-end position is, and this order
 * depends on nothing else. An estate whose rows already run that way - the common case, a list built
 * by walking the streets out from the exchange - sorts to itself and designs as before: the assertions
 * that were green on `main` stayed green, and the symmetric estate still quotes its 35,061.6 (gh#478).
 *
 * The other three ties used to break on node id and now break on the coordinate (`cmpCoords`): the
 * farthest-first second seed and the capacity overflow inside `kmeansPartition`, and the Kruskal edge sort in
 * `minimumSpanningTree`. An id is a row number too, so a 5x5 grid quoted 8,044.8 one way and 7,523 the
 * other until that change (gh#479).
 */
function radialOrder(points, headEnd, factor) {
  const keyed = points.map(function (p) {
    const dLat = p.lat - headEnd.lat;
    const dLon = (p.lon - headEnd.lon) * Math.cos(headEnd.lat * Math.PI / 180);
    return { point: p, from: distanceM(headEnd, p, factor), angle: Math.atan2(dLat, dLon) };
  });
  keyed.sort(function (a, b) {
    if (a.from !== b.from) return a.from < b.from ? -1 : 1;
    if (a.angle !== b.angle) return a.angle < b.angle ? -1 : 1;
    if (a.point.lat !== b.point.lat) return a.point.lat < b.point.lat ? -1 : 1;
    if (a.point.lon !== b.point.lon) return a.point.lon < b.point.lon ? -1 : 1;
    return 0;
  });
  return keyed.map(function (k) { return k.point; });
}

/**
 * The keys a cost model is read through - the whole block, so the near-miss guard below and the
 * value loop cannot drift apart.
 */
const COSTS_FIELDS = ['cablePerM', 'splice', 'closure', 'splitter'];

/**
 * Validate the caller's cost model, because a money objective is only as good as its price list.
 *
 * The engine used to read `costs.cablePerM[line.model]` and charge 0 for a cable the caller had not
 * priced. That is defaulting a missing figure to zero - the one thing this engine refuses to do with
 * attenuation, and it is worse here: cable is the dominant term of a fibre BOM, so a partial list
 * ranks a design by its splices while the response says `objective: "cost"`. A cable the model leaves
 * unpriced is caught later, per candidate, because only a built design knows which cables it uses;
 * this function catches the shapes and the entries that are wrong on their face.
 */
function costModel(input) {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new TypeError('costs must be an object: { cablePerM: { model: n }, splice, closure, splitter }');
  }
  // Before a value is read, because the key is the cause and `costs.splitter is not priced` is the
  // symptom of a price the caller never spelled. Measured on main at 591aa61, on a 12-house street
  // with every term priced except `splitter`: `costs: { ..., splitters: 40 }` - the plural - answered
  // `costs.closure and costs.splitter are not priced, and a design here builds them`, telling the
  // caller to price a term they *had* priced and never naming the one keystroke that lost it; the
  // same body with `closurs: 120` was reported as `costs.closure` unpriced. A price the caller did
  // state is not an unsaid term, and the refusal has to say so. Every other option block is guarded
  // this way (`pon`, `active`, the leased segment); a price list is a block too.
  designFields.assertKnownFields(input, COSTS_FIELDS, 'the costs block', {
    noun: 'price',
    consequence: 'A price the money objective does not read is a term it charges as zero or refuses ' +
      'as unpriced, so a total it ranks on is short by a figure the caller did state - and a term ' +
      'this design does not build today would be lost in silence the day one does.'
  });
  if (input.cablePerM === undefined) {
    throw new TypeError('costs.cablePerM is required when a cost model is supplied - cable is the term a money objective is mostly made of; omit costs to rank by fibre-metres');
  }
  if (typeof input.cablePerM !== 'object' || input.cablePerM === null || Array.isArray(input.cablePerM)) {
    throw new TypeError('costs.cablePerM must be an object of { cable model: price per metre }');
  }
  const prices = {};
  for (const model of Object.keys(input.cablePerM)) {
    const value = input.cablePerM[model];
    if (!isNum(value) || value < 0) {
      throw new TypeError('costs.cablePerM["' + model + '"] must be a non-negative number, got ' + JSON.stringify(value));
    }
    prices[model] = value;
  }
  const out = { cablePerM: prices };
  for (const key of COSTS_FIELDS.slice(1)) {
    if (input[key] === undefined) continue;
    if (!isNum(input[key]) || input[key] < 0) {
      throw new TypeError('costs.' + key + ' must be a non-negative number, got ' + JSON.stringify(input[key]));
    }
    out[key] = input[key];
  }
  return out;
}

/**
 * A value said back the way the caller sent it, for an option block of the wrong shape.
 *
 * JSON.stringify is what keeps a string a string: `String('16')` prints `16`, which reads as the
 * number the caller meant, so a refusal built on `String` argues with a value that looks right.
 */
function showOption(value) {
  if (value === undefined) return 'undefined';
  try { return JSON.stringify(value); } catch (err) { return String(value); }
}

/**
 * A nested option block that is not an object is refused, because `Object.assign` merges nothing.
 *
 * `pon: 'gpon'` and `active: 'sfp'` were both accepted: the string's character keys landed on a copy
 * of the defaults and the design ran on `DEFAULTS.pon.ratios` / `DEFAULTS.active.optics` - a plant
 * built and ranked from parts the caller never named, answered with a 200 and no note. A block is a
 * set of named options, so anything else is a caller mistake and is refused by name.
 */
function assertOptionBlock(block, name, known) {
  if (block === undefined) return;
  if (typeof block !== 'object' || block === null || Array.isArray(block)) {
    throw new TypeError('the design reads "' + name + '" as an object of ' + known.join(', ') + ' and got ' +
      showOption(block) + '. A block of another shape is refused rather than merged into the defaults, ' +
      'because the design would then design and rank a plant from options the caller did not name.');
  }
  designFields.assertKnownFields(block, known, 'the design\'s "' + name + '" block');
}

/**
 * The PON search's own options: the split ratios to try, the drop limit, the parts.
 *
 * `pon` is merged into `DEFAULTS.pon` with `Object.assign`, so before this guard a value the design
 * could not read was not reported - it was replaced, and the search then ran on the default:
 *
 *   ratios: '16'      a string is iterated *by character*, so the search tried 1:1 and 1:6, found no
 *                     such splitter, and answered "no candidate topology could be built for
 *                     technology \"pon\"" - the estate blamed for a missing pair of brackets.
 *   ratios: '8'       one character, so it designed the 1:8 plant the caller meant. Luck, not a read.
 *   ratios: []        searched nothing and then fell through to the active topologies.
 *   ratios: [8.5]     looked up `plc-1x8.5-sca` and reported it as a missing part.
 *   maxDropM: -5      no house is within -5 m of a splitter, so the clustering gave every house its
 *                     own 1:1 site: 8 splitter sites and 557.9 m of design length on an estate whose
 *                     shared tree is 707.3 m. Fewer metres to buy, so it *won* the ranking.
 *
 * `pon.olt` and `pon.ont` were the two keys left to the registry, and that read was only half a
 * refusal: an *unknown* model named the catalogue, but a model that arrived as an object read
 * `"[object Object]"` from `registry.get` (a 400 blaming a value nobody typed) and one in a list read
 * the model out of the list and reported it missing. Worse, `pon.ont` never reached `registry.get` at
 * all - the object was planted as a node and every candidate came back infeasible, so the endpoint
 * answered **200** with no winner. Both are the shape rule the plant validator now applies, refused
 * here by the field that carries them.
 */
function assertPonOptions(block) {
  assertOptionBlock(block, 'pon', Object.keys(DEFAULTS.pon));
  if (block === undefined) return;
  // A part is named by its model id, a string. An object `{ model }` is how a budget names an end,
  // not how this block names an OLT or an ONT, and a list is not a name at all.
  for (const key of ['olt', 'ont']) {
    const value = block[key];
    if (value === undefined) continue;
    const shape = partsModule.modelShape(value);
    if (!shape) continue;
    throw new TypeError('the design reads "pon.' + key + '" as a part model id, a string, and this is ' +
      shape.clause + ' - ' + partsModule.modelShapeRemedy(shape) + ', not the object or list around it: ' +
      'the block names each part by its id, as in pon: { "olt": "gpon-c-plus-8" }');
  }
  const ratios = block.ratios;
  if (ratios !== undefined) {
    if (!Array.isArray(ratios)) {
      throw new TypeError('the design reads "pon.ratios" as a list of splitter ratios and got ' +
        showOption(ratios) + '. The list is read by iterating it: a string is iterated by character, ' +
        'so "16" would try 1:1 and 1:6, and a bare number is not a list at all. Pass e.g. [8, 16, 32], ' +
        'or omit the field for the default ' + DEFAULTS.pon.ratios.join(', ') + '.');
    }
    if (!ratios.length) {
      throw new TypeError('the design reads "pon.ratios" as at least one splitter ratio and got an empty ' +
        'list. Omitting the field is how the default is taken (' + DEFAULTS.pon.ratios.join(', ') +
        '); an empty list is refused rather than read as that default, because the search it describes ' +
        'buys no splitter at all and the design then falls through to the active topologies.');
    }
    for (let i = 0; i < ratios.length; i++) {
      const ratio = ratios[i];
      if (typeof ratio !== 'number' || !isFinite(ratio) || !Number.isInteger(ratio) || ratio < 2) {
        throw new TypeError('the design reads "pon.ratios" as whole splitter ratios of at least 2 and got ' +
          showOption(ratio) + ' at position ' + i + '. A splitter is 1:N with N a whole number of 2 or ' +
          'more - 1:0 and 1:8.5 are not parts, and this one would be looked up as "plc-1x' +
          String(ratio) + '-sca".');
      }
    }
  }
  designFields.assertNumberField(block, 'maxDropM', 0, 'the design\'s "pon" block', {
    measure: 'a number of metres',
    unusable: 'A drop limit the design cannot read falls back to ' + DEFAULTS.pon.maxDropM +
      ' m, so every house is placed against a reach the caller did not ask for.',
    belowMin: 'A negative drop limit says no house is within reach of its splitter, and the clustering ' +
      'then gives every house its own 1:1 site - a plant of closures and splitters that is cheaper to ' +
      'cable than the shared tree, so it is ranked as the answer.'
  });
}

/** The optic ends a pair is made of, in the order a refusal should name them. */
const OPTIC_ENDS = ['headEndOptic', 'cpeOptic'];

/**
 * An optic the block names once for the whole `active` block, or null when it names none. A present
 * value that is not a model slug is refused here rather than read as absent: `''` is what an empty
 * form field sends, and a present-but-unreadable part is refused rather than replaced by a default
 * optic whose reach and loss budget the design would then use (the rule gh#425 set for a link).
 */
function blockOptic(block, end) {
  const value = block[end];
  if (value === undefined) return null;
  if (typeof value === 'string' && value !== '') return value;
  throw new TypeError('the design reads "active.' + end + '" as a transceiver model name and got ' +
    showOption(value) + '. A present optic this design cannot read is refused rather than replaced by ' +
    'the default "' + DEFAULTS.active[end] + '": the plan would be built from a part the caller did not ' +
    'name, with its own reach and loss budget.');
}

/**
 * The active search's optics, refused when a pair is not a pair.
 *
 * `optics` decides which parts the whole active design is built from, and it was read the same way:
 *
 *   optics: 'sfp-1g-lx-10km'    not a list, so `Array.isArray` failed and the design searched the
 *                               three DEFAULT pairs, then answered with a 10G LR-10KM plant.
 *   optics: []                  the same fallback, one default pair instead of three.
 *   optics: [{}]                each end took the default of its own generation, so the plan was a
 *                               10G LR pair nobody chose.
 *   optics: [{ cpeOptic: 1G }]  paired the caller's 1G CPE with the default 10G head-end optic and
 *                               reported every ONT as "the optics run at different rates" - six rows
 *                               blaming the estate for a field the caller left out.
 *
 * An end may be named once for the whole block (`active: { headEndOptic, optics: [{ cpeOptic }] }`),
 * which is the documented shape, so an entry is only refused when the end is named nowhere: filling it
 * from the *default* is the substitution this guard exists to stop.
 */
function assertActiveOptions(block) {
  assertOptionBlock(block, 'active', Object.keys(DEFAULTS.active));
  if (block === undefined) return;
  const optics = block.optics;
  if (optics === undefined) {
    // No list: a pair named once for the block is the whole search. Both ends named is one pair;
    // neither is the three-pair default; one end alone is half a pair. `Object.assign` used to keep
    // the default list in place and read the block's ends nowhere, so a caller who named ER-40KM was
    // answered a 1G LX-10KM plant - not replaced by a default, never looked at.
    const headEnd = blockOptic(block, 'headEndOptic');
    const cpe = blockOptic(block, 'cpeOptic');
    if (headEnd === null && cpe === null) return;
    if (headEnd !== null && cpe !== null) return;
    const missing = headEnd === null ? 'headEndOptic' : 'cpeOptic';
    const named = headEnd === null ? 'cpeOptic' : 'headEndOptic';
    throw new TypeError('the design reads "active" as one optic pair named once for the block and got only ' +
      '"active.' + named + '". A pair is two optics at two ends, and the other end is not filled from the ' +
      'default ("' + DEFAULTS.active[missing] + '"): the plan would be built from a part nobody chose, with ' +
      'its own reach and loss budget. Name both ends, e.g. ' +
      showOption({ headEndOptic: DEFAULTS.active.headEndOptic, cpeOptic: DEFAULTS.active.cpeOptic }) +
      ', or list the pairs in "active.optics".');
  }
  const defaultPairs = DEFAULTS.active.optics.map(function (pair) {
    return pair.headEndOptic + '/' + pair.cpeOptic;
  }).join(', ');
  if (!Array.isArray(optics)) {
    throw new TypeError('the design reads "active.optics" as a list of { headEndOptic, cpeOptic } pairs ' +
      'and got ' + showOption(optics) + '. A value of another shape is refused rather than replaced: the ' +
      'design would search the default pairs (' + defaultPairs + ') and answer with a plant built from ' +
      'optics the caller never named.');
  }
  if (!optics.length) {
    throw new TypeError('the design reads "active.optics" as at least one optic pair and got an empty list. ' +
      'Omitting the field is how the default is taken (it searches ' + defaultPairs + '); an empty list is ' +
      'refused rather than read as the single default pair, so a caller who meant to narrow the search ' +
      'does not get a design chosen for them.');
  }
  for (let i = 0; i < optics.length; i++) {
    const pair = optics[i];
    if (typeof pair !== 'object' || pair === null || Array.isArray(pair)) {
      throw new TypeError('the design reads "active.optics" as { headEndOptic, cpeOptic } pairs and got ' +
        showOption(pair) + ' at position ' + i + '. Each entry is one optic at each end of the link.');
    }
    for (const end of OPTIC_ENDS) {
      const model = pair[end];
      if (typeof model === 'string' && model !== '') continue;
      const named = block[end];
      if (typeof named === 'string' && named !== '') continue;
      throw new TypeError('the design reads "active.optics" as { headEndOptic, cpeOptic } pairs and the ' +
        'entry at position ' + i + ' names no "' + end + '", and nor does "active.' + end + '". A pair is ' +
        'two optics: an end that is named nowhere is filled from the default "' + DEFAULTS.active[end] +
        '", so the design is built from a part nobody chose and the ONTs then fail as "the optics run at ' +
        'different rates" rather than naming the missing field. Name both ends, e.g. ' +
        showOption({ headEndOptic: 'sfp-1g-lx-10km', cpeOptic: 'sfp-1g-lx-10km' }) + '.');
    }
  }
}

/**
 * Every top-level option the design reads - and the last list that was read without a key guard.
 *
 * The guards inside `options` check the *values* of the knobs they know, and the nested `pon`/`active`
 * blocks refuse a near miss by name; a top-level key one letter or one case off was neither. It is not
 * a setting the design rejects - it is not a key at all, so the default ran and the answer looked
 * complete. Measured on this engine, 12 houses over 0.8 km of diagonal:
 *
 *   { marginDb: 40 }      no candidate is feasible - a 40 dB reserve refuses the estate
 *   { margindb: 40 }      ok: true, the 3 dB default, a winner at 3.56 dB of worst headroom:
 *                         the design the caller's own reserve exists to reject
 *   { overlengthPct: 10 } designM 2088.1 m
 *   { overlengthpct: 10 } designM 1955.2 m - the 3% default, 132.9 m of cable short on a BOM
 *
 * The budget design object, the link design and the cable calculation have refused a near miss by
 * name since #137/#157/#192. This is the same rule at the one entry point whose answer is a plant,
 * a ranking and a purchase order, so it is refused here too rather than skipped.
 */
const DESIGN_OPTION_FIELDS = ['headEnd', 'technology', 'routeFactor', 'marginDb', 'network',
  'maxSnapM', 'joinToleranceM', 'pon', 'active', 'ladder', 'overlengthPct', 'costs',
  'kmeansIterations', 'includeAllPlants'];

/**
 * The `active` block as the search reads it. `Object.assign` merges a block into the defaults, which is
 * right for the ends and wrong for `optics`: the default list of three pairs stayed in place, so a pair
 * the caller named once for the block was built only if it happened to be in that list. Both ends named
 * and no list is one pair, and the shapes are built for it exactly as if it had been listed.
 *
 * `read` is false when the chosen technology never opens this block: an `active` block beside
 * `technology: "pon"` is not a setting, so it is neither narrowed nor refused here.
 */
function activeOptions(input, read) {
  const block = Object.assign({}, DEFAULTS.active, input || {});
  if (!read || !input || input.optics !== undefined) return block;
  if (typeof input.headEndOptic === 'string' && input.headEndOptic !== '' &&
      typeof input.cpeOptic === 'string' && input.cpeOptic !== '') {
    block.optics = [{ headEndOptic: block.headEndOptic, cpeOptic: block.cpeOptic }];
  }
  return block;
}

/**
 * A list with each distinct key kept once, in the order it was first named; the repeats it dropped
 * go into `dropped`.
 *
 * Used on the two option lists that are a set of searches - `pon.ratios` and `active.optics`. A
 * list that names the same 1:8 twice built the same candidate twice: measured on 71e5b41, an eight-house
 * estate with `pon.ratios: [8, 8]` answered 8 candidates where `[8]` answers 7, two rows reading
 * "PON 1:8 with 1 splitter site(s)" with identical metrics. The candidate table is the list a planner
 * picks from, so a design listed twice is a second option that does not exist - and beside
 * `includeAllPlants` the same plant is carried twice in the answer. A value that is not a list is
 * handed back untouched: it is refused by the block's own guard when the block is read, and an
 * unread block is not a setting here.
 */
function distinctBy(list, keyOf, dropped) {
  if (!Array.isArray(list)) return list;
  const seen = new Set();
  const kept = [];
  for (const item of list) {
    const key = keyOf(item);
    if (seen.has(key)) { dropped.push(item); continue; }
    seen.add(key);
    kept.push(item);
  }
  return kept;
}

function options(input, registry) {
  const o = input || {};
  designFields.assertKnownFields(o, DESIGN_OPTION_FIELDS, 'the design', {
    noun: 'option',
    consequence: 'A design option the engine ignores does not narrow or widen anything: the default ' +
      'runs, and every metre, drum and verdict in the answer is computed on a setting the caller did ' +
      'not name, so a near miss is refused rather than skipped.'
  });
  // ...and the guard above cannot see the other half of the same mistake: a key spelled exactly
  // right, one level too high. `pon.maxDropM` and `active.optics` are read inside their blocks, so a
  // top-level `maxDropM` is not a key at all, the block merges its default, and the answer looks
  // complete. Measured on 24 houses on a 6 x 4 grid: `{ pon: { ratios: [8], maxDropM: 50 } }` is
  // `ok: false` - the limit gives every house its own site, 24 of them, on an 8-port OLT - while
  // `{ ratios: [8], maxDropM: 50 }` answered `ok: true` at the 500 m default; and
  // `{ pon: { ratios: [16] } }` searched one ratio where a top-level `ratios: [16]` searched all
  // three (gh#749). The field lists come from the defaults the search reads, so a field added to a
  // block is covered the day it is added.
  designFields.assertFieldsInTheirBlock(o, DESIGN_OPTION_FIELDS, [
    { name: 'pon', fields: Object.keys(DEFAULTS.pon) },
    { name: 'active', fields: Object.keys(DEFAULTS.active) }
  ], 'the design');
  // A reserve is read straight into the verdict of every ONT in the design, so a value the budget
  // cannot use is refused here rather than defaulted: `marginDb: '3'` was replaced by 3 (right by
  // luck), and `marginDb: -5` passed through to every candidate - which then came back infeasible,
  // one copy of the refusal per demand point, instead of one sentence naming the field.
  designFields.assertNumberField(o, 'marginDb', 0, 'the design');
  // The routing and BOM knobs are read the same way, and for the same measured reason: each is
  // normalised with `isNum(x) ? x : default`, so a value the design cannot use silently becomes the
  // default and every length in the plan follows it. `routeFactor: '1.6'` (a string, which is what a
  // form field arrives as) designed a 690 m estate at 707 m of route instead of 940 m;
  // `overlengthPct: '10'` quoted 707 m of design length at 3% instead of 10%, 48 m short in the BOM.
  designFields.assertNumberField(o, 'routeFactor', 1, 'the design', {
    measure: 'a number of metres of route per metre of straight line',
    unusable: 'A route factor the design cannot read falls back to ' + DEFAULTS.routeFactor +
      ', so every span, drum and fibre-metre in the plan is measured on a route the caller did not ask for.',
    belowMin: 'A route factor below 1 claims a route shorter than the crow flies, so it cannot be a ' +
      'tighter detour - it is a plan whose lengths understate the duct somebody has to build.'
  });
  designFields.assertNumberField(o, 'maxSnapM', 0, 'the design', {
    measure: 'a number of metres',
    unusable: 'A snap distance the design cannot read falls back to ' + DEFAULTS.maxSnapM +
      ' m, which moves a property onto a street it is not on and measures the drop from there.',
    belowMin: 'A negative snap radius places nothing, so it is a design with no properties on the graph ' +
      'rather than a tight one.'
  });
  designFields.assertNumberField(o, 'joinToleranceM', 0, 'the design', {
    measure: 'a number of metres',
    unusable: 'A join tolerance the design cannot read falls back to ' + DEFAULTS.joinToleranceM +
      ' m, which joins street segments the caller kept apart or leaves a corner open.',
    belowMin: 'A negative tolerance joins nothing, so it is a graph in pieces rather than a tight one.'
  });
  designFields.assertNumberField(o, 'overlengthPct', 0, 'the design', {
    measure: 'a percentage of design length',
    unusable: 'An overlength the BOM cannot read falls back to ' + DEFAULTS.overlengthPct +
      '%, so every cable length in the plan is quoted short of what the caller asked to buy.',
    belowMin: 'A negative overlength quotes less cable than the route measures, which is a BOM nobody ' +
      'can pull.'
  });
  // The clustering pass count is read - and a value the loop cannot use is refused, not run and not
  // defaulted. This key was in DESIGN_OPTION_FIELDS from the first version of the guard and the design
  // never read it: every call ran `DEFAULTS.kmeansIterations` whatever the caller sent, which is the
  // silent fallback the guard beside it exists to prevent ("A design option the engine ignores does
  // not narrow or widen anything"). A correctly spelled key that changes nothing is the one mistake a
  // near-miss check cannot see.
  //
  // It moves real numbers. Measured on thirteen houses on an L (eight down one street, five along the
  // other, the head end at the corner): one pass leaves the 1:8 candidate on 4 splitter sites and
  // 14,812.2 fibre-metres, the 8-pass default on 2 sites and 13,555 - a different plant, and a
  // different ranking on the default objective.
  //
  // It is a count of passes, so a fraction is not one of them (the loop runs `iteration < maxIterations`,
  // so 1.5 silently means two), and zero is worse than no passes at all: with `maxIterations: 0` the
  // assignment pass never runs, `clusterPoints` answers no clusters, and the candidate comes back with
  // 0 ONT, 0 spans and `feasible: true` - a design that reaches nobody, ranked first on 0 fibre-metres.
  designFields.assertNumberField(o, 'kmeansIterations', 1, 'the design', {
    measure: 'a whole number of clustering passes',
    unusable: 'A pass count the design cannot read falls back to ' + DEFAULTS.kmeansIterations +
      ', so a caller who narrowed the search still gets every candidate clustered the default way.',
    belowMin: 'Zero passes assigns nothing: the clustering answers no clusters and the candidate is a ' +
      'plant with no ONT, ranked feasible on 0 fibre-metres.'
  });
  if (isNum(o.kmeansIterations) && !Number.isInteger(o.kmeansIterations)) {
    throw new TypeError('the design reads "kmeansIterations" as a whole number of clustering passes and ' +
      'got ' + o.kmeansIterations + '. The loop runs `iteration < maxIterations`, so a fraction is ' +
      'rounded up into a count nobody chose - name the passes you want (e.g. 8).');
  }
  // The one flag on this envelope, and the only knob still read by truthiness. `!!` says every
  // non-empty string is true, so a caller who wrote "false" - a form-encoded body, a shell-quoted
  // `curl -d`, a template that stringifies its config - was answered the setting they turned off:
  // measured on six houses south of one head end, `"includeAllPlants": "false"` carried a plant on
  // 9 of 9 candidates (53,295 bytes of `candidates`, the answer for true) where `false` carried one
  // (27,684). The flag is read as a boolean, so the value that arrives is the setting.
  designFields.assertBooleanField(o, 'includeAllPlants', 'the design', {
    meaning: "whether every candidate carries its plant or only the winner's"
  });
  designFields.assertChoiceField(o, 'technology', ['auto', 'pon', 'active'], 'the design', {
    wrong: 'A technology it cannot place is refused rather than searched: "PON" is not "pon", and the ' +
      'answer to it was "no candidate topology could be built", which blames the estate for a typo.'
  });
  // `ladder` is what every span is bought from, and it was the last knob still falling back to the
  // default on a shape it could not use - a bare model name read as DEFAULT_LADDER, and a model the
  // catalogue does not have noticed only if a span happened to ask for it. An absent or empty ladder
  // is legitimate; anything else present is refused by name, at its position (see design-fields).
  designFields.assertCableLadder(o.ladder, function (model) { return registry.has('cable', model); },
    registry.all('cable').map(function (cable) { return cable.model; }), 'the design');
  // The nested blocks were the last unguarded options after #157, and each one fails the same way:
  // `Object.assign` replaces a shape the design cannot read instead of reporting it, so the plant is
  // built and ranked from options nobody named - see `assertPonOptions` and `assertActiveOptions`.
  //
  // Only the block the chosen technology reads is guarded. A caller who sends one form with both
  // blocks always is not wrong, and a `pon` block beside `technology: 'active'` is not a setting.
  const wanted = o.technology || DEFAULTS.technology;
  if (wanted === 'auto' || wanted === 'pon') assertPonOptions(o.pon);
  if (wanted === 'auto' || wanted === 'active') assertActiveOptions(o.active);

  // One search per distinct ratio or optic pair, and the repeats named in `notes` below: nothing the
  // caller said is dropped, and a candidate table with fewer rows than the list had entries says
  // why. The order is the caller's - a later distinct ratio does not move ahead of an earlier one -
  // so a design that names `[8, 16]` searches exactly what it always did.
  const repeatedRatios = [];
  const pon = Object.assign({}, DEFAULTS.pon, o.pon || {});
  pon.ratios = distinctBy(pon.ratios, String, repeatedRatios);
  // A pair may leave an end to the block (`{ cpeOptic }` beside `active.headEndOptic`), so the key is
  // the pair the search actually builds - `buildActiveTree` merges the entry over the block, and two
  // entries that name different ends but resolve to one pair are one search.
  const active = activeOptions(o.active, wanted === 'auto' || wanted === 'active');
  const repeatedOptics = [];
  if ((wanted === 'auto' || wanted === 'active') && Array.isArray(active.optics)) {
    active.optics = distinctBy(active.optics, function (pair) {
      return (pair.headEndOptic || active.headEndOptic) + '/' + (pair.cpeOptic || active.cpeOptic);
    }, repeatedOptics);
  }
  const repeatedOpticsNamed = Array.from(new Set(repeatedOptics.map(function (pair) {
    return (pair.headEndOptic || active.headEndOptic) + '/' + (pair.cpeOptic || active.cpeOptic);
  })));

  // A present `network` the graph builder cannot read is not "no network supplied": the fallback
  // reserved for a caller who sent no graph. See `designFields.readNetworkOption` for the measured
  // 12% of the plant the `|| null` here used to drop (gh#803).
  const network = designFields.readNetworkOption(o.network, 'the design');
  return {
    technology: o.technology || DEFAULTS.technology,
    routeFactor: isNum(o.routeFactor) && o.routeFactor >= 1 ? o.routeFactor : DEFAULTS.routeFactor,
    marginDb: isNum(o.marginDb) ? o.marginDb : DEFAULTS.marginDb,
    headEnd: o.headEnd,
    network: network,
    maxSnapM: isNum(o.maxSnapM) ? o.maxSnapM : DEFAULTS.maxSnapM,
    joinToleranceM: isNum(o.joinToleranceM) ? o.joinToleranceM : DEFAULTS.joinToleranceM,
    pon: pon,
    active: active,
    ladder: Array.isArray(o.ladder) && o.ladder.length ? o.ladder : DEFAULTS.ladder,
    ladderSupplied: Array.isArray(o.ladder) && o.ladder.length > 0,
    overlengthPct: isNum(o.overlengthPct) ? o.overlengthPct : DEFAULTS.overlengthPct,
    costs: costModel(o.costs),
    kmeansIterations: isNum(o.kmeansIterations) ? o.kmeansIterations : DEFAULTS.kmeansIterations,
    includeAllPlants: o.includeAllPlants === true,
    // The duplicates `options` dropped, so `synthesise` can say so in `notes` rather than answer a
    // table shorter than the request with no explanation.
    repeatedRatios: Array.from(new Set(repeatedRatios)),
    repeatedOptics: repeatedOpticsNamed
  };
}

// ---------------------------------------------------------------- geometry

function distanceM(a, b, factor) {
  return geo.distanceM(a, b) * factor;
}

/**
 * Minimum spanning tree over `nodes` (Kruskal, sorted by length then by coordinate).
 *
 * Kruskal rather than Prim because the sort makes the tie-break explicit: two equal-length edges are
 * ordered by the coordinates of their endpoints, so the tree does not depend on the order the points
 * arrived in. It used to compare node ids - `x.a + x.b` - and an id is a row number, so the same
 * symmetric grid drew a different tree when the CSV was reversed (gh#479). The endpoints are put in
 * coordinate order first, because `a`/`b` themselves follow the array position.
 */
function minimumSpanningTree(nodes, factor) {
  const pairs = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const ends = cmpCoords(nodes[i], nodes[j]) <= 0 ? [nodes[i], nodes[j]] : [nodes[j], nodes[i]];
      pairs.push({
        a: nodes[i].id,
        b: nodes[j].id,
        low: ends[0],
        high: ends[1],
        lengthM: distanceM(nodes[i], nodes[j], factor)
      });
    }
  }
  pairs.sort(function (x, y) {
    if (Math.abs(x.lengthM - y.lengthM) > 1e-6) return x.lengthM - y.lengthM;
    return cmpCoords(x.low, y.low) || cmpCoords(x.high, y.high);
  });

  const parent = new Map();
  function find(id) {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root);
    while (parent.get(id) !== root) {
      const next = parent.get(id);
      parent.set(id, root);
      id = next;
    }
    return root;
  }
  for (const node of nodes) parent.set(node.id, node.id);

  const edges = [];
  for (const pair of pairs) {
    const ra = find(pair.a);
    const rb = find(pair.b);
    if (ra === rb) continue;
    parent.set(ra, rb);
    edges.push(pair);
    if (edges.length === nodes.length - 1) break;
  }
  return edges;
}

function adjacencyOf(edges) {
  const adj = new Map();
  for (const edge of edges) {
    if (!adj.has(edge.a)) adj.set(edge.a, []);
    if (!adj.has(edge.b)) adj.set(edge.b, []);
    adj.get(edge.a).push(edge.b);
    adj.get(edge.b).push(edge.a);
  }
  return adj;
}

/** Breadth-first parents from the root, so each edge has a clear "away from the head-end" side. */
function orient(edges, rootId) {
  const adj = adjacencyOf(edges);
  const parent = new Map();
  const order = [];
  const seen = new Set([rootId]);
  const queue = [rootId];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const next of (adj.get(id) || []).slice().sort(cmpIds)) {
      if (seen.has(next)) continue;
      seen.add(next);
      parent.set(next, id);
      queue.push(next);
    }
  }
  return { parent: parent, order: order };
}

function orientEdge(edge, parent) {
  if (parent.get(edge.a) === edge.b) return { child: edge.a, parent: edge.b };
  if (parent.get(edge.b) === edge.a) return { child: edge.b, parent: edge.a };
  throw new Error('edge ' + edge.a + '-' + edge.b + ' is not part of the tree');
}

/** Counts of a weight per node, rolled up the tree from the leaves. */
function subtreeWeights(edges, rootId, nodeIds, weightOf) {
  const oriented = orient(edges, rootId);
  const totals = new Map();
  for (const id of nodeIds) totals.set(id, weightOf(id));
  for (let i = oriented.order.length - 1; i >= 0; i--) {
    const id = oriented.order[i];
    const up = oriented.parent.get(id);
    if (up) totals.set(up, (totals.get(up) || 0) + (totals.get(id) || 0));
  }
  return { totals: totals, parent: oriented.parent };
}

// ---------------------------------------------------------------- cables

/**
 * A span's fibre count, read as the quantity the cable is chosen from.
 *
 * `cableForSpan` is an exported engine entry point (`link.design` prices every leg through it, the
 * design builders call it from five places, and tests drive it directly) and it used to read this
 * number only by comparing it: `0`, `-2` and `NaN` bought a one-fibre drop, and `2.5` bought twelve
 * fibres. A strand count is a count - one for a single-fibre circuit, two for a duplex pair - so a
 * value that is not one is refused by name, before `cableFor`'s "largest rung when nothing fits"
 * fallback reads it as a span wider than any cable. That fallback is a real answer (auto-design
 * splits such a span into `bundles`), which is exactly why a nonsense count must not reach it.
 */
function assertSpanFibres(fibres, what) {
  if (typeof fibres !== 'number' || !isFinite(fibres) || !Number.isInteger(fibres) || fibres < 1) {
    throw new TypeError(what + ' reads a span\'s fibre count ("fibres") as a positive whole number and got ' +
      spanValue(fibres) + ' - a strand count is 1 (a single-fibre circuit), 2 (a duplex pair) or ' +
      'more, and the cable a span is bought on is chosen from it, so a value that is not one is ' +
      'refused rather than read as the smallest rung');
  }
}

/**
 * A span's measured length, read as metres.
 *
 * The drop rule and the 12-fibre floor are decided by comparing this figure with
 * `DROP_CABLE_MAX_M`, so a value a JS comparison coerces is a cable choice nobody can defend:
 * `-100`, `null` and `"100"` all compare as short and were priced as drop cable, and `NaN` compares
 * as long and took the distribution floor. `network.measuredLengthProblem` already owns this refusal
 * for the BOM, and this is the other reader of the same figure. Zero is a measured nothing - a drop
 * that lands on the centreline - and stays accepted; the span model refuses it at the BOM, not here.
 */
function assertSpanLength(lengthM, what) {
  if (typeof lengthM !== 'number' || !isFinite(lengthM)) {
    throw new TypeError(what + ' reads a span\'s length ("lengthM") as a number of metres and got ' +
      spanValue(lengthM) + (typeof lengthM === 'string'
        ? ' - the quotes are the fault, not a missed measurement'
        : ' - a length is a finite number of metres, and this is not one') +
      '. The drop rule and the 12-fibre floor are decided by this figure, so a length it cannot ' +
      'compare is refused rather than read as short or long by a coercion');
  }
  if (lengthM < 0) {
    throw new TypeError(what + ' reads a span\'s length ("lengthM") as a number of metres and got ' +
      spanValue(lengthM) + ' - a route runs forward from where it starts, so a negative is not a ' +
      'distance in metres, and the drop rule is decided by this figure');
  }
}

/**
 * A figure as a refusal quotes it: a number as itself, so `NaN` and `Infinity` print as themselves
 * rather than as the `null` `JSON.stringify` writes for both, and anything else as the JSON that
 * carried it (so a quoted `"100"` shows its quotes).
 */
function spanValue(value) {
  return typeof value === 'number' ? String(value) : showOption(value);
}

/**
 * What a value is, for a refusal that has to say so: "a string", "an object", "a number".
 *
 * The same words design-fields.kindOf uses, so the engine caller and the HTTP caller are told the
 * same fact about the same value.
 */
function valueShape(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'object') return 'an object';
  return 'a ' + typeof value;
}

// The one sentence for "no rung to buy from", shared by both entry points so a caller reads the same
// remedy whether the span went short or long.
const LADDER_ABSENT = 'the cable ladder is empty or absent - a span is bought from the ladder, so it ' +
  'needs at least one cable model this catalogue holds; DEFAULT_LADDER lists the drop and ' +
  'distribution rungs this catalogue stocks';

/**
 * The caller's ladder, read as a list of cable model names before any branch reads it as one.
 *
 * `cableFor` answered an absent or empty ladder with a sentence (gh#831), but only on the branch that
 * reaches it: `cableForSpan` iterates the ladder itself above the drop limit, so the same two bad
 * values were a named refusal at 300 m and `TypeError: ladder is not iterable` at 301 m, and a bare
 * model name reached `ladder.join` on both branches (gh#1124). The ladder is what every span is bought
 * from, so its shape is read in one place and both entry points go through it - `cableFor` is exported
 * too, and link-mode callers reach it directly.
 *
 * Absent and empty keep one sentence, because they are one fault (no rung to buy from) and its remedy
 * is DEFAULT_LADDER. A value that is not a list is a different fault: a bare model name is the shape
 * `design-fields.assertCableLadder` already refuses on the HTTP surface, and read here as a list of its
 * characters it ends in a `join` that is not a function, naming no field the caller sent.
 */
function readLadder(ladder, what) {
  if (ladder === undefined || ladder === null) throw new Error(LADDER_ABSENT);
  if (!Array.isArray(ladder)) {
    // The remedy names the value it got when that value is a model name, because a caller who wrote a
    // bare name meant a ladder of one; anything else gets the shape, not an invented model.
    const remedy = typeof ladder === 'string'
      ? 'A bare model name is not a ladder of one: pass [' + showOption(ladder) + '], or omit the ' +
        'ladder (or pass []) for DEFAULT_LADDER.'
      : 'Pass a list of cable model names, or omit the ladder (or pass []) for DEFAULT_LADDER.';
    throw new TypeError(what + ' reads "ladder" as a list of cable model names and got ' +
      showOption(ladder) + ' (' + valueShape(ladder) + '). ' + remedy + ' Every span is bought from ' +
      'this ladder, so a value of another shape is refused rather than read as a list of its ' +
      'characters or keys.');
  }
  if (!ladder.length) throw new Error(LADDER_ABSENT);
  return ladder;
}

/**
 * The SMALLEST cable in the ladder that carries `requiredFibres`.
 *
 * It used to return the first entry that fit, and the ladder is ordered richest-first, so every
 * two-fibre branch was designed on 144-fibre cable: a bill of materials wrong by a factor of seventy
 * and a design nobody could pull. Order in the ladder is a preference, not a match.
 *
 * A ladder with nothing in it is refused as empty, not as a list of names the catalogue lacks. The
 * catalogue-miss sentence below names the models it was given, so a caller whose ladder came out
 * empty - a stock list that filtered to nothing, a builder handed `[]` - was answered
 * "the cable ladder names no cable this catalogue has: " with nothing after the colon, and went
 * looking for a misspelt model in a list that has no entries at all (gh#831). The two faults are
 * different: this one has no rung to buy from, so the remedy is the default ladder, not a rename.
 * The shape is read by `readLadder` - a bare model name or a number is refused with a TypeError
 * naming the field - because the scan below would otherwise iterate a string's characters and end in
 * a `join` that is not a function, telling the caller nothing they sent (gh#1124).
 */
function cableFor(requiredFibres, ladder, registry) {
  // The count is read before the scan, so a nonsense figure cannot reach the "largest rung" fallback
  // below and be widened in silence (gh#1130).
  assertSpanFibres(requiredFibres, 'cableFor');
  // Before the scan: a ladder that is absent, empty or not a list names nothing to buy from, and the
  // catalogue-miss sentence below would read as a miss with an empty list after the colon. One read
  // for both entry points, so the long branch of `cableForSpan` refuses the same values here.
  ladder = readLadder(ladder, 'cableFor');
  let best = null;
  let largest = null;
  for (const model of ladder) {
    if (!registry.has('cable', model)) continue;
    const cable = registry.get('cable', model);
    if (!largest || cable.fiberCount > largest.fiberCount) largest = cable;
    if (cable.fiberCount < requiredFibres) continue;
    if (!best || cable.fiberCount < best.fiberCount ||
        (cable.fiberCount === best.fiberCount && cmpIds(cable.model, best.model) < 0)) {
      best = cable;
    }
  }
  if (best) return best;
  if (!largest) throw new Error('the cable ladder names no cable this catalogue has: ' + ladder.join(', '));
  return largest;
}

/**
 * The largest rung a short span may take when the catalogue does not call it a drop.
 *
 * This is the size half of the original rule, kept for a ladder of small custom cables that names no
 * drop rung at all: one or two fibres over a short run is a drop's job whatever the product is
 * called. Above two fibres only a catalogued drop gets past it (`cableForDistribution`).
 */
const SMALL_RUNG_MAX_FIBRES = 2;

/**
 * Distribution cable: the smallest rung of the caller's ladder that carries the fibres - a drop rung
 * of any size, or any rung of two fibres or fewer - and the ladder's 12-fibre floor above that.
 *
 * This named `g657a2-drop-1` / `g657a2-drop-2` straight out of the catalogue, which is the defect the
 * head of `cableForSpan` was fixed for, one branch deeper. A caller who stocks one cable
 * (`ladder: ['g652d-loose-12']`) was billed for 1- and 2-fibre drop on every short span - a product
 * they excluded - and a `costs` model priced to their ladder was refused for a cable the design was
 * never entitled to build with (`costs.cablePerM has no price for g657a2-drop-1, g657a2-drop-2`).
 * docs/API.md says "the ladder is the cable list every span is chosen from"; drop cable is a rung of
 * that ladder, not an exception to it, which is why DEFAULT_LADDER lists both drop rungs. A ladder
 * that starts at 12 has no drop rung and the short span is bought from the ladder.
 *
 * The rung must also carry the fibres: `cableFor` answers with the largest cable in the ladder when
 * nothing in it fits, and a 1-fibre rung is not a cable a two-fibre span can use, so a rung that
 * cannot carry the count is not taken as the drop and the span goes to the 12-fibre floor of the
 * ladder instead.
 *
 * A cable is a drop because the catalogue says so (`use`, see `engine/cable-class.ts`), not
 * because of its fibre count - and the family does not stop at two: a four-fibre flat drop feeds a
 * four-port tap where the alternative is two two-fibre drops down one span, and an active tree's short spans
 * really carry three and four fibres (a four-ONT branch is a four-strand span over tens of metres).
 * `fibres <= 2` was a stand-in for "is a drop" that was only true while the catalogue stopped at
 * `g657a2-drop-2`; with a four-fibre rung in the ladder it billed a 100 m four-fibre span twelve
 * fibres of gel-filled outdoor loose tube on a 2000 m drum (gh#144). A drop rung is taken at any
 * size; a non-drop rung still only under the original two-fibre rule.
 */
function cableForDistribution(requiredFibres, ladder, registry) {
  const rung = cableFor(requiredFibres, ladder, registry);
  if (rung.fiberCount >= requiredFibres && (rung.fiberCount <= SMALL_RUNG_MAX_FIBRES || cableClass.isDropCable(rung))) {
    return rung;
  }
  return cableFor(Math.max(12, requiredFibres), ladder, registry);
}

// "Is this a drop" and "how long may a drop leg be" have ONE definition, shared with the project
// validator (`engine/network.js` warns when a saved plant breaks the rule) - engine/cable-class.ts.
// This module still exports `DROP_CABLE_MAX_M` by name because the design tests read it there.
const DROP_CABLE_MAX_M = cableClass.DROP_CABLE_MAX_M;

/**
 * The cable for a span that carries `fibres` over `lengthM`.
 *
 * Two fibres over 1.2 km is not a drop: it is a two-fibre cable run, and designing it as drop cable
 * produces a bill of materials nobody can buy (drop cable is not pulled between buildings or between
 * two data centres). A short run keeps the drop cable, a drop rung of any size or a rung of two
 * fibres or fewer (`cableForDistribution`); everything else goes to the ladder's 12-fibre floor.
 * The fibre count is not the test for a short run - the length is - because the drop family now
 * carries four fibres and the 12-fibre floor above two was what a catalogue that stopped at two
 * implicitly said, not a rule about spans.
 *
 * Over the limit the rung must be a **distribution** one, which is the rule `cableFor` alone cannot
 * express: it matches on fibre count, and the flat-drop family now reaches twelve fibres. Measured
 * on this engine at c15b775, two houses 480.4 m apart on `ladder: ['g657a2-drop-12',
 * 'g652d-loose-24']`: the feeder was priced on the 12-fibre drop and every candidate was then refused
 * with `g657a2-drop-12 is a 12-fibre drop cable and drop cable is the last leg, at most 300 m - ...
 * add a distribution cable at 12 fibres or more to the ladder` - advice that ladder already followed.
 * A circuit reads the same class rule in `link.cableForFibres` rather than through
 * `dropClassRefusals`: a link has one cable per leg and no second candidate to fall back on, so the
 * leg is refused by name (`gh#589` - it used to buy 480 m of flat drop in silence). The smallest
 * distribution rung that carries the fibres is the answer; only when the ladder has no distribution
 * rung at that count does the span fall back to `cableFor` and the drop rung, so `dropClassRefusals`
 * (a design) or that refusal (a circuit) names the rung to add instead of the caller guessing.
 *
 * The ladder is read once, before the length picks a branch (`readLadder`): an absent or empty one is
 * the "empty or absent" sentence at every length, and a value that is not a list - a bare model name is
 * the real HTTP mistake - is refused by name as a ladder. Before that, 300 m answered the first with a
 * remedy and 301 m with `ladder is not iterable`, and the bare name crashed in `join` at both lengths
 * (gh#1124). The length decides the cable, never how a caller's mistake is reported.
 */
function cableForSpan(fibres, lengthM, ladder, registry) {
  // Both figures are read before either branch decides anything: a length the comparison coerces
  // picked a drop or the 12-fibre floor by accident, and a count that is not a count was widened by
  // the "largest rung" fallback (gh#1130).
  assertSpanFibres(fibres, 'cableForSpan');
  assertSpanLength(lengthM, 'cableForSpan');
  // Read once, before the branch chooses a path: a span one metre past the drop limit is not a
  // different answer about the same ladder (gh#1124).
  ladder = readLadder(ladder, 'cableForSpan');
  if (lengthM <= DROP_CABLE_MAX_M) {
    return cableForDistribution(fibres, ladder, registry);
  }
  const floor = Math.max(12, fibres);
  const distribution = [];
  for (const model of ladder) {
    if (!registry.has('cable', model)) continue;
    const cable = registry.get('cable', model);
    if (cableClass.isDropCable(cable)) continue;
    if (cable.fiberCount >= floor) distribution.push(cable.model);
  }
  // A rung that carries the fibres is never the larger of two: `cableFor` takes the smallest, and a
  // tie on fibre count is broken on model id, so a mixed ladder still buys `g652d-loose-12` over a
  // 12-fibre drop exactly as it does at or below 300 m (`test/parts-flat-drop-ladder.test.js`).
  if (distribution.length) return cableFor(floor, distribution, registry);
  return cableFor(floor, ladder, registry);
}

/**
 * The strands a span uses: the run `1..count`, capped at the span's capacity in fibres.
 *
 * The cap is the capacity of the **whole span**, not of one cable. `bundles` is how many whole cables
 * run the route (SPEC §5) and `spanFibreCapacity` already counts every cable's fibres (SPEC §6: "18
 * strands in use on a 2 x 12 span is three-quarters full"), so capping at one cable's `fiberCount`
 * made a 37-ONT active-tree span - seven 12-fibre cables, 84 fibres of capacity, 74 live - list
 * **12** strands: the ledger read "12 of 84 used, 72 spare" and the splice sheet scheduled 24 rows
 * for 74 live fibres, so 62 fibres a crew has to splice were absent from the sheet (gh#96).
 */
function strandList(count, capacityFibres) {
  const n = Math.min(count, capacityFibres);
  const out = [];
  for (let i = 1; i <= n; i++) out.push(i);
  return out;
}

// ---------------------------------------------------------------- PON clustering

/**
 * Splitter sites by merging houses upwards, not by guessing a `k` and hoping it lands well.
 *
 * The pass used to escalate `k` one at a time from the ratio floor, run k-means from scratch at each
 * `k`, and accept the first attempt whose clusters all fit the splitter ratio and `maxDropM`. Two
 * things were wrong with that. k-means re-seeds from the farthest point at every `k`, so the partitions
 * at k and k+1 are unrelated and whether k passes is a coin the seed tosses: on the 20-wide grid gh#486
 * measured, 300 houses at 1:32 needed 25 sites and 320 needed 20. And the objective k-means minimises
 * is the summed distance to a medoid, while the constraint is each house's own distance - so it happily
 * builds a 2.6 km strip and calls it one splitter.
 *
 * This builds the partition from the bottom instead. Every house starts as its own cluster, and the
 * pair whose union is a legal cluster is merged, largest union first and then the closest medoids.
 * Merging largest-first is what packs: it keeps growing the big blocks instead of scattering tight
 * pairs, and a pair is only merged when one of its own houses can stand within `maxDropM` of every
 * member and the union fits the splitter ratio - so the constraints are tested on the partition that
 * will be built, not on a k the caller cannot see. The count then falls out of the geometry: on the
 * gh#486 ladder at 1:8 it reads 27..63 for 200..480 houses (the ratio floor is 25..60), and at 1:32
 * 8..20, both rising with the demand. It is not a Steiner tree and there is no guarantee it finds the
 * smallest cover - a merge is never undone - but it is deterministic and reasoned, and on the gh#486
 * ladder the count rises with the estate at both 1:8 and 1:32.
 *
 * Distances here are straight-line on purpose even when the runs are street-routed: grouping is a
 * coverage question, and the lengths that end up in the budget are measured by the router. That means
 * the coverage rule is not yet the limit the caller set - a routed tree can leave a house much further
 * from its site than the crow flies - so `terminalRuns` measures the built tree against
 * `pon.maxDropM` afterwards and the candidate is refused by name (gh#810).
 */
function clusterPoints(points, headEnd, ratio, maxDropM, factor, maxIterations) {
  // An empty list used to die on `points[0].lat` when the centre was copied. The pass now walks
  // indices, so without this guard it would answer `{ clusters: [], k: 1 }` - the exact shape the
  // `kmeansIterations: 0` refusal exists to stop, because a candidate with no clusters serves nobody
  // and still counts as feasible. Name the input instead.
  if (!points.length) {
    throw new TypeError('clusterPoints needs at least one point - an empty demand list has nothing to cluster');
  }
  // One canonical order for the whole pass, so no tie below is broken by the caller's row order
  // (`radialOrder` explains which ties those are and what reversing a list used to cost).
  const ordered = radialOrder(points, headEnd, factor);
  // One distance table for the whole pass. Every comparison below measures the same points against
  // points, so re-deriving them per pair would be the same numbers at a multiplied cost
  // (`pointDistances`).
  const between = pointDistances(ordered, factor);
  const merged = mergeClusters(ordered, ratio, maxDropM, between);
  return { clusters: settleClusters(merged, ordered, headEnd, ratio, maxDropM, factor, between, maxIterations), k: merged.length };
}

/**
 * Point-to-point distances for one clustering run, computed once.
 *
 * Every comparison here is the same haversine over the same two coordinates, re-run from scratch in
 * every candidate merge and every refinement pass. On a 250-property estate that was 64 million
 * `distanceM` calls for one split ratio (6.3 s of a 3-candidate design, gh#363). The table turns each
 * comparison into one array read.
 *
 * Each cell is computed with the arguments in the order the caller asks for them, so a mirrored
 * lookup is never assumed: the great-circle formula is symmetric in real arithmetic, but `Math.sin(-x)`
 * is not required to be bit-identical to `-Math.sin(x)`, and a last-bit difference is exactly what the
 * medoid tie-break and the `1e-6` thresholds read. The table changes the time, never a number. The
 * diagonal is filled the same way rather than special-cased.
 *
 * Above POINT_TABLE_MAX points the table would cost more memory than the scan it saves (5,000 houses
 * is 200 MB of doubles), so the run measures each pair as it goes.
 */
const POINT_TABLE_MAX = 2048;

function pointDistances(points, factor) {
  const n = points.length;
  if (n > POINT_TABLE_MAX) {
    return function (i, j) { return distanceM(points[i], points[j], factor); };
  }
  const table = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      table[i * n + j] = distanceM(points[i], points[j], factor);
    }
  }
  return function (i, j) { return table[i * n + j]; };
}

/** The medoid of the union of two clusters, or -1 when no member of it covers both within `maxDropM`. */
function mergedMedoid(A, B, maxDropM, between) {
  let best = -1;
  let bestR = Infinity;
  const lists = [A.members, B.members];
  for (let l = 0; l < 2; l++) {
    const candidates = lists[l];
    for (let c = 0; c < candidates.length; c++) {
      const q = candidates[c];
      let r = 0;
      let ok = true;
      for (let m = 0; m < A.members.length; m++) {
        const d = between(q, A.members[m]);
        if (d > maxDropM + 1e-6) { ok = false; break; }
        if (d > r) r = d;
      }
      if (ok) {
        for (let m = 0; m < B.members.length; m++) {
          const d = between(q, B.members[m]);
          if (d > maxDropM + 1e-6) { ok = false; break; }
          if (d > r) r = d;
        }
      }
      if (ok && r < bestR - 1e-9) { bestR = r; best = q; }
    }
  }
  return best;
}

/** True when two clusters may become one: together they fit the ratio and one house covers both. */
function mergeCandidate(A, B, ratio, maxDropM, between) {
  const size = A.members.length + B.members.length;
  if (size > ratio) return null;
  const gap = between(A.medoid, B.medoid);
  if (gap > 2 * maxDropM + 1e-6) return null;
  const medoid = mergedMedoid(A, B, maxDropM, between);
  if (medoid < 0) return null;
  return { size: size, gap: gap, medoid: medoid };
}

/**
 * Merge singleton houses upwards into splitter clusters.
 *
 * A cluster is legal when it holds at most `ratio` houses and one of its houses is within `maxDropM`
 * of every other - the same two facts `clusterPoints` used to test on a k-means result, tested here
 * on the partition that is actually proposed. Ties break on the member's coordinate and then on its
 * position in `radialOrder`, never on a row id (gh#478, gh#479).
 *
 * Largest union first. Packing grows the blocks it already has; a pass that preferred the closest
 * pair instead built long thin strips on a grid, which then could not merge sideways and left the
 * 1:32 ladder at nearly twice the sites k-means found.
 *
 * The winner used to be found by re-testing every pair of live clusters after every merge - one merge
 * per iteration, O(m²) pair tests per iteration, and most of them the same two clusters as the
 * iteration before. That is O(n³) in the house count and it dominated a design run: 11 s in this pass
 * alone for 1,600 houses on a 40-wide grid (gh#815). A pair's score depends only on its two clusters,
 * so it is computed once and kept; after a merge no pair changes except the ones that name the union.
 * The bookkeeping is a max-heap of pairs with lazy invalidation - a pair carries the two clusters'
 * versions and a dead cluster's pair is skipped when it reaches the top - which lowers the pass to
 * O(n² log n) without moving a single cluster.
 *
 * `pairOutranks` is the old scan's comparison, kept whole and used by the heap, so the winner is the
 * one the scan picked: largest union, then the closest medoids (within 1e-9 m treated as a tie), then
 * the coordinate, then the `radialOrder` position of the medoid, then the two clusters' positions.
 * The last key is what the scan got from iterating `a` ascending, then `b`: of two candidates the
 * scan could not separate, the earlier pair won.
 */
function mergeClusters(points, ratio, maxDropM, between) {
  if (!isNum(ratio) || ratio < 1) return points.map(function (p, i) { return { members: [i], medoid: i }; });

  const n = points.length;
  // One record per cluster for the whole pass, addressed by a stable id, so a pair can be cached
  // against two ids instead of against two offsets that `splice` moves under it.
  const members = [];
  const medoid = [];
  const pos = [];
  const version = [];
  const live = [];
  for (let i = 0; i < n; i++) {
    members[i] = [i];
    medoid[i] = i;
    pos[i] = i;
    version[i] = 0;
    live[i] = true;
  }

  // The score currently believed for each unordered pair of clusters. A pair goes stale when either
  // cluster is merged; the version stamps catch that, and deleting the entry is what lets the pair be
  // scored again. Key: the smaller id times `n`, plus the larger.
  const pairs = new Map();
  function pairKey(i, j) { return (i < j ? i : j) * n + (i < j ? j : i); }

  /** The candidate for `first` and `second` (given in `radialOrder` position order), or null. */
  function pairEntry(first, second) {
    const A = { members: members[first], medoid: medoid[first] };
    const B = { members: members[second], medoid: medoid[second] };
    const candidate = mergeCandidate(A, B, ratio, maxDropM, between);
    if (!candidate) return null;
    return {
      a: first,
      b: second,
      va: version[first],
      vb: version[second],
      size: candidate.size,
      gap: candidate.gap,
      medoid: candidate.medoid,
      posA: pos[first],
      posB: pos[second]
    };
  }

  const heap = pairHeap(points);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const entry = pairEntry(i, j);
      if (!entry) continue;
      pairs.set(pairKey(i, j), entry);
      heap.append(entry);
    }
  }
  // One O(m) screen for the O(n²) start-up pairs; `append` left them in iteration order.
  heap.build();

  for (;;) {
    let best = null;
    for (;;) {
      if (!heap.size()) break;
      const entry = heap.top();
      // Stale entries are dropped when they surface: a cluster that has merged since the pair was
      // scored, or an entry another score for the same pair has replaced.
      if (!live[entry.a] || !live[entry.b] ||
          version[entry.a] !== entry.va || version[entry.b] !== entry.vb ||
          pairs.get(pairKey(entry.a, entry.b)) !== entry) {
        heap.pop();
        continue;
      }
      best = entry;
      break;
    }
    if (!best) break;
    heap.pop();
    pairs.delete(pairKey(best.a, best.b));

    const keep = best.a;
    const drop = best.b;
    members[keep] = members[keep].concat(members[drop]).sort(function (x, y) { return x - y; });
    medoid[keep] = best.medoid;
    version[keep] += 1;
    live[drop] = false;

    // Only pairs that name `keep` or `drop` have moved. Every other pair still scores exactly what it
    // scored, which is the whole point of the cache (gh#815).
    for (let x = 0; x < n; x++) {
      if (!live[x] || x === keep) continue;
      pairs.delete(pairKey(keep, x));
      pairs.delete(pairKey(drop, x));
    }
    for (let x = 0; x < n; x++) {
      if (!live[x] || x === keep) continue;
      const first = pos[keep] < pos[x] ? keep : x;
      const second = first === keep ? x : keep;
      const entry = pairEntry(first, second);
      if (!entry) continue;
      pairs.set(pairKey(first, second), entry);
      heap.push(entry);
    }
  }

  // The partition, in the order the array used to hold it: ascending `radialOrder` position, which is
  // what every caller saw before the pass kept its clusters by id.
  const out = [];
  for (let x = 0; x < n; x++) if (live[x]) out.push(x);
  out.sort(function (a, b) { return pos[a] - pos[b]; });
  return out.map(function (id) { return { members: members[id], medoid: medoid[id] }; });
}

/**
 * The merge's ordering, as one comparison: `x` outranks `y`.
 *
 * This is the body the old full scan ran against its running best, lifted out unchanged so the heap
 * and the scan cannot drift apart. `posA`/`posB` are the last resort: the scan walked `a` ascending
 * and then `b`, so of two candidates it could not separate on size, gap or medoid the earlier pair
 * won. Without that key a heap is free to answer a different pair on a symmetric estate - the same
 * partition, a different merge order - and the order is pinned by test/design-clustering-order.test.js.
 */
function pairOutranks(points, x, y) {
  if (x.size !== y.size) return x.size > y.size;
  if (Math.abs(x.gap - y.gap) > 1e-9) return x.gap < y.gap;
  const byCoord = cmpCoords(points[x.medoid], points[y.medoid]);
  if (byCoord !== 0) return byCoord < 0;
  if (x.medoid !== y.medoid) return x.medoid < y.medoid;
  if (x.posA !== y.posA) return x.posA < y.posA;
  return x.posB < y.posB;
}

/** A max-heap of merge candidates, ordered by `pairOutranks`. */
function pairHeap(points) {
  const data = [];
  function outranks(x, y) { return pairOutranks(points, x, y); }
  function up(i) {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (!outranks(data[i], data[parent])) return;
      const swap = data[i];
      data[i] = data[parent];
      data[parent] = swap;
      i = parent;
    }
  }
  function down(i) {
    for (;;) {
      const left = 2 * i + 1;
      const right = left + 1;
      let top = i;
      if (left < data.length && outranks(data[left], data[top])) top = left;
      if (right < data.length && outranks(data[right], data[top])) top = right;
      if (top === i) return;
      const swap = data[i];
      data[i] = data[top];
      data[top] = swap;
      i = top;
    }
  }
  return {
    size: function () { return data.length; },
    top: function () { return data[0]; },
    /** Unordered append, for the start-up pass that follows it with `build`. */
    append: function (entry) { data.push(entry); },
    push: function (entry) { data.push(entry); up(data.length - 1); },
    /** Floyd's bottom-up build, O(m): one screen over the start-up pairs, not n² log n of sifts. */
    build: function () { for (let i = (data.length >> 1) - 1; i >= 0; i--) down(i); },
    pop: function () {
      const top = data[0];
      const last = data.pop();
      if (data.length) {
        data[0] = last;
        down(0);
      }
      return top;
    }
  };
}

/** Every cluster within `maxDropM` of its own medoid. */
function legal(clusters, ratio, maxDropM, between) {
  for (let c = 0; c < clusters.length; c++) {
    const cluster = clusters[c];
    if (cluster.members.length > ratio) return false;
    for (let m = 0; m < cluster.members.length; m++) {
      if (between(cluster.medoid, cluster.members[m]) > maxDropM + 1e-6) return false;
    }
  }
  return true;
}

/** The member nearest in total distance to the rest of the cluster, provided it stays within maxDropM. */
function bestSite(cluster, maxDropM, between) {
  let best = cluster.medoid;
  let bestSum = Infinity;
  for (let c = 0; c < cluster.members.length; c++) {
    const q = cluster.members[c];
    let sum = 0;
    let r = 0;
    for (let m = 0; m < cluster.members.length; m++) {
      const d = between(q, cluster.members[m]);
      sum += d;
      if (d > r) r = d;
    }
    if (r > maxDropM + 1e-6) continue;
    if (sum < bestSum - 1e-9) { bestSum = sum; best = q; }
  }
  return best;
}

/** The indices of the points assigned to cluster `c`, ascending. */
function membersOf(assignment, c) {
  const out = [];
  for (let i = 0; i < assignment.length; i++) if (assignment[i] === c) out.push(i);
  return out;
}

/**
 * Farthest-first k-means at a count that is already decided, used to place the sites well.
 *
 * The merge decides how many splitter sites there are; this pass asks k-means to lay `k` sites over
 * the same houses. It is only taken when it answers exactly `k` non-empty clusters and every cluster
 * is still within the ratio and `maxDropM`, so it can improve a design's cable without changing the
 * site count the merge answered. Its seed and every tie below are the canonical ones (coordinate,
 * then `radialOrder` index) - the same rules that fixed gh#478 and gh#479.
 */
function kmeansPartition(points, headEnd, k, factor, maxIterations, between, capFibres) {
  const centres = [];
  let first = 0;
  for (let i = 1; i < points.length; i++) {
    if (distanceM(headEnd, points[i], factor) < distanceM(headEnd, points[first], factor)) first = i;
  }
  centres.push(first);

  while (centres.length < Math.min(k, points.length)) {
    let best = -1;
    let bestDistance = -1;
    for (let i = 0; i < points.length; i++) {
      let nearest = Infinity;
      for (let c = 0; c < centres.length; c++) nearest = Math.min(nearest, between(i, centres[c]));
      if (nearest > bestDistance + 1e-6 ||
          (Math.abs(nearest - bestDistance) <= 1e-6 && best >= 0 && cmpCoords(points[i], points[best]) < 0)) {
        best = i;
        bestDistance = nearest;
      }
    }
    centres.push(best);
  }

  let assignment = new Array(points.length).fill(-1);
  for (let iteration = 0; iteration < maxIterations; iteration++) {
    const cap = Math.max(1, capFibres);
    const queue = [];
    for (let i = 0; i < points.length; i++) {
      let nearest = Infinity;
      for (let c = 0; c < centres.length; c++) nearest = Math.min(nearest, between(i, centres[c]));
      queue.push({ i: i, d: nearest });
    }
    queue.sort(function (x, y) {
      if (Math.abs(x.d - y.d) > 1e-6) return y.d - x.d;
      return x.i - y.i;
    });
    const next = new Array(points.length).fill(-1);
    const counts = new Array(centres.length).fill(0);
    for (let e = 0; e < queue.length; e++) {
      const i = queue[e].i;
      let chosen = -1;
      let bestDistance = Infinity;
      for (let c = 0; c < centres.length; c++) {
        if (counts[c] >= cap) continue;
        const d = between(i, centres[c]);
        if (d < bestDistance - 1e-6) { bestDistance = d; chosen = c; }
      }
      if (chosen < 0) {
        for (let c = 0; c < centres.length; c++) {
          const d = between(i, centres[c]);
          if (d < bestDistance - 1e-6) { bestDistance = d; chosen = c; }
        }
      }
      next[i] = chosen;
      counts[chosen] += 1;
    }

    const stable = next.every(function (value, i) { return value === assignment[i]; });
    assignment = next;
    if (stable && iteration > 0) break;

    for (let c = 0; c < centres.length; c++) {
      const members = membersOf(assignment, c);
      if (!members.length) continue;
      let best = members[0];
      let bestCost = Infinity;
      for (let m = 0; m < members.length; m++) {
        const candidate = members[m];
        let cost = 0;
        for (let n = 0; n < members.length; n++) cost += between(candidate, members[n]);
        if (cost < bestCost - 1e-6) { bestCost = cost; best = candidate; }
      }
      centres[c] = best;
    }
  }

  const out = [];
  for (let c = 0; c < centres.length; c++) {
    const members = membersOf(assignment, c);
    if (members.length) out.push({ members: members, medoid: centres[c] });
  }
  return out;
}

/**
 * `maxIterations` Lloyd passes over the merged partition, taken only when the result is just as legal.
 *
 * The merge decides how many splitter sites there are. This pass runs k-means at exactly that count to
 * place them better inside their clusters - the same `kmeansIterations` option the design has always
 * carried, now that the count is the merge's. The refined partition is only accepted when it answers the
 * same number of non-empty clusters and every cluster is still within the ratio and `maxDropM`: a
 * tighter tree is not worth an illegal cluster, so an estate where k-means cannot lay the same count
 * legally keeps the merge's own partition (with each site moved to the member that shortens its cable).
 * The option therefore moves the plant - the thirteen-house L reads 15,204 fibre-metres on one pass and
 * 13,555 by eight - but never the count.
 */
function settleClusters(clusters, points, headEnd, ratio, maxDropM, factor, between, maxIterations) {
  const passes = isNum(maxIterations) ? maxIterations : 1;
  let chosen = clusters;
  if (passes > 0 && ratio >= 1) {
    const refined = kmeansPartition(points, headEnd, clusters.length, factor, passes, between, ratio);
    if (refined.length === clusters.length && legal(refined, ratio, maxDropM, between)) chosen = refined;
  }
  if (chosen === clusters) {
    for (let c = 0; c < chosen.length; c++) chosen[c].medoid = bestSite(chosen[c], maxDropM, between);
  }
  return chosen.filter(function (cluster) { return cluster.members.length > 0; }).map(function (cluster) {
    let maxDistM = 0;
    for (let m = 0; m < cluster.members.length; m++) maxDistM = Math.max(maxDistM, between(cluster.medoid, cluster.members[m]));
    return {
      centre: { lat: points[cluster.medoid].lat, lon: points[cluster.medoid].lon },
      members: cluster.members.map(function (i) { return points[i]; }),
      maxDistM: maxDistM
    };
  });
}

// ---------------------------------------------------------------- routing providers

/**
 * The straight-line provider: an MST over the root and the points.
 *
 * Every point is a terminal, edges carry the number of terminals below them, and each span's geometry
 * is the straight line between its ends.
 */
function euclidTree(rootPoint, points, factor) {
  const nodes = [{ id: 'root', lat: rootPoint.lat, lon: rootPoint.lon }].concat(points.map(function (p) {
    return { id: p.id, lat: p.lat, lon: p.lon };
  }));
  const mstEdges = minimumSpanningTree(nodes, factor);
  const weights = subtreeWeights(mstEdges, 'root', nodes.map(function (n) { return n.id; }), function (id) {
    return id === 'root' ? 0 : 1;
  });
  const oriented = orient(mstEdges, 'root');
  const byId = new Map(nodes.map(function (n) { return [n.id, n]; }));

  const degree = new Map();
  for (const edge of mstEdges) {
    degree.set(edge.a, (degree.get(edge.a) || 0) + 1);
    degree.set(edge.b, (degree.get(edge.b) || 0) + 1);
  }

  const treeNodes = nodes.map(function (node) {
    return {
      key: node.id,
      lat: node.lat,
      lon: node.lon,
      terminals: node.id === 'root' ? 0 : 1,
      degree: degree.get(node.id) || 0,
      attachTerminals: node.id === 'root' ? [] : [node.id],
      isRoot: node.id === 'root'
    };
  });

  const edges = mstEdges.map(function (edge) {
    const side = orientEdge(edge, oriented.parent);
    const a = byId.get(side.parent);
    const b = byId.get(side.child);
    return {
      from: side.parent,
      to: side.child,
      // A cluster's medoid sits exactly on the splitter site, so its tree edge measures 0 m - which is
      // not a span this model accepts. One metre is the shortest drop that can physically exist.
      lengthM: Math.max(1, round(edge.lengthM, 1)),
      route: [{ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon }],
      terminals: weights.totals.get(side.child) || 0
    };
  });

  const spurs = new Map();
  for (const point of points) spurs.set(point.id, 0);

  return { rootId: 'root', nodes: treeNodes, edges: edges, spurs: spurs, unresolved: [], totalM: round(edges.reduce(function (n, e) { return n + e.lengthM; }, 0), 2) };
}

/**
 * Charge the head end's own distance to the street to the cable that leaves it.
 *
 * `street.snap` measures the gap from a site to the point where it joins the network, and for a
 * customer that gap is bought as the drop span. The head end is not in the demand list, so nothing
 * bought its gap: measured on a PoP 66.7 m behind the pavement, every span out of `n-headend` was
 * billed 66.7 m less than the route drawn between the head-end node and the same street vertex - the
 * drawing said 101 m and the bill of materials said 35 m for the same cable. `engine/link.js` charges
 * both sites' drops for exactly this reason, and the street rule is the same one: a site is not on the
 * centreline, and the gap is a real length.
 *
 * Every edge leaving the root is its own cable (a bundle of them when the fibres need it) and each one
 * crosses the gap, so each one is longer by the whole gap; the head-end coordinate becomes the first
 * point of its route. Mutates the tree `street.routedTree` just returned, which is a fresh object.
 */
function attachHeadEnd(routed, root, rootSnap) {
  if (!(rootSnap.spurM > 0)) return;
  let rootEdges = 0;
  for (const edge of routed.edges) {
    if (edge.from !== routed.rootId) continue;
    edge.lengthM = round(edge.lengthM + rootSnap.spurM, 2);
    edge.route = [{ lat: root.lat, lon: root.lon }].concat(edge.route);
    rootEdges++;
  }
  routed.totalM = round(routed.totalM + rootSnap.spurM * rootEdges, 2);
}

/**
 * How far the cable runs from a tree's root to every terminal it serves, in metres.
 *
 * A tree's edges are oriented parent to child (`orient`, `street.routedTree`), so one walk down it
 * accumulates the measured length of each node, and a terminal adds its own spur - the gap from its
 * address to the centreline, which is its drop span. This is the only place the routed length from a
 * splitter site to a house exists: clustering measures straight line, and the plant's spans are split
 * between distribution legs and drops, so no single span carries it. `pon.maxDropM` is a limit on that
 * distance whenever a graph is supplied, and a site whose tree leaves a house beyond it is refused by
 * name rather than billed as a design that meets the limit (gh#810).
 */
function terminalRuns(tree) {
  const along = new Map();
  const children = new Map();
  for (const edge of tree.edges) {
    const list = children.get(edge.from);
    if (list) list.push(edge);
    else children.set(edge.from, [edge]);
  }
  along.set(tree.rootId, 0);
  const stack = [tree.rootId];
  while (stack.length) {
    const key = stack.pop();
    const here = along.get(key) || 0;
    for (const edge of children.get(key) || []) {
      // A routed tree is a tree, but the walk does not have to trust that: a node reached twice keeps
      // the shorter run rather than looping.
      if (along.has(edge.to)) continue;
      along.set(edge.to, here + edge.lengthM);
      stack.push(edge.to);
    }
  }
  const out = new Map();
  for (const node of tree.nodes) {
    const base = along.get(node.key) || 0;
    for (const id of node.attachTerminals) out.set(id, base + (tree.spurs.get(id) || 0));
  }
  return out;
}

/**
 * The street provider: snap every terminal, then take the union of shortest paths from the root.
 *
 * Anything the graph cannot reach comes back in `unresolved` rather than being connected by a straight
 * line: an address two kilometres from the nearest street is a design problem, and the caller turns it
 * into an infeasible candidate with that reason.
 *
 * `rootIsHeadEnd` charges the root's own gap to the cable that leaves it. A customer's gap is emitted
 * as a drop span from `spurs`; the head end is the one terminal that is not in the demand list, so
 * nothing used to charge its gap and the first span was billed shorter than the route drawn between
 * the head-end node and the street. A splitter site is *not* a head end: it is a house in the demand
 * list, and its drop span already carries its gap.
 */
function streetTree(graph, root, points, opts, rootIsHeadEnd) {
  const rootSnap = street.snap(graph, root, { maxSnapM: opts.maxSnapM });
  if (!rootSnap) throw new Error('the head-end is more than ' + opts.maxSnapM + ' m from the street network');

  const terminals = [];
  const unresolved = [];
  const spurs = new Map();
  for (const point of points) {
    const snapped = street.snap(graph, point, { maxSnapM: opts.maxSnapM });
    if (!snapped) { unresolved.push(point.id); continue; }
    terminals.push({ id: point.id, nodeId: snapped.nodeId, spurM: snapped.spurM });
    spurs.set(point.id, snapped.spurM);
  }

  const routed = street.routedTree(graph, rootSnap.nodeId, terminals, {});
  if (rootIsHeadEnd) attachHeadEnd(routed, root, rootSnap);
  const treeNodes = routed.nodes.map(function (node) {
    return {
      key: node.key,
      lat: node.lat,
      lon: node.lon,
      terminals: node.terminals,
      degree: node.degree,
      attachTerminals: node.attachTerminals,
      isRoot: node.isRoot
    };
  });

  return {
    rootId: routed.rootId,
    rootLat: rootSnap.at.lat,
    rootLon: rootSnap.at.lon,
    rootSpurM: rootSnap.spurM,
    nodes: treeNodes,
    edges: routed.edges,
    spurs: spurs,
    unresolved: unresolved.concat(routed.unresolved),
    totalM: routed.totalM
  };
}

// ---------------------------------------------------------------- key names

function clusterCentre(members) {
  // The site is a real property (the medoid the cluster was built around), so it has real coordinates
  // and, when routing, a real snap onto the street.
  const first = members[0];
  return { lat: first.lat, lon: first.lon };
}

function opticSpeed(model, registry) {
  return registry.has('transceiver', model) ? registry.get('transceiver', model).speedMbps : null;
}

/** The rate an optic runs at, as the candidate table writes it - `1 Gb/s`, `100 Mb/s`. */
function opticSpeedText(model, registry) {
  const mbps = opticSpeed(model, registry);
  if (!isNum(mbps)) return null;
  return mbps >= 1000 ? (mbps / 1000) + ' Gb/s' : mbps + ' Mb/s';
}

/** The model's own name, without the `sfp-` prefix the catalogue writes and the table drops. */
function opticName(model, registry) {
  if (!registry.has('transceiver', model)) return model;
  return registry.get('transceiver', model).model.replace(/^sfp(28|\+)?-/, '').toUpperCase();
}

function opticLabel(model, registry) {
  const speed = opticSpeedText(model, registry);
  return (speed === null ? '' : speed + ' ') + opticName(model, registry);
}

/**
 * The optic **pair** a candidate names: the head-end optic first, then the customer's.
 *
 * This used to print `active.cpeOptic` alone. For a duplex pair that is the whole truth - the same
 * model sits at both ends, and the label is unchanged - but a single-fibre (BiDi) pair is
 * cross-handed: 1000BASE-BX10-**U** at the head end launches 1310 nm and hears 1490 nm, and its
 * partner at the customer is the mirror image, so a row reading `1 Gb/s 1G-BX10-D` named the one
 * model that cannot be used at the head end. Two of them cannot hear each other at all, which is the
 * sentence `budget.pointToPoint` refuses that pair with - a purchase instruction that spells a pair
 * the engine refuses is worse than no label, because the candidate table is where the optic gets
 * bought from (and `rationale` quotes the label: "Chosen: ... 1 Gb/s 1G-BX10-D").
 *
 * The pair is named whole whenever the two ends differ, with one speed for the pair when both ends
 * run it ("1 Gb/s 1G-BX10-U / 1G-BX10-D"); the two ends' own labels are joined when they do not.
 * One model is still one name, so every duplex candidate reads exactly as it always has.
 */
function opticPairLabel(headEndOptic, cpeOptic, registry) {
  if (headEndOptic === cpeOptic) return opticLabel(headEndOptic, registry);
  const headSpeed = opticSpeedText(headEndOptic, registry);
  const cpeSpeed = opticSpeedText(cpeOptic, registry);
  if (headSpeed !== null && headSpeed === cpeSpeed) {
    return headSpeed + ' ' + opticName(headEndOptic, registry) + ' / ' + opticName(cpeOptic, registry);
  }
  return opticLabel(headEndOptic, registry) + ' / ' + opticLabel(cpeOptic, registry);
}

// The NAP ladder, smallest first: the units a branch point is actually sold in (`ports` counts
// CABLES - 8 drops and their feeder entry is 9 - the same field engine/network.js warns against).
//
// Every NAP row in the catalogue belongs here. The list is explicit rather than derived from the
// registry because synthesis must buy a NAP and not the 17-port `splitter-box-16` it ties on ports,
// nor a duct cabinet; but an explicit list drifts, and it did: `nap-12` and `nap-32` were added to the
// catalogue for exactly this path (gh#253, gh#259) and never reachable from it, so a twelve-drop site
// was still boxed as a `nap-16` with four ports unused and a 33-cable junction as a `nap-24` with a
// shortfall warning (gh#344). test/design-closure-ports.test.js drives a design at 13 and at 33
// cables, so the next NAP row that is added and not listed here fails a test instead of a BOM.
const CLOSURE_LADDER = ['nap-8', 'nap-12', 'nap-16', 'nap-24', 'nap-32'];

/**
 * The enclosure for a branch point: the smallest box that takes the cables that reach it **and**
 * holds the joint they make.
 *
 * The cables half is `ports`: every cable in a bundle enters the box (`splicesAtClosure` counts the
 * same way), so a 3-way node fed by 2 x 12F is six cables at the tray, not three - and it was bought
 * as a 9-port NAP-8 before the count existed.
 *
 * The joint half is `spliceCapacity`, and leaving it out of the choice put a box on the bill of
 * materials that `network.validate` then warned about. An active tree of eight houses chains
 * 24-fibre trunk cable through each house's closure, so the through-joint at the first house is
 * (24 + 24 + 2) / 2 = 25 splices, and the 24-splice nap-8 the ports rule picks for three cables is
 * one rung too small: the design bought eight of them, ranked the candidate `feasible`, and warned
 * on its own plant - while a `nap-12` (48 splices, 13 ports) in the same ladder would have taken it.
 *
 * Smallest box that takes the cables **and** the joint; when no row holds the joint, the one with
 * the most capacity that still takes the cables (a 144-fibre trunk joint is 216 splices and no NAP
 * holds it, so validate names the shortfall on the largest tray rather than on a smaller one); when
 * no row takes the cables at all, the largest, the rule `cableFor` follows for fibre count. A
 * junction too big for the catalogue is therefore still bought as the biggest NAP and
 * `network.validate` names the shortfall ("has N cables into M ports"), rather than the junction
 * being hidden behind a smaller dome.
 *
 * `splices` 0 is a builder that has not emitted its spans yet: the cables-only answer, which
 * `sizeClosures` replaces once every span exists and the joint can be counted.
 */
function closureForCables(cables, splices, registry) {
  const capacityOf = function (part) {
    return isNum(part.spliceCapacity) ? part.spliceCapacity : 0;
  };
  let best = null;
  let mostCapacity = null;
  let largest = null;
  for (const model of CLOSURE_LADDER) {
    if (!registry.has('closure', model)) continue;
    const part = registry.get('closure', model);
    if (!largest || part.ports > largest.ports) largest = part;
    if (part.ports < cables) continue;
    if (!mostCapacity || capacityOf(part) > capacityOf(mostCapacity) ||
        (capacityOf(part) === capacityOf(mostCapacity) && part.ports < mostCapacity.ports) ||
        (capacityOf(part) === capacityOf(mostCapacity) && part.ports === mostCapacity.ports &&
         cmpIds(part.model, mostCapacity.model) < 0)) {
      mostCapacity = part;
    }
    // A row with no splice tray holds no joint; `spliceCapacity` is the field `network.validate`
    // warns on, so it is the field this choice reads too.
    if (capacityOf(part) < splices) continue;
    if (!best || part.ports < best.ports ||
        (part.ports === best.ports && cmpIds(part.model, best.model) < 0)) best = part;
  }
  if (best) return best.model;
  if (mostCapacity) return mostCapacity.model;
  return largest ? largest.model : CLOSURE_LADDER[CLOSURE_LADDER.length - 1];
}

/**
 * The cables that enter each node, counted the way `splicesAtClosure` counts them: a span is
 * `bundles` cables and both of its ends take them.
 */
function cablesEntering(plant) {
  const cables = new Map();
  for (const span of plant.spans) {
    if (!network.isEntry(span)) continue;
    const count = span.bundles === undefined ? 1 : span.bundles;
    cables.set(span.from, (cables.get(span.from) || 0) + count);
    cables.set(span.to, (cables.get(span.to) || 0) + count);
  }
  return cables;
}

/**
 * The joint a box will make, which no builder can know while it is writing the box.
 *
 * A builder writes each closure before the spans that reach it exist - the box is what the span is
 * attached to - so it can size the ports by the cables and not the tray by the joint. This pass runs
 * once the plant has every span: the joint is counted by `network.splicesAtClosure`, the same reader
 * `network.validate` warns from, and the model is chosen again by `closureForCables`. A box a
 * builder named itself (not a row of the ladder) is left alone.
 */
function sizeClosures(plant, registry) {
  if (!plant || !Array.isArray(plant.nodes) || !Array.isArray(plant.spans)) return plant;
  const cables = cablesEntering(plant);
  for (const node of plant.nodes) {
    if (!node || node.type !== 'closure') continue;
    if (CLOSURE_LADDER.indexOf(node.model) === -1) continue;
    const splices = network.splicesAtClosure(node.id, plant.spans, registry);
    node.model = closureForCables(cables.get(node.id) || 0, splices, registry);
  }
  return plant;
}

// ---------------------------------------------------------------- plant builders

/** A customer-facing tree: active Ethernet, or a PON's distribution. */
function emitTerminalTree(plant, tree, cfg, registry) {
  const idOf = new Map();
  idOf.set(tree.rootId, cfg.rootPlantId);

  // A node sitting on the root's own coordinates is not a span away from it. A splitter site is a
  // house (the cluster's medoid), so the tree rooted there owns the house it stands on, and the MST
  // edge between the two measures 0 m. Emitted, the 1 m span floor turned that edge into a
  // distribution span carrying the whole cluster's fibres, and the BOM bought a 24-fibre drum for the
  // inside of one closure (gh#39). Contracted, the house hangs off the root like any other terminal
  // and is served by its own drop - which is what `street.routedTree` already does with a terminal
  // that snaps onto the root node.
  const root = tree.nodes.filter(function (n) { return n.isRoot; })[0];
  const onRoot = new Set();
  for (const node of tree.nodes) {
    if (!node.isRoot && root && node.lat === root.lat && node.lon === root.lon) onRoot.add(node.key);
  }
  // The feeder site the tree hangs from, for every node - a contracted node and a leaf both name it.
  function plantIdOf(key) {
    return onRoot.has(key) ? cfg.rootPlantId : idOf.get(key);
  }

  // Every edge's cable and bundle count, computed once. The box at each end is chosen by the cables
  // that enter it, so the count has to exist before the closures are created - and the span emitted
  // afterwards has to be the same cable, because two passes that re-derive it can disagree.
  const edgeRuns = tree.edges.map(function (edge) {
    const fibres = Math.max(cfg.minFibres, edge.terminals * cfg.fibresPerTerminal);
    const cable = cableForSpan(fibres, edge.lengthM, cfg.ladder, registry);
    return { edge: edge, fibres: fibres, cable: cable, bundles: Math.max(1, Math.ceil(fibres / cable.fiberCount)) };
  });
  const cablesAt = new Map();
  for (const run of edgeRuns) {
    cablesAt.set(run.edge.from, (cablesAt.get(run.edge.from) || 0) + run.bundles);
    cablesAt.set(run.edge.to, (cablesAt.get(run.edge.to) || 0) + run.bundles);
  }
  for (const node of tree.nodes) {
    // Every drop that hangs off the node is a cable in the box too.
    if (node.attachTerminals.length) cablesAt.set(node.key, (cablesAt.get(node.key) || 0) + node.attachTerminals.length);
  }

  for (const node of tree.nodes) {
    if (node.isRoot) continue;
    if (onRoot.has(node.key)) { idOf.set(node.key, cfg.rootPlantId); continue; }
    if (node.degree >= 2 || node.attachTerminals.length) {
      const id = cfg.prefix + 'c-' + node.key;
      const closure = {
        id: id, type: 'closure', model: closureForCables(cablesAt.get(node.key) || 0, 0, registry),
        lat: node.lat, lon: node.lon
      };
      // A closure is named after the house it stands on; a junction that stands on none is left
      // unnamed, so every reader falls back to the node id - the id `network.validate` and the
      // splice sheet already print. It used to be `'<terminal id> closure '`, the word the
      // validators print with a trailing space, so a junction read `closure "closure " has 34
      // cables into 26 ports` (gh#347), and the site closures borrowed the internal `dN` demand id
      // rather than the address label the same point is emitted under.
      const siteTerminal = node.attachTerminals[0];
      if (siteTerminal) {
        const site = cfg.pointById.get(siteTerminal);
        closure.name = (site && site.label) || siteTerminal;
      }
      plant.nodes.push(closure);
      idOf.set(node.key, id);
    } else {
      idOf.set(node.key, cfg.rootPlantId);
    }
  }

  for (const node of tree.nodes) {
    for (const terminalId of node.attachTerminals) {
      const point = cfg.pointById.get(terminalId);
      if (!point) continue;
      const ontId = cfg.prefix + 'ont-' + terminalId;
      plant.nodes.push({
        id: ontId, type: 'ont', model: cfg.terminalModel,
        name: point.label, lat: point.lat, lon: point.lon
      });
      const spur = tree.spurs.get(terminalId) || 0;
      const dropM = Math.max(1, round(spur, 1));
      plant.spans.push({
        id: cfg.prefix + 'drop-' + terminalId,
        from: idOf.get(node.key), to: ontId,
        // The drop is a span like any other, so it obeys the span rule. A hard-coded terminal cable
        // was right for a spur and wrong for a rural 400 m gap, where it bought 1-fibre drop cable on
        // a run nobody pulls one, and it ignored a ladder that stocks no drop rung. `cableForSpan` is
        // the one place the limit lives.
        cable: cableForSpan(cfg.terminalFibres, dropM, cfg.ladder, registry).model,
        lengthM: dropM,
        strands: cfg.terminalFibres === 1 ? [1] : [1, 2],
        purpose: cfg.dropPurpose,
        feedsOnts: 1,
        route: spur > 0 ? [{ lat: node.lat, lon: node.lon }, { lat: point.lat, lon: point.lon }] : null
      });
    }
  }

  for (const run of edgeRuns) {
    const edge = run.edge;
    const from = plantIdOf(edge.from);
    const to = plantIdOf(edge.to);
    // Both ends are the same place: the edge contracted onto the root is not a span, and charging it
    // is what bought the 24-fibre drum (gh#39).
    if (from === to) continue;
    plant.spans.push({
      id: cfg.prefix + 's-' + edge.from + '-' + edge.to,
      from: from, to: to,
      cable: run.cable.model,
      lengthM: edge.lengthM,
      // The span's capacity is every cable in the bundle; listing one cable's run hid the fibres
      // the second cable carries from the ledger and from the splice sheet.
      strands: strandList(run.fibres, run.cable.fiberCount * run.bundles),
      bundles: run.bundles,
      purpose: cfg.purpose,
      feedsOnts: edge.terminals,
      route: edge.route
    });
  }
}

/** The PON feeder: a tree to the splitter sites, each splitter on a short tail off its own closure. */
function emitFeederTree(plant, tree, cfg, registry) {
  const idOf = new Map();
  const closureOf = new Map();
  idOf.set(tree.rootId, cfg.rootPlantId);

  // The feeder's own cable count, for the same reason as the terminal tree: each site's closure is
  // chosen by the cables entering it - the feeder legs plus the 1 m splitter tail - not its degree.
  const edgeRuns = tree.edges.map(function (edge) {
    const fibres = Math.max(12, edge.terminals);
    // The span's own length, through the one chooser that reads it. `cableFor` matches on fibre count
    // alone, so this builder - the only one still calling it for a real span - bought the smallest
    // fitting rung of any kind: on `['g657a2-drop-12', 'g652d-loose-24']` a feeder between two splitter
    // sites bought flat drop over any distance, and `dropClassRefusals` then refused every candidate
    // with "add a distribution cable at 12 fibres or more to the ladder" - advice that ladder already
    // followed (gh#551, measured on `main` at 687f6fb: two sites 576.8 m apart, PON 1:8/1:16/1:32 all
    // `feasible: false` while the same span in an active tree correctly bought loose-24). The fix for
    // the terminal tree and the circuit landed in `cableForSpan`; the feeder never asked it.
    const cable = cableForSpan(fibres, edge.lengthM, cfg.ladder, registry);
    return { edge: edge, fibres: fibres, cable: cable, bundles: Math.max(1, Math.ceil(fibres / cable.fiberCount)) };
  });
  const cablesAt = new Map();
  for (const run of edgeRuns) {
    cablesAt.set(run.edge.from, (cablesAt.get(run.edge.from) || 0) + run.bundles);
    cablesAt.set(run.edge.to, (cablesAt.get(run.edge.to) || 0) + run.bundles);
  }
  for (const node of tree.nodes) {
    if (node.attachTerminals.length) cablesAt.set(node.key, (cablesAt.get(node.key) || 0) + 1);
  }
  const rootSited = tree.nodes.some(function (n) { return n.isRoot && n.attachTerminals.length; });
  // A site on the root has no edge, so its closure's incoming cable is the OLT's 1 m patch, and it
  // counts like any other cable entering a closure.
  if (rootSited) {
    const rootKey = tree.nodes.filter(function (n) { return n.isRoot; })[0].key;
    cablesAt.set(rootKey, (cablesAt.get(rootKey) || 0) + 1);
  }

  // A splitter site that snaps onto the root node - the head-end's own street vertex - is *attached*
  // to the root and has no tree edge, so the loop below used to `continue` past it: no closure, no
  // splitter, no tail, and `cfg.splitterPlantId` never learned the site. `buildPon` then read the
  // missing splitter as "this site did not resolve" and refused every candidate naming the houses as
  // unreachable. Measured on this engine with one site at the head-end vertex of a 333 m street and
  // two houses on it: `{"network": {...}}` answered `2 address(es) are not on the street network or
  // not reachable along it: d1, d2` while the same demand without a network designed at 416.4 m -
  // the straight-line provider lifts a medoid that sits on its splitter site to the 1 m span floor
  // (`euclidTree`), and this is the feeder half of the same rule. The OLT's 1 m patch into the
  // closure is emitted with the closure, because a closure hanging off no span is a second component,
  // not a plant.
  const rootNode = tree.nodes.filter(function (n) { return n.isRoot; })[0];
  let rootClosureId = null;

  function addSite(node, atRoot) {
    const closureId = cfg.prefix + 'fc-' + node.key;
    plant.nodes.push({
      id: closureId, type: 'closure', model: closureForCables(cablesAt.get(node.key) || 0, 0, registry),
      name: 'Feeder closure', lat: node.lat, lon: node.lon
    });
    closureOf.set(node.key, closureId);
    // The root keeps the head-end as its plant id: an edge leaving it is the OLT's own cable, and
    // the patch below is the only span that lands in this closure.
    if (!atRoot) idOf.set(node.key, closureId);
    if (node.attachTerminals.length) {
      const splitterId = cfg.prefix + 'spl-' + node.key;
      plant.nodes.push({
        id: splitterId, type: 'splitter', model: cfg.splitterModel,
        name: cfg.splitterName, lat: node.lat, lon: node.lon
      });
      plant.spans.push({
        id: cfg.prefix + 'tail-' + node.key, from: closureId, to: splitterId,
        // A 1 m single-fibre tail is a span like any other, so its cable comes from the caller's
        // ladder through the same rule; the hard-coded drop model billed a ladder that excludes drop
        // cable for a product it does not stock, the defect `cableForDistribution` now refuses to
        // repeat. The default ladder lists the drop rung, so an ordinary design is unchanged.
        cable: cableForSpan(1, 1, cfg.ladder, registry).model,
        lengthM: 1, strands: [1], purpose: 'splitter-tail', feedsOnts: 0
      });
      cfg.splitterPlantId.set(node.attachTerminals[0], splitterId);
    }
    return closureId;
  }

  for (const node of tree.nodes) {
    if (!node.isRoot) { addSite(node, false); continue; }
    if (!rootSited) continue;
    rootClosureId = addSite(node, true);
  }

  if (rootClosureId) {
    // The patch is a real span, so it is billed like one - the same 12-fibre floor `euclidTree`
    // applies to the root's own 1 m edge into a site that stands on it.
    const patch = cableFor(12, cfg.ladder, registry);
    // The head end's own gap to the street, when the exchange is set back from it. `attachHeadEnd`
    // charges that gap to every edge that leaves the root; a site standing on the root's own street
    // vertex leaves by no edge, so this patch is the one cable out of the OLT and it crosses the gap
    // like any other cable does. Emitted at a hard-coded 1 m on the note that "the gap is 0 m" -
    // true only when the exchange stands on the street - an exchange 200.151 m up its own drive
    // answered `feasible` with a 1 m feeder and the same `cableM` as the on-street design: 200 m of
    // duct missing from the BOM and nothing in the report saying so. `streetTree` measures the gap
    // as `rootSpurM`; a tree that never snapped a head end (`euclidTree`) has none and keeps the
    // 1 m floor, because without a graph there is no kerb to be set back from.
    const gapM = isNum(tree.rootSpurM) && tree.rootSpurM > 0 ? round(tree.rootSpurM, 2) : 0;
    const headEnd = plant.nodes.filter(function (n) { return n.id === cfg.rootPlantId; })[0];
    plant.spans.push({
      id: cfg.prefix + 'f-' + rootNode.key + '-self',
      from: cfg.rootPlantId, to: rootClosureId,
      cable: patch.model, lengthM: Math.max(1, gapM), bundles: 1,
      strands: strandList(12, patch.fiberCount), purpose: 'feeder',
      feedsSplitters: rootNode.attachTerminals.length,
      // The gap is the line from the exchange to the street vertex it snapped to; a 0 m gap has no
      // geometry to draw - the same reading a 0 m spur's drop gets.
      route: gapM > 0 && headEnd
        ? [{ lat: headEnd.lat, lon: headEnd.lon }, { lat: rootNode.lat, lon: rootNode.lon }]
        : null
    });
  }

  for (const run of edgeRuns) {
    const edge = run.edge;
    plant.spans.push({
      id: cfg.prefix + 'f-' + edge.from + '-' + edge.to,
      from: idOf.get(edge.from), to: idOf.get(edge.to),
      cable: run.cable.model,
      lengthM: edge.lengthM,
      // Capacity is every cable in the bundle, the same rule as the distribution tree above.
      strands: strandList(run.fibres, run.cable.fiberCount * run.bundles),
      bundles: run.bundles,
      purpose: 'feeder',
      feedsSplitters: edge.terminals,
      route: edge.route
    });
  }
}

function headEndNode(opts, technology, opticModel) {
  const pon = technology === 'pon';
  return {
    id: 'n-headend',
    type: pon ? 'olt' : 'headend',
    model: pon ? opts.pon.olt : (opticModel || opts.active.headEndOptic),
    name: opts.headEnd.name || (pon ? 'OLT' : 'Head-end'),
    lat: opts.headEnd.lat,
    lon: opts.headEnd.lon
  };
}

function buildActiveTree(demand, opts, registry, optic, graph) {
  const active = Object.assign({}, opts.active, optic);
  const plant = { name: 'Active tree', nodes: [headEndNode(opts, 'active', active.headEndOptic)], spans: [] };
  const tree = graph
    ? streetTree(graph, opts.headEnd, demand.points, opts, true)
    : euclidTree(opts.headEnd, demand.points, opts.routeFactor);
  // One strand a terminal for a single-fibre (BiDi) pair, two for duplex: a BiDi circuit rides one
  // fibre both ways, so a tree of eight BiDi ONTs is an eight-strand trunk, not sixteen, and every
  // drop is one-fibre cable (gh#1020's `link` half; this builder still assumed duplex).
  const strands = opticStrands.strandsFor(active.headEndOptic, active.cpeOptic, registry);

  emitTerminalTree(plant, tree, {
    rootPlantId: 'n-headend',
    prefix: '',
    pointById: new Map(demand.points.map(function (p) { return [p.id, p]; })),
    terminalModel: active.cpeOptic,
    terminalFibres: strands,
    fibresPerTerminal: strands,
    minFibres: strands,
    distribution: false,
    purpose: 'tree',
    dropPurpose: 'drop',
    ladder: opts.ladder
  }, registry);

  return finalise(plant, opts, registry, 'active-tree', {
    label: 'Active Ethernet over a shared cable tree, ' +
      opticPairLabel(active.headEndOptic, active.cpeOptic, registry),
    settings: { optic: active.cpeOptic, headEndOptic: active.headEndOptic, speedMbps: opticSpeed(active.cpeOptic, registry) },
    unresolved: tree.unresolved,
    // The refusal names the address, so the builder hands over the points it was given (gh#355).
    points: demand.points
  });
}

function buildActiveHomeRun(demand, opts, registry, optic, graph) {
  const active = Object.assign({}, opts.active, optic);
  const plant = { name: 'Active home-run', nodes: [headEndNode(opts, 'active', active.headEndOptic)], spans: [] };
  const unresolved = [];
  // One strand a customer for a single-fibre (BiDi) pair, two for duplex: the circuit rides one fibre
  // both ways, so a home-run is one-fibre drop cable and one strand on the span (gh#1020's `link`
  // half; this builder hard-coded the duplex pair and billed two strands per customer).
  const strands = opticStrands.strandsFor(active.headEndOptic, active.cpeOptic, registry);

  if (graph) {
    const rootSnap = street.snap(graph, opts.headEnd, { maxSnapM: opts.maxSnapM });
    if (!rootSnap) throw new Error('the head-end is more than ' + opts.maxSnapM + ' m from the street network');
    const spt = street.dijkstra(graph, rootSnap.nodeId);
    demand.points.forEach(function (point, i) {
      const snapped = street.snap(graph, point, { maxSnapM: opts.maxSnapM });
      if (!snapped) { unresolved.push(point.id); return; }
      const path = street.routePath(graph, rootSnap.nodeId, snapped.nodeId, spt);
      if (!path) { unresolved.push(point.id); return; }
      plant.nodes.push({
        id: 'n-ont-' + point.id, type: 'ont', model: active.cpeOptic,
        name: point.label, lat: point.lat, lon: point.lon
      });
      // Every customer on this topology has their own cable out of the exchange, so each one crosses
      // the head end's own gap to the street - it is the one site whose gap no drop span carries.
      const rootGapM = rootSnap.spurM;
      const lengthM = Math.max(1, round(path.lengthM + rootGapM + snapped.spurM, 1));
      const route = (rootGapM > 0
        ? [{ lat: opts.headEnd.lat, lon: opts.headEnd.lon }]
        : []).concat(path.route, [{ lat: point.lat, lon: point.lon }]);
      plant.spans.push({
        id: 's-' + (i + 1), from: 'n-headend', to: 'n-ont-' + point.id,
        // The drop/ladder rule is `cableForSpan`'s. Restating it here as a magic 300 and a hard-coded
        // model ignored the caller's ladder, so a design could be billed for a cable it excluded.
        cable: cableForSpan(strands, lengthM, opts.ladder, registry).model,
        lengthM: lengthM, strands: strandList(strands, strands), purpose: 'home-run', feedsOnts: 1,
        route: route
      });
    });
  } else {
    demand.points.forEach(function (point, i) {
      const lengthM = Math.max(1, round(distanceM(opts.headEnd, point, opts.routeFactor), 1));
      plant.nodes.push({
        id: 'n-ont-' + point.id, type: 'ont', model: active.cpeOptic,
        name: point.label, lat: point.lat, lon: point.lon
      });
      plant.spans.push({
        id: 's-' + (i + 1), from: 'n-headend', to: 'n-ont-' + point.id,
        cable: cableForSpan(strands, lengthM, opts.ladder, registry).model,
        lengthM: lengthM, strands: strandList(strands, strands), purpose: 'home-run', feedsOnts: 1,
        route: [{ lat: opts.headEnd.lat, lon: opts.headEnd.lon }, { lat: point.lat, lon: point.lon }]
      });
    });
  }

  return finalise(plant, opts, registry, 'active-home-run', {
    label: 'Active Ethernet, one cable per customer, ' +
      opticPairLabel(active.headEndOptic, active.cpeOptic, registry),
    settings: { optic: active.cpeOptic, headEndOptic: active.headEndOptic, speedMbps: opticSpeed(active.cpeOptic, registry) },
    unresolved: unresolved,
    points: demand.points
  });
}

/**
 * The splitter part a split ratio is looked up as.
 *
 * One name in one place. The search, the "skipped" note and the refusal that names what was missing
 * all spell the part, and they disagreed: for `pon: { ratios: [3] }` the note said
 * `plc-1x3-sca` while the refusal thrown when nothing was left said only `no candidate topology
 * could be built for technology "pon"` - the caller's ratio blamed on the estate, with the one
 * fact that explains it (the part does not exist) already written down and thrown away.
 */
function splitterModelFor(ratio) {
  return 'plc-1x' + ratio + '-sca';
}

function buildPon(demand, opts, registry, ratio, graph) {
  const splitterModel = splitterModelFor(ratio);
  if (!registry.has('splitter', splitterModel)) return null;

  const factor = opts.routeFactor;
  const clustered = clusterPoints(demand.points, opts.headEnd, ratio, opts.pon.maxDropM, factor, opts.kmeansIterations);
  const clusters = clustered.clusters;

  const plant = { name: 'PON 1:' + ratio, nodes: [headEndNode(opts, 'pon')], spans: [] };
  const splitterPlantId = new Map();
  const unresolved = [];
  // Properties whose routed run from their splitter site is longer than the caller's drop limit. Only
  // a routed tree can produce one: without a graph the length the clustering measured *is* the length
  // the design quotes, and a cluster inside the limit is already inside it.
  const dropOverruns = [];
  const pointById = new Map(demand.points.map(function (p) { return [p.id, p]; }));
  const sitePoints = clusters.map(function (cluster, i) {
    const centre = cluster.centre;
    return { id: 'site-' + (i + 1), label: 'Splitter site ' + (i + 1), lat: centre.lat, lon: centre.lon };
  });

  // Feeder: head-end to a closure at every splitter site, each splitter on a 1 m tail.
  const feeder = graph
    ? streetTree(graph, opts.headEnd, sitePoints, opts, true)
    : euclidTree(opts.headEnd, sitePoints, factor);
  // A site that cannot be reached means the *houses it serves* cannot be served, so report those:
  // telling a planner "site-2 is unresolved" when they typed forty addresses names the wrong thing.
  for (const id of feeder.unresolved) {
    const index = sitePoints.findIndex(function (site) { return site.id === id; });
    if (index >= 0) clusters[index].members.forEach(function (member) { unresolved.push(member.id); });
    else unresolved.push(id);
  }

  emitFeederTree(plant, feeder, {
    rootPlantId: 'n-headend',
    prefix: '',
    splitterModel: splitterModel,
    splitterName: 'Splitter 1:' + ratio,
    splitterPlantId: splitterPlantId,
    ladder: opts.ladder
  }, registry);

  // Distribution: one tree per cluster, rooted at its splitter.
  clusters.forEach(function (cluster, i) {
    const sitePoint = sitePoints[i];
    const members = cluster.members;
    if (!members.length) return;

    let rootPlantId = splitterPlantId.get(sitePoint.id);
    if (!rootPlantId) {
      // The site did not resolve (no street within reach): name the houses it was meant to serve.
      members.forEach(function (member) { unresolved.push(member.id); });
      return;
    }

    const tree = graph
      ? streetTree(graph, sitePoint, members, opts)
      : euclidTree(sitePoint, members, factor);
    unresolved.push.apply(unresolved, tree.unresolved);
    if (graph) {
      for (const run of terminalRuns(tree)) {
        if (run[1] > opts.pon.maxDropM + 1e-6) {
          dropOverruns.push({ id: run[0], lengthM: round(run[1], 1) });
        }
      }
    }

    emitTerminalTree(plant, tree, {
      rootPlantId: rootPlantId,
      prefix: 'd' + (i + 1) + '-',
      pointById: pointById,
      terminalModel: opts.pon.ont,
      terminalFibres: 1,
      fibresPerTerminal: 1,
      minFibres: 1,
      distribution: true,
      purpose: 'distribution',
      dropPurpose: 'drop',
      ladder: opts.ladder
    }, registry);
  });

  return finalise(plant, opts, registry, 'pon', {
    label: 'PON 1:' + ratio + ' with ' + clusters.length + ' splitter site(s)',
    settings: { ratio: ratio, splitters: clusters.length, maxDropM: opts.pon.maxDropM },
    unresolved: unresolved,
    dropOverruns: dropOverruns,
    points: demand.points
  });
}

// ---------------------------------------------------------------- evaluation

function bomOf(plant, registry, opts) {
  // **One purchase calculation, asked for rather than repeated.** This function used to price the
  // design's own model totals itself - `cableToBuy` on a per-model route rounded to a tenth of a
  // metre - while `/bom`, the print page and the project budget price the *same* plant span by span
  // through `length.billOfMaterials`. Two arithmetics for one purchase order disagree at the
  // margins: measured on the 4 x 4 grid of `test/design-bom-agrees.test.js`, the design quoted
  // `metrics.designM` 1028.4 where the BOM of the plant it hands back quoted 1028.3 (and on a 40-house
  // estate, 2526.4 against 2526.27). The design length is the number a candidate is read on before it
  // is applied, so a caller who is quoted 1028.4 and then orders 1028.3 is reading two answers to one
  // question - and a tenth of a metre is enough to change a drum when the total lands on a boundary.
  //
  // The BOM is the authority because SPEC section 5 defines the purchase there, and one
  // implementation is what #157 (splice and closure reserves, which an auto-designed span does not
  // declare yet) has to change in one place. Only `routeM` and `fibreMetres` are this function's own:
  // the objective is fibre-metres, which no BOM row states.
  const bom = lengthModule.billOfMaterials(plant, registry, { overlengthPct: opts.overlengthPct });
  const routeByModel = new Map();
  let fibreMetres = 0;
  for (const span of plant.spans) {
    const cable = registry.get('cable', span.cable);
    const bundles = span.bundles || 1;
    // Cable is priced roughly with its fibre count, so the objective is fibre-metres, not metres: a
    // 24-fibre trunk is not the same purchase as a 12-fibre distribution run of the same length.
    fibreMetres += span.lengthM * bundles * cable.fiberCount;
    routeByModel.set(cable.model, round((routeByModel.get(cable.model) || 0) + span.lengthM * bundles, 1));
  }
  const lines = bom.byCable.map(function (row) {
    return {
      model: row.model,
      label: row.label,
      fiberCount: row.fiberCount,
      routeM: routeByModel.get(row.model) || 0,
      designM: row.designM,
      // The drum the span calculation actually used, resolved by the BOM: the cable's own, then the
      // caller's, then the engine's 2000 m - so a row cannot state a reel that was not priced.
      drumM: row.drumM,
      drums: row.drums,
      purchaseM: row.purchaseM,
      spareM: row.spareM
    };
  }).sort(function (a, b) { return cmpIds(a.model, b.model); });

  const cableM = round(lines.reduce(function (n, l) { return n + l.routeM; }, 0), 1);
  // Two places, the precision the BOM's own rows carry, so the design's total *is* the total of the
  // rows `/bom` answers with rather than a re-rounding of them.
  const designM = round(lines.reduce(function (n, l) { return n + l.designM; }, 0), 2);
  return { lines: lines, cableM: cableM, designM: designM, fibreMetres: round(fibreMetres, 1) };
}

/**
 * Spans the built plant puts on drop cable outside the drop class, one sentence per shape.
 *
 * `cableForSpan` already sends a span to the ladder above 300 m and to a rung its fibres fit (any
 * catalogued drop, or a rung of two fibres or fewer); when the ladder has nothing there, `cableFor`
 * answers with its largest rung, and when that rung is a drop cable the
 * span is built anyway. `link.cableForFibres` refuses the same shape for a circuit. Here the span
 * exists in the plant, so the refusal reads it back rather than guessing: the sentence names the
 * span, the length or fibre count that left the class, and the rung the caller has to add.
 *
 * One sentence per shape, not per span: a 40-house feeder is a dozen of them, and a reason list that
 * repeats one failure buries the other reasons (the same rule `evaluate` applies to ONT failures).
 */
function dropClassRefusals(plant, registry) {
  const seen = new Set();
  const out = [];
  for (const span of plant.spans) {
    const cable = registry.get('cable', span.cable);
    if (!cableClass.isDropCable(cable)) continue;
    const bundles = span.bundles || 1;
    const fibres = span.strands ? span.strands.length : 0;
    const addRung = 'add a distribution cable at 12 fibres or more to the ladder';
    if (bundles > 1) {
      const key = 'bundle:' + cable.model + ':' + fibres;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push('the cable ladder names no cable that carries ' + fibres + ' fibres: ' + cable.model +
        ' is a ' + cable.fiberCount + '-fibre drop cable, and a span is not built by bundling drop ' +
        'cable - ' + span.id + ' needs ' + fibres + ' fibres over ' + span.lengthM + ' m; ' + addRung);
    } else if (span.lengthM > DROP_CABLE_MAX_M) {
      const key = 'long:' + cable.model;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push('the cable ladder names no cable that carries ' + span.lengthM + ' m: ' + cable.model +
        ' is a ' + cable.fiberCount + '-fibre drop cable and drop cable is the last leg, at most ' +
        DROP_CABLE_MAX_M + ' m - ' + span.id + ' is ' + span.lengthM + ' m; ' + addRung);
    }
  }
  return out;
}

/**
 * Spans the ladder's ceiling turns into parallel cables, said out loud (gh#280).
 *
 * `cableFor` answers with the ladder's LARGEST cable when nothing in it carries the fibres, and every
 * builder reads that as `bundles = ceil(fibres / fiberCount)` (SPEC 5). Bundling is a real answer - a
 * 20-fibre span over a ladder of 12s is two cables - but it was never said, so a 108-house active
 * tree's trunk came out as 2 x g652d-loose-144 - 216 strands on 288 fibres of cable - and the candidate
 * table, the warnings and the notes were all silent. The ranking then priced a plant nobody could see
 * was parallel.
 *
 * This reports the shape and changes no number: raising DEFAULT_LADDER to the catalogue's 216/288
 * rungs re-ranks every candidate (the same decision gh#155 owes for `g657a2-drop-4`), and a sentence
 * cannot be wrong about a plant. One sentence per plant, naming the widest bundled span and the rung
 * that would carry it as one cable - a taper is a dozen near-identical sentences otherwise, and the
 * remedy is the same rung for all of them.
 *
 * A bundled DROP span is skipped: `dropClassRefusals` already refuses that shape by name, and two
 * sentences about the same metres read as two faults.
 */
function ladderShortfalls(plant, registry, ladder) {
  let largest = null;
  for (const model of ladder) {
    if (!registry.has('cable', model)) continue;
    const cable = registry.get('cable', model);
    if (!largest || cable.fiberCount > largest.fiberCount ||
        (cable.fiberCount === largest.fiberCount && cmpIds(cable.model, largest.model) < 0)) {
      largest = cable;
    }
  }
  if (!largest) return [];
  let bundled = 0;
  let widest = null;
  for (const span of plant.spans) {
    const bundles = span.bundles || 1;
    if (bundles < 2) continue;
    if (cableClass.isDropCable(registry.get('cable', span.cable))) continue;
    const strands = span.strands ? span.strands.length : 0;
    bundled++;
    if (!widest || strands > widest.strands ||
        (strands === widest.strands && cmpIds(span.id, widest.id) < 0)) {
      widest = { id: span.id, strands: strands, bundles: bundles, cable: span.cable };
    }
  }
  if (!bundled || !widest) return [];
  return [bundled + ' span' + (bundled === 1 ? '' : 's') + ' carr' + (bundled === 1 ? 'ies' : 'y') +
    " more strands than the cable ladder's largest cable, " + largest.model + ' (' + largest.fiberCount +
    ' fibres), so ' + (bundled === 1 ? 'it is' : 'they are') + ' bought as parallel cables - the widest, ' +
    widest.id + ', carries ' + widest.strands + ' strands as ' + widest.bundles + ' x ' + widest.cable +
    '; supply a rung of at least ' + widest.strands + ' fibres in `ladder` to pull it as one cable'];
}

/**
 * The names a prepared demand point carries, by its id.
 *
 * `unresolved` is a list of ids - `demand.prepare` numbers the rows it accepted `d1`, `d2`, ... - and
 * those ids are the one thing a planner never typed. A row's label is what the canvas names the node
 * with, and when the row carries no label `prepare` has already fallen back to its address and then to
 * `point n`, so the map is never empty for a point that reached the design.
 */
function pointNames(points) {
  const names = new Map();
  if (!Array.isArray(points)) return names;
  points.forEach(function (point) {
    if (!point || typeof point.id !== 'string') return;
    if (typeof point.label === 'string' && point.label !== '') names.set(point.id, point.label);
    else if (typeof point.address === 'string' && point.address !== '') names.set(point.id, point.address);
  });
  return names;
}

/**
 * An unresolved entry as the refusal prints it: the address the planner sent, then the importer's id.
 *
 * The first sentence a candidate gets back is printed alone in the candidate table
 * (`web/app.js` shows `reasons[0]`), so it has to be readable on its own - `1 address(es) are not on
 * the street network or not reachable along it: d2` named a row nobody can find in a four-hundred-line
 * CSV, nor on a canvas where every resolved house is its label (gh#355). The label is JSON-quoted so a
 * quote in a property name cannot end the name early, and the id is kept in parentheses because it is
 * the one key an API caller greps the demand response for - the rule `capacity()` uses for a splitter
 * site, and gh#347 for a closure.
 */
function unresolvedName(id, names) {
  const label = names.get(id);
  if (label === undefined || label === null || String(label) === id) return String(id);
  return JSON.stringify(String(label)) + ' (' + id + ')';
}

function evaluate(plant, opts, registry, meta) {
  const structural = network.validate(plant, registry);
  // A plant's ends are named by its technology: a PON has ONTs and a G.984 class, an active plant
  // has customer optics and an optic pair's own loss budget. The plant-level sentences below are
  // shared by both, so they take their nouns here instead of assuming the PON (gh#653).
  const p2p = String(meta.technology).indexOf('active') === 0;
  const budgets = network.allOntBudgets(plant, registry, { marginDb: opts.marginDb, direction: 'down' });
  // The other half of every link over this ODN. A PON is two links over one loss - the ONT launches
  // into the OLT receiver at 1310 nm, 0.35 dB/km, the more lossy wavelength - and the upstream
  // verdict was never asked for here, so a candidate whose every ONT was `ok` downstream and `fail`
  // upstream was ranked, costed and offered as the best design (#185). It is reported, not gated:
  // no PON class floor is modelled (only the ceiling), so making it part of `feasible` would empty
  // auto-design for an ordinary short-feed estate - a decision #111/#185 still owes, not one a report
  // makes in passing.
  const upstream = network.allOntBudgets(plant, registry, { marginDb: opts.marginDb, direction: 'up' });
  const upstreamFailures = upstream.filter(function (b) { return b.result && b.result.verdict === 'fail'; });

  const failures = budgets.filter(function (b) { return b.error || (b.result && b.result.verdict === 'fail'); });
  const headrooms = budgets.filter(function (b) { return b.result && isNum(b.result.headroomDb); })
    .map(function (b) { return b.result.headroomDb; });

  // The launch-window band (#111). Overload is judged at the floor of the OLT's window, so these ONTs
  // pass - and they pass only while every line card that lands in the chassis is a cold one. The
  // verdict stays where SPEC §4 puts it; the report must not stay silent about the band, and a
  // synthesised plan is the last place it is cheap to say so.
  const hotLaunch = budgets.filter(function (b) { return b.result && b.result.launchWindowPad; });

  // The other verdict that is not a failure and not a clean pass. `marginal` exists because a design
  // inside 2 dB of its margin, or with under 1 dB of class budget left, is a decision rather than a
  // sign-off (`docs/SPEC.md` §4) - and the report counted neither it nor its number, so a synthesised
  // plan whose ONTs all landed in the band was offered as `feasible` and ranked as the best design with
  // nothing said. `marginalReasonFor` in `budget.js` supplies the sentence; this counts the ONTs and
  // reports the tightest, once for the plant, the way `launchWindowNote` does for the band.
  const marginalOnts = budgets.filter(function (b) { return b.result && b.result.verdict === 'marginal'; });

  const bom = bomOf(plant, registry, opts);
  const closures = plant.nodes.filter(function (n) { return n.type === 'closure'; }).length;
  const splitters = plant.nodes.filter(function (n) { return n.type === 'splitter'; }).length;
  const onts = plant.nodes.filter(function (n) { return n.type === 'ont'; }).length;
  const splices = plant.nodes.reduce(function (n, node) {
    if (node.type === 'closure') return n + 1;
    if (node.type === 'splitter') return n + 1;
    return n;
  }, 0);

  const reasons = [];
  const unresolved = meta.unresolved || [];
  if (unresolved.length) {
    const names = pointNames(meta.points);
    reasons.push(unresolved.length + ' address(es) are not on the street network or not reachable along it: ' +
      unresolved.slice(0, 5).map(function (id) { return unresolvedName(id, names); }).join(', ') +
      (unresolved.length > 5 ? ', ...' : ''));
  }
  // The caller's drop limit is a promise, and with a graph supplied the promise is a routed distance.
  // Clustering measures straight line - a coverage question - so it can group two houses the streets
  // put 800 m apart into one site; the built tree is the only place the routed distance exists, and
  // the BOM then quietly buys the distribution cable for it. A house over the limit refuses the
  // candidate by address, the rule the unreachable-address sentence follows, so the ranking can offer
  // a tighter ratio instead of signing off a number the caller's limit rules out (gh#810).
  const overruns = meta.dropOverruns || [];
  if (overruns.length) {
    const names = pointNames(meta.points);
    const limit = meta.settings ? meta.settings.maxDropM : null;
    reasons.push(overruns.length + ' drop(s) are further than pon.maxDropM ' + limit + ' m along the ' +
      'street: ' + overruns.slice(0, 5).map(function (o) {
        return unresolvedName(o.id, names) + ' ' + o.lengthM.toFixed(1) + ' m from its splitter site';
      }).join(', ') + (overruns.length > 5 ? ', ...' : '') +
      ' - the limit follows the route when a network is supplied');
  }
  if (!structural.ok) Array.prototype.push.apply(reasons, structural.errors);
  // The plant may be built, budgeted and still wrong in a way no validator clause covers: a span
  // longer than a drop, or carrying more fibres than its cable, that the ladder answered with drop
  // cable because `cableFor` falls back to the largest rung. That is how a 494.8 m feeder came out as
  // six bundled 2-fibre drop cables and ranked `ok` (gh#127). Drop cable is the last leg: at most
  // `DROP_CABLE_MAX_M` and one cable. The fibre count is the rung's (`cableForDistribution` only
  // takes a drop that carries the span's fibres), so a drop span is over-fibred or bundled only when
  // the largest rung answered a span nothing in the ladder fits. A span outside the class is a
  // candidate refusal naming the rung that cannot buy it - not a silent BOM of drums nobody pulls.
  Array.prototype.push.apply(reasons, dropClassRefusals(plant, registry));
  // The ladder ceiling, reported rather than refused: it is a purchase shape, not a contradiction.
  const shortfalls = ladderShortfalls(plant, registry, opts.ladder);
  failures.slice(0, 5).forEach(function (f) {
    reasons.push((f.name || f.ont) + ': ' + (f.error || (f.result && f.result.reasons.join('; '))));
  });
  if (failures.length > 5) {
    const more = failures.length - 5;
    // The PON sentence is fixed text ('ONT(s)'); an active plant names its customer optics, and a
    // single overflow row is singular (gh#653).
    reasons.push('and ' + more + ' more ' +
      (p2p ? 'customer optic' + (more === 1 ? '' : 's') : 'ONT(s)') + ' failing');
  }

  const metrics = {
    onts: onts,
    spans: plant.spans.length,
    closures: closures,
    splitters: splitters,
    splices: splices,
    cableM: bom.cableM,
    fibreMetres: bom.fibreMetres,
    designM: bom.designM,
    worstHeadroomDb: headrooms.length ? Math.min.apply(null, headrooms) : null,
    launchWindowOnts: hotLaunch.length,
    marginalOnts: marginalOnts.length,
    upstreamFailOnts: upstreamFailures.length,
    bestHeadroomDb: headrooms.length ? Math.max.apply(null, headrooms) : null,
    longestRunM: plant.spans.reduce(function (n, s) { return Math.max(n, s.lengthM); }, 0),
    drums: bom.lines.reduce(function (n, l) { return n + l.drums; }, 0)
  };

  let cost = null;
  let costBreakdown = null;
  const unpricedCable = [];
  const unpricedTerms = [];
  // Terms a caller *did* price that this design still cannot put a number on: a finite price times
  // the drums it buys can leave the range a double holds, and a sum of finite terms can do the same.
  // Recorded by name, like the unpriced terms beside them, because `synthesise` refuses the request
  // once every candidate has been built.
  const costOverflows = [];
  if (opts.costs) {
    // Every cable the BOM builds with must carry a price. A model that leaves one out is not a
    // money model - charging it 0 makes the design that uses it look free - so the models are
    // collected here and `synthesise` refuses the request once every candidate has been built,
    // naming all of them rather than the first one met.
    //
    // Cable is priced on `purchaseM`, not `designM`: drums are bought whole and rounded once per
    // model (SPEC §5), so the metres nobody sells are metres somebody pays for. Pricing the design
    // length quoted three drums as 1.4 km of cable and let the money ranking disagree with the BOM
    // it had just built. `designM` stays the length metric; `cost` is what the purchase order says.
    let cableCost = 0;
    for (const line of bom.lines) {
      const perM = opts.costs.cablePerM[line.model];
      if (perM === undefined) { unpricedCable.push(line.model); continue; }
      const priced = perM * line.purchaseM;
      // `1e308/m x 2000 m` is Infinity: a price `costModel` accepted as a finite non-negative number
      // still prices this purchase past what a double holds. The term is named with the figure it
      // multiplied, because the price is what the caller has to lower - the metres are the design.
      if (!isFinite(priced)) {
        costOverflows.push('costs.cablePerM["' + line.model + '"] x ' + line.purchaseM + ' m is Infinity');
        continue;
      }
      cableCost += priced;
    }
    if (!isFinite(cableCost)) {
      costOverflows.push('the priced cable (each model is finite, their sum is Infinity)');
    }
    // A term the model does not price is not a term that costs nothing. The three labour/parts terms
    // are optional on the shape, and a missing one was multiplied by its count as 0 - so a cable-only
    // model answered `objective: "cost"`, `cost: 5400` for a 20-house estate whose priced total is
    // 8488 (23 closures at 120, 26 splices at 8, 3 splitters at 40 = 3088 unpriced), with
    // `costBreakdown.closures: 0` naming a price the caller never gave. That is the same default a
    // missing attenuation or an unpriced cable is refused for (SPEC 8), on the one number a money
    // ranking is bought on. A term the design actually builds is collected and `synthesise` refuses
    // the request; a term with a zero count needs no price, because the design never uses it.
    const spliceCost = isNum(opts.costs.splice) ? opts.costs.splice * splices : 0;
    const closureCost = isNum(opts.costs.closure) ? opts.costs.closure * closures : 0;
    const splitterCost = isNum(opts.costs.splitter) ? opts.costs.splitter * splitters : 0;
    if (splices > 0 && !isNum(opts.costs.splice)) unpricedTerms.push('splice');
    if (closures > 0 && !isNum(opts.costs.closure)) unpricedTerms.push('closure');
    if (splitters > 0 && !isNum(opts.costs.splitter)) unpricedTerms.push('splitter');
    // The three counted terms are the same multiplication as cable: `1e308` a splice over 26 splices
    // is Infinity, and the count is the design's, so only the price can be fixed.
    const counted = [
      { field: 'costs.splice', value: spliceCost, count: splices },
      { field: 'costs.closure', value: closureCost, count: closures },
      { field: 'costs.splitter', value: splitterCost, count: splitters }
    ];
    for (const term of counted) {
      if (term.count > 0 && !isFinite(term.value)) {
        costOverflows.push(term.field + ' x ' + term.count + ' is Infinity');
      }
    }
    const pricedTotal = cableCost + spliceCost + closureCost + splitterCost;
    if (!isFinite(pricedTotal) && isFinite(cableCost) && isFinite(spliceCost) &&
        isFinite(closureCost) && isFinite(splitterCost)) {
      costOverflows.push('the priced total (each term is finite, their sum is Infinity)');
    }
    if (unpricedCable.length || unpricedTerms.length || costOverflows.length) {
      cost = null;
    } else {
      // A ranked-by-money verdict without its terms is as unreviewable as a budget without its
      // breakdown (SPEC §4): report the cable, splice, closure and splitter terms and their sum.
      cableCost = round(cableCost, 2);
      cost = round(cableCost + spliceCost + closureCost + splitterCost, 2);
      costBreakdown = {
        cable: cableCost,
        splices: round(spliceCost, 2),
        closures: round(closureCost, 2),
        splitters: round(splitterCost, 2),
        total: cost
      };
    }
  }
  metrics.cost = cost;
  metrics.costBreakdown = costBreakdown;
  // Which cost terms the model left unsaid. Not a price and never read as one: `synthesise` refuses
  // the request rather than rank on a total that is missing a term, and the breakdown is null for the
  // same candidate, so nothing downstream can read `closures: 0` as a free closure again.
  metrics.costUnpriced = Array.from(new Set(unpricedTerms)).sort();

  // One sentence for the upstream direction, built from the rows rather than per ONT - a design of 300
  // drops that repeated the same failure 300 times would be unreadable. The sentence lives in
  // `budget.upstreamNote` beside the band note, because the printed plan needs the same one and two
  // copies of a paragraph this specific drift apart.
  const upstreamReport = budgetModule.upstreamNote(upstream, {
    marginDb: isNum(opts.marginDb) ? opts.marginDb : DEFAULTS.marginDb
  });
  // Said once for the plant rather than once per ONT: each budget row carries its own pad
  // (`launchWindowPad`), and a design of 300 drops that repeated the same sentence 300 times would be
  // unreadable. What the report needs is how much of the estate is in the band and what the worst of it
  // costs - the pad a hot module needs, and whether the margin and the class budget can fund it.
  //
  // The sentence itself lives in `budget.launchWindowNote`, because the printed plan needs the same
  // one: two copies of a paragraph this specific drift apart, and the copy that drifts is the one a
  // crew reads.
  const bandNote = budgetModule.launchWindowNote(budgets, {
    marginDb: isNum(opts.marginDb) ? opts.marginDb : DEFAULTS.marginDb,
    // One pad serves both directions of the ODN, so the size this report names has to clear both
    // receivers: a C+ estate 3 km out is 3 dB in the downstream band and 5 dB in the upstream one, and
    // naming the downstream figure sent a crew out with a pad that left the OLT receiver over its
    // overload point at the top of the ONT's window (#233).
    other: upstream
  });
  const launchWindowNote = bandNote ? bandNote.text : null;

  // One sentence for the plant, naming the ONT whose figure is tightest. `feasible` stays true and the
  // verdict stays `marginal`: this is a report of the decision, not a second failure rule - the same
  // product line as the launch-window band (#111, #132). Ties break on the ONT id so the chosen row
  // never depends on build order.
  let marginalNote = null;
  if (marginalOnts.length) {
    const tightness = function (b) {
      // How much room is left on the two verdicts, in dB: the smaller of the margin slack and the
      // class headroom is what makes a design marginal, so the smallest of those is the worst row.
      const marginSlack = b.result.headroomDb - (isNum(opts.marginDb) ? opts.marginDb : DEFAULTS.marginDb);
      return Math.min(marginSlack, b.result.classHeadroomDb);
    };
    const ordered = marginalOnts.slice().sort(function (a, b) {
      const diff = tightness(a) - tightness(b);
      if (diff !== 0) return diff;
      return cmpIds(String(a.ont), String(b.ont));
    });
    const worst = ordered[0];
    const others = marginalOnts.length - 1;
    // The nouns, and the second marginal test. A PON is held to a G.984 class; a link has none - its
    // class headroom is the pair's own budget less the same ODN loss - so the clause names that budget
    // in the words `pointToPoint` prints instead (gh#653). PON text must not move: it is quoted on the
    // printed plan.
    const unit = p2p ? 'customer optic' : 'ONT';
    const units = unit + (budgets.length === 1 ? '' : 's');
    const limit = p2p
      ? (isNum(worst.result.budgetDb)
        ? budgetModule.linkBudgetPhrase(worst.result.budgetDb)
        : "the optic pair's own loss budget")
      : 'the class budget';
    marginalNote = marginalOnts.length + ' of ' + budgets.length + ' ' + units +
      ' pass' + (marginalOnts.length === 1 ? 'es' : '') +
      ' only marginally: ' + (worst.name || worst.ont) + ' - ' + worst.result.marginalReason +
      (others > 0 ? ' (and ' + others + ' more ' + unit + (others === 1 ? '' : 's') + ' in the same band)' : '') +
      '. The design still builds - marginal is not a failure - but the figure is inside 2 dB of the ' +
      'design margin or 1 dB of ' + limit + ', so it is a decision to make, not a clean plan';
  }

  // Keyed by node id: the two passes walk the same plant in the same order, but joining on order
  // would hide a plant whose ONT list changed between them.
  const upstreamByOnt = new Map();
  upstream.forEach(function (b) { if (b && b.result) upstreamByOnt.set(String(b.ont), b.result); });

  return {
    technology: meta.technology,
    label: meta.label,
    settings: meta.settings,
    feasible: reasons.length === 0,
    // Not part of any response: `synthesise` reads it to refuse a price list that cannot rank the
    // candidates it is about to compare, and the candidate table never carries this field.
    unpricedCable: Array.from(new Set(unpricedCable)).sort(),
    // The same contract for the other three terms: read by `synthesise` to refuse the request, never
    // part of the candidate table.
    unpricedTerms: Array.from(new Set(unpricedTerms)).sort(),
    // The third hole in a money model: a term the caller priced, which this design prices past
    // what a double holds. `synthesise` refuses the request before anything is ranked.
    costOverflows: Array.from(new Set(costOverflows)).sort(),
    // Read by `synthesise` for the run notes when this candidate is not the winner, and already part
    // of `warnings` - one computation, two surfaces, never two sentences about one span.
    shortfalls: shortfalls,
    reasons: reasons,
    warnings: structural.warnings
      .concat(shortfalls)
      // An upstream failure is the strongest thing this report can say, so it reads first.
      .concat(upstreamReport ? [upstreamReport.text] : [])
      .concat(launchWindowNote ? [launchWindowNote] : [])
      .concat(marginalNote ? [marginalNote] : []),
    metrics: metrics,
    bom: bom,
    budgets: budgets.map(function (b) {
      // Both directions on one row. A row that carried only its downstream verdict is what made this
      // report read as a clean design; `upstreamVerdict` is null when that pass could not budget the
      // row at all, and the downstream row's `error` already says why.
      const up = upstreamByOnt.get(String(b.ont));
      return {
        ont: b.ont,
        name: b.name,
        verdict: b.result ? b.result.verdict : 'fail',
        marginalReason: b.result ? b.result.marginalReason : null,
        headroomDb: b.result ? b.result.headroomDb : null,
        rxPowerDbm: b.result ? b.result.rxPowerDbm : null,
        launchWindowPad: b.result ? b.result.launchWindowPad : null,
        upstreamVerdict: up ? up.verdict : null,
        upstreamRxPowerDbm: up ? up.rxPowerDbm : null,
        error: b.error || null
      };
    }),
    plant: plant
  };
}

function finalise(plant, opts, registry, technology, meta) {
  sizeClosures(plant, registry);
  return evaluate(plant, opts, registry, {
    technology: technology,
    label: meta.label,
    settings: meta.settings,
    // One address can be reported by several trees (a PON feeder and its own distribution, say).
    unresolved: Array.from(new Set(meta.unresolved || [])),
    // A routed drop beyond `pon.maxDropM`, collected by `buildPon` off the tree it just walked. Each
    // candidate carries its own list, because the candidate table compares them.
    dropOverruns: meta.dropOverruns || [],
    // The prepared points, so an unresolved id can be refused by the name the planner typed. The
    // sentence used to print the importer's ordinal (`d7`), which appears nowhere a planner looks
    // (gh#355).
    points: meta.points
  });
}

// ---------------------------------------------------------------- public

/**
 * Ranking. Money when the caller supplied a cost model, otherwise fibre-metres - the quantity cable
 * price actually tracks - with plain metres, splices and closures as tie-breaks. Two candidates that
 * tie on all of those are ordered by name so the result never depends on build order.
 */
function scoreOf(candidate, opts) {
  const m = candidate.metrics;
  const primary = opts.costs && isNum(m.cost) ? m.cost : m.fibreMetres;
  const speed = candidate.settings && candidate.settings.speedMbps ? candidate.settings.speedMbps : 0;
  return [primary, m.cableM, m.splices, m.closures, speed, candidate.technology];
}

function compareCandidates(a, b, opts) {
  const sa = scoreOf(a, opts);
  const sb = scoreOf(b, opts);
  for (let i = 0; i < sa.length - 1; i++) {
    if (sa[i] !== sb[i]) return sa[i] - sb[i];
  }
  return cmpIds(String(sa[sa.length - 1]), String(sb[sb.length - 1]));
}

function runsOf(plant, routeMethod) {
  return plant.spans.map(function (span) {
    return {
      id: span.id,
      from: span.from,
      to: span.to,
      cable: span.cable,
      lengthM: span.lengthM,
      bundles: span.bundles || 1,
      strands: span.strands ? span.strands.length : 0,
      purpose: span.purpose || 'tree',
      feedsOnts: span.feedsOnts || (span.purpose === 'drop' ? 1 : null),
      method: routeMethod,
      route: span.route || null
    };
  });
}

function describe(candidate) {
  const m = candidate.metrics;
  // The ends are whatever the technology put on the plant: this is the line that picks the design, so
  // an active plant's customers must not be counted as ONTs (gh#653). The PON words stay as they are.
  const ends = candidate.technology === 'pon' ? 'ONT(s)' : 'customer optic(s)';
  return candidate.label + ': ' + m.onts + ' ' + ends + ', ' + m.cableM + ' m of cable (' +
    m.fibreMetres + ' fibre-metres), ' + m.splitters + ' splitter(s), ' + m.closures + ' closure(s)' +
    (m.worstHeadroomDb === null ? '' : ', worst headroom ' + m.worstHeadroomDb + ' dB') +
    // Said in the line that picks the design, not only in a warning under it: a candidate chosen for
    // its cost is still a candidate whose upstream direction fails.
    (m.upstreamFailOnts ? ', ' + m.upstreamFailOnts + ' of ' + m.onts + ' failing upstream' : '');
}

/**
 * The demand rows no design can hold, said in the report the planner reads.
 *
 * `demand.prepare` refuses a row it cannot place - a blank coordinate cell, a cell that is not a
 * number, a latitude outside +-90 - and returns it in `demand.rejected`, which this function's
 * envelope carries. The *report* does not read the envelope: `notes` is what the Auto tab prints
 * beside the winner (`web/app.js`, `renderAuto`), and it said nothing, so a pasted list of six
 * addresses with two blank coordinate cells designed four houses and read complete. Measured on
 * this engine: `demand.points` 4, `best.metrics.onts` 4, `designM` 295.5, and `notes` held only
 * the routing and ladder lines. The Auto tab printed `4 point(s)` and no word about the other two.
 *
 * It is the third way a house goes missing, and the only one that left the report reading
 * complete: an address off the street network refuses the candidate **by name**
 * (`"Casa Far" (d2)`), and `droppedDuplicates` names each folded point rather than counting them.
 * This is a note and not a refusal, because the rows that do carry a coordinate are still a real
 * design - the sentence says how many rows it is priced on, so the two numbers are read together.
 *
 * The reasons differ per row (`latitude or longitude is empty`, `latitude/longitude are not
 * numbers`, `latitude/longitude out of range`), so each row's own sentence is quoted rather than
 * flattened to one. The remedy is the model's: the server makes no outbound request, so there is no
 * geocoder to wait for and the coordinate has to arrive in the list. Five rows are named - the same
 * limit the unreachable-address sentence keeps - and the rest are counted.
 */
function rejectedRowsNote(rejected, placed) {
  const named = rejected.slice(0, 5).map(function (row) {
    const text = row && typeof row.text === 'string' ? row.text.trim() : '';
    return 'row ' + row.row + (text ? ' (' + JSON.stringify(text) + ')' : '') +
      (row.reason ? ' - ' + row.reason : '');
  });
  const more = rejected.length - named.length;
  return rejected.length + ' row(s) of the demand list could not be placed and are not in this ' +
    'design: ' + named.join('; ') + (more > 0 ? '; and ' + more + ' more' : '') +
    '. The plan is priced on the ' + placed + ' row(s) that carry a coordinate - this tool does not ' +
    'geocode, so give the row a latitude and longitude, or take it out of the list.';
}

/**
 * Synthesise designs for a demand list and return the best one.
 *
 * `opts`:
 *   headEnd      { lat, lon, name? }                       required
 *   technology   'auto' | 'pon' | 'active'                 (default 'auto')
 *   network      street/duct geometry: KML text, an array of polylines, or { edges: [...] }
 *   maxSnapM     how far a property may sit from the network (default 250 m)
 *   routeFactor  straight-line multiplier, used only without a network (default 1.2)
 *   marginDb     optical design margin                     (default 3)
 *   pon          { ratios, olt, ont, maxDropM }
 *   active       { headEndOptic, cpeOptic, optics }
 *   ladder       cable models, richest first (absent or empty takes DEFAULT_LADDER, noted)
 *   costs        { cablePerM: { model: n }, splice, closure, splitter }   optional
 *
 * Returns `{ ok, demand, headEnd, routeMethod, objective, candidates, best, plant, runs, rationale,
 * notes }`. With `ok: false` there is no best, and every candidate carries the reasons it was refused.
 */
function synthesise(demandInput, userOptions, registry) {
  if (!registry) throw new TypeError('synthesise needs a parts registry');
  const opts = options(userOptions, registry);
  // Before the `{ lat, lon } is required` sentence, because a caller who wrote `lng` or
  // `latitude`, or sent `lat: "51.5"` the way a form posts it, has sent a coordinate: the guard
  // names the key or the axis instead of demanding a coordinate that is in the body. An absent or
  // null head-end is still the one "required" sentence - there is no point to measure from at all.
  //
  // The label is `headEnd`, the key the documented body carries, not `opts.headEnd`. The prefix was
  // this function's own parameter name leaking onto the wire: POST /api/design/synthesise answered
  // `{"headEnd":{"lat":91,...}}` with `opts.headEnd.lat must be a number between -90 and 90`, a
  // sentence about a wrapper no request can contain - and the other entry points already speak in
  // body-field names (`sites.a.lat`, `design.olt.model`, `node.lat`). A sentence a caller can search
  // their own request for is the point of naming the field at all.
  const headEndFault = designFields.requiredPointProblem(opts.headEnd, 'headEnd');
  if (headEndFault) throw new TypeError(headEndFault);
  if (!opts.headEnd || !isNum(opts.headEnd.lat) || !isNum(opts.headEnd.lon)) {
    throw new TypeError('headEnd { lat, lon } is required - a design needs somewhere to start from');
  }

  const demand = demandModule.prepare(demandInput, {});
  const notes = [];
  const candidates = [];

  // The input first, then how it was routed: a row that could not be placed is read before the
  // route the placed rows were measured on, and the sentence names the row rather than its count.
  if (demand.rejected && demand.rejected.length) {
    notes.push(rejectedRowsNote(demand.rejected, demand.points.length));
  }

  let graph = null;
  let routeMethod = 'straight-line x' + opts.routeFactor;
  if (opts.network) {
    graph = street.buildGraph(opts.network, {
      joinToleranceM: opts.joinToleranceM,
      precision: street.VERTEX_PRECISION
    });
    const stats = graph.stats();
    // One edge is `1 edge`, not `1 edges`: the count and the noun agree, in a sentence a caller
    // reads (engine/street.js:countNoun).
    routeMethod = 'street-graph (' + street.countNoun(stats.edges, 'edge') + ', ' + stats.lengthKm + ' km)';
    notes.push('Routed along ' + street.countNoun(stats.edges, 'street edge') + ' (' + stats.lengthKm +
      ' km of network); addresses farther than ' + opts.maxSnapM + ' m from a street are reported as unresolved.');
  } else {
    notes.push('No street network supplied: runs are straight-line x' + opts.routeFactor + '.');
  }
  if (!opts.ladderSupplied) {
    // A design that picked the cable ladder says which one, or the BOM's models cannot be checked
    // against what the caller asked for - and an absent ladder is the common case, so the note is
    // the only place the default is visible.
    notes.push('No cable ladder supplied: spans are bought from the default cable ladder ' +
      DEFAULTS.ladder.join(', ') + '.');
  }
  if (opts.repeatedRatios.length) {
    notes.push('The requested split ratios repeat ' +
      opts.repeatedRatios.map(function (ratio) { return '1:' + ratio; }).join(', ') +
      '; a ratio is searched once, so the candidate table holds one row per distinct ratio.');
  }
  if (opts.repeatedOptics.length) {
    notes.push('The requested optic pairs repeat ' + opts.repeatedOptics.join(', ') +
      '; a pair is searched once, so the candidate table holds one row per distinct pair.');
  }

  const wantsPon = opts.technology === 'auto' || opts.technology === 'pon';
  const wantsActive = opts.technology === 'auto' || opts.technology === 'active';

  const skippedRatios = [];
  if (wantsPon) {
    for (const ratio of opts.pon.ratios) {
      const candidate = buildPon(demand, opts, registry, ratio, graph);
      if (candidate) candidates.push(candidate);
      else {
        skippedRatios.push(ratio);
        notes.push('PON 1:' + ratio + ' skipped: no splitter part "' + splitterModelFor(ratio) + '" in the catalogue');
      }
    }
    if (!candidates.length) notes.push('no PON candidate could be built from the requested ratios');
  }
  if (wantsActive) {
    const optics = Array.isArray(opts.active.optics) && opts.active.optics.length
      ? opts.active.optics
      : [{ headEndOptic: opts.active.headEndOptic, cpeOptic: opts.active.cpeOptic }];
    for (const optic of optics) {
      candidates.push(buildActiveTree(demand, opts, registry, optic, graph));
      candidates.push(buildActiveHomeRun(demand, opts, registry, optic, graph));
    }
  }
  if (!candidates.length) {
    // Nothing was left to rank, and "no candidate topology could be built" is the symptom, not the
    // cause. A ratio the search had to skip is the cause, so it is named with the part looked up and
    // the splitter models the catalogue does have (SPEC 8: an unknown model names the models that
    // exist) - the same remedy every other unknown-model refusal carries. The generic sentence stays
    // in front of it, because callers and docs already match on it.
    const unreachable = skippedRatios.length
      ? ' - ' + skippedRatios.map(function (ratio) {
        return '1:' + ratio + ' needs splitter part "' + splitterModelFor(ratio) +
          '", which the catalogue does not have';
      }).join('; ') + registry.knownModelsTail('splitter')
      : '';
    throw new TypeError('no candidate topology could be built for technology "' + opts.technology + '"' + unreachable);
  }

  // A money objective with a hole in its price list is refused before anything is ranked. The hole
  // belongs to the caller's input, so it is a 400 at the API (see `asBadRequest`), and the message
  // names every unpriced cable the candidates build with - not just the first one met, which would
  // make the caller fix the list one model per attempt.
  if (opts.costs) {
    const unpriced = new Set();
    for (const candidate of candidates) {
      for (const model of candidate.unpricedCable || []) unpriced.add(model);
    }
    if (unpriced.size) {
      throw new TypeError('costs.cablePerM has no price for ' + Array.from(unpriced).sort().join(', ') +
        ' - a money objective that treats an unpriced cable as free ranks the wrong design; price every cable the design builds with, or omit costs to rank by fibre-metres');
    }
    // Same rule for the three terms that are not cable. `costs` is a price list, so a term it does not
    // mention is not a term that costs nothing: a cable-only model answered `objective: "cost"` with
    // a total short of the purchase by every closure, splice and splitter the design builds. Only a
    // term a candidate actually uses is refused - a topology with no splitter needs no splitter price,
    // and a caller who means "these are free" writes 0, which is a figure this model can rank on.
    const unpricedTerms = new Set();
    for (const candidate of candidates) {
      for (const term of candidate.unpricedTerms || []) unpricedTerms.add(term);
    }
    if (unpricedTerms.size) {
      const named = Array.from(unpricedTerms).sort().map(function (term) { return 'costs.' + term; });
      const list = named.length > 1
        ? named.slice(0, -1).join(', ') + ' and ' + named[named.length - 1]
        : named[0];
      throw new TypeError(list + (named.length > 1 ? ' are' : ' is') + ' not priced, and a design here ' +
        'builds ' + (named.length > 1 ? 'them' : 'it') + ' - a money objective that charges an unsaid ' +
        'term as 0 quotes a total short of what the design costs, so price the term or write 0 to say ' +
        'it costs nothing; omit costs to rank by fibre-metres');
    }
    // The third way a priced term fails: a finite price that this design multiplies past what a
    // double holds. Measured on main before this guard, three houses priced at 1e308 per metre
    // answered `200`, `objective: "cost"`, `best.metrics.cost: null` and a rationale reading
    // `feasible but costs Infinity against Infinity` - the ranking compared two Infs and the plan
    // quoted a total nobody can pay. `JSON.stringify` writes Infinity as `null`, which on this
    // surface is the one thing a price is not: "no price was supplied". So the term is named, with
    // the figure it multiplied, and the request refused before anything is ranked - the same rule
    // `engine/budget.js` (`priceable`) and `engine/link.js` keep for a leased total.
    // One entry per priced field: the count beside it is the design's, and two candidates building
    // a different number of splices is one price to lower, not two mistakes to fix.
    const overflowed = new Map();
    for (const candidate of candidates) {
      for (const term of candidate.costOverflows || []) {
        const field = term.split(' x ')[0];
        if (!overflowed.has(field)) overflowed.set(field, term);
      }
    }
    if (overflowed.size) {
      throw new TypeError('the cost model prices this design past what a double holds: ' +
        Array.from(overflowed.values()).sort().join('; ') + '. A money objective that cannot print its total ' +
        'is refused rather than ranked on null: the answer would still say objective "cost", with no ' +
        'cost in it and every candidate compared as Infinity. Lower that price, or omit costs to ' +
        'rank by fibre-metres.');
    }
  }

  // A PON port count is a fact about the design, not a second refusal.
  //
  // A plant with more splitter sites than the OLT has ports is refused by `network.capacity`, and
  // therefore by `network.validate`, whose errors `evaluate` has already copied into this
  // candidate's reasons (gh#636). The sentence is the gate's because it is the one a planted and
  // saved file gets, and a second wording pushed here described one fault two ways: the candidate
  // report said "needs 13 PON port(s) but gpon-b-plus-8 has 8" while the same plant, opened in the
  // app, said the longer sentence with its way out. One count, one sentence.
  for (const candidate of candidates) {
    if (candidate.technology !== 'pon') continue;
    candidate.settings.ponPortsNeeded = candidate.metrics.splitters;
  }

  const feasible = candidates.filter(function (c) { return c.feasible; });
  feasible.sort(function (a, b) { return compareCandidates(a, b, opts); });

  const best = feasible.length ? feasible[0] : null;
  if (!best) {
    notes.push('every candidate failed: ' + candidates.map(function (c) {
      return c.label + ' (' + (c.reasons[0] || 'no reason recorded') + ')';
    }).join('; '));
  }

  // A candidate that is not the winner never reaches `best.warnings`, so the run says its purchase
  // shape here - the auto-design tab renders `notes`, and a tree that lost because the ladder built it
  // as parallel cables is exactly the comparison the ranking is explaining. The winner's sentence is
  // already in `best.warnings` and is not repeated. One note per distinct shape, because the ratio
  // variants of one estate carry the same numbers.
  const shortfallShapes = new Map();
  for (const candidate of candidates) {
    // Only a candidate that could have been built: a design refused for its budget has no purchase
    // shape to explain, and its reasons already say why it is not the winner.
    if (candidate === best || !candidate.feasible) continue;
    for (const sentence of candidate.shortfalls || []) {
      const entry = shortfallShapes.get(sentence) || { sentence: sentence, labels: [] };
      entry.labels.push(candidate.label);
      shortfallShapes.set(sentence, entry);
    }
  }
  const shapes = Array.from(shortfallShapes.values());
  shapes.slice(0, 2).forEach(function (entry) {
    notes.push(entry.labels[0] +
      (entry.labels.length > 1 ? ' (+' + (entry.labels.length - 1) + ' more)' : '') +
      ': ' + entry.sentence);
  });
  if (shapes.length > 2) {
    notes.push('and ' + (shapes.length - 2) + ' more candidate shape(s) buy parallel cables for the same reason');
  }

  const rationale = [];
  if (best) {
    rationale.push('Chosen: ' + describe(best) + '.');
    const others = candidates.filter(function (c) { return c !== best; });
    // One line per technology: the closest competitor of each kind, not every ratio and optic
    // variant. Nine near-identical rejections read as noise and bury the comparison that matters.
    const seen = new Set();
    const shown = [];
    let omitted = 0;
    for (const other of others) {
      if (seen.has(other.technology)) { omitted++; continue; }
      seen.add(other.technology);
      shown.push(other);
    }
    for (const other of shown) {
      if (other.feasible) {
        const basis = best.metrics.fibreMetres > 0
          ? other.metrics.fibreMetres / best.metrics.fibreMetres
          : 0;
        const times = basis > 0 ? round(basis, 2) : null;
        rationale.push('Rejected ' + other.label + ': feasible but ' +
          (best.metrics.cost !== null && other.metrics.cost !== null
            ? 'costs ' + other.metrics.cost + ' against ' + best.metrics.cost
            : 'needs ' + other.metrics.cableM + ' m of cable and ' + other.metrics.fibreMetres +
              ' fibre-metres' + (times ? ' (' + times + 'x)' : '')));
      } else {
        rationale.push('Rejected ' + other.label + ': ' + (other.reasons[0] || 'infeasible'));
      }
    }
    if (omitted > 0) {
      rationale.push(omitted + ' further ratio/optic variant(s) scored worse or were infeasible; ' +
        'every one is in the candidate table with its numbers.');
    }
  }

  return {
    ok: !!best,
    demand: {
      points: demand.points.length,
      rejected: demand.rejected,
      duplicates: demand.duplicates,
      // Named, not only counted: a row dropped because another address sits on the same coordinate is
      // one fewer ONT in every candidate, and "1 duplicate(s) dropped" does not say which customer
      // left the plan. `demand.prepare` carries the list (see `DroppedDuplicate`).
      droppedDuplicates: demand.droppedDuplicates,
      meta: demand.meta,
      bbox: demand.bbox
    },
    headEnd: opts.headEnd,
    routeMethod: routeMethod,
    objective: opts.costs ? 'cost' : 'fibre-metres',
    technology: best ? best.technology : null,
    best: best ? {
      technology: best.technology,
      label: best.label,
      settings: best.settings,
      metrics: best.metrics,
      feasible: true,
      warnings: best.warnings
    } : null,
    candidates: candidates.map(function (c) {
      return {
        technology: c.technology,
        label: c.label,
        settings: c.settings,
        feasible: c.feasible,
        reasons: c.reasons,
        metrics: c.metrics,
        budgets: c.budgets,
        bom: c.bom,
        // Every candidate's warnings, not only the winner's: a candidate the caller can see is a
        // candidate whose purchase shape has to be visible, and `best.warnings` is this array.
        warnings: c.warnings,
        plant: opts.includeAllPlants || c === best ? c.plant : undefined
      };
    }),
    plant: best ? best.plant : null,
    runs: best ? runsOf(best.plant, routeMethod) : [],
    rationale: rationale,
    notes: notes
  };
}

module.exports = {
  DEFAULTS: DEFAULTS,
  DEFAULT_LADDER: DEFAULT_LADDER,
  synthesise: synthesise,
  minimumSpanningTree: minimumSpanningTree,
  clusterPoints: clusterPoints,
  // Exported with `clusterPoints` so a test can drive the merge and its scoring directly:
  // the partition the merge answers is pinned, not only the plant it leads to (gh#815).
  mergeClusters: mergeClusters,
  mergeCandidate: mergeCandidate,
  pointDistances: pointDistances,
  POINT_TABLE_MAX: POINT_TABLE_MAX,
  cableFor: cableFor,
  cableForSpan: cableForSpan,
  DROP_CABLE_MAX_M: DROP_CABLE_MAX_M,
  runsOf: runsOf
};
