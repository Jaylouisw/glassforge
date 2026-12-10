'use strict';
/**
 * Site-to-site (DC-to-DC) links: a circuit, not a tree.
 *
 * Auto-design answers "what do I build to serve these addresses": one root, one tree, every far end a
 * customer. A link is the other question - two named sites, an optic at each end, no splitter, no ONT -
 * and the normal requirement is that the two legs do not share duct. That makes it a *circuit*, and it
 * must not be squeezed into the plant model: two paths between the same pair of nodes is a cycle, and
 * `network.validate` is right to warn about a cycle in a tree.
 *
 * Three things this module adds to routing and budgeting, which already work:
 *
 * 1. **Link mode.** Legs are measured on the supplied duct/street graph (`street.diversePaths`), never
 *    by a straight line when a graph is present, and each leg is budgeted separately with
 *    `budget.pointToPoint` - its own reach, loss and overload verdicts. A protected circuit whose legs
 *    are asymmetric is two verdicts, not an average.
 * 2. **Diversity, stated.** Leg A and leg B are the minimum-cost edge-disjoint pair where the graph
 *    allows one (Suurballe); where it does not, the second leg is the path that shares the fewest
 *    metres, and every shared segment is reported with its metres. "Diverse except 180 m at the
 *    building entry" is the answer a planner needs, and it is printed rather than hidden.
 * 3. **Leased (third-party) segments.** A large share of these links is bought, not built. A leased
 *    segment carries a provider, a stated length and a stated loss: it contributes to the budget and
 *    to the cost, and it is excluded from the cable BOM, because nobody buys cable for someone else's
 *    duct.
 *
 * Lengths are reported three ways per leg, because they answer three questions: `routedM` (measured on
 * the graph), `ownM` (routed plus the site drops - the cable you buy) and `lengthM` (everything,
 * including leased segments - the path the light takes).
 */

const geo = require('./geo');
const street = require('./street');
const budget = require('./budget');
const lengthModule = require('./length');
const designModule = require('./design');
const designFields = require('./design-fields');
// The drop class's one definition (engine/cable-class.ts): `design` reads it to choose and to refuse a
// candidate, `network` to warn about a saved plant, and this module to price a leg.
const cableClass = require('./cable-class');
// The pair's own windows: a single-fibre pair is one strand, and the default fibre count
// below reads that fact from the catalogue instead of assuming a duplex pair. The rule lives in
// `engine/optic-strands.ts` so the auto-designer reads the same one (gh#1020's `link` half landed
// first; `design.js` bought two-fibre drop cable for the same BiDi pair until it did).
const opticStrands = require('./optic-strands');

const DEFAULTS = {
  fibres: 2,
  connectors: 2,
  routeFactor: 1.2,
  marginDb: 3,
  maxSnapM: street.DEFAULT_MAX_SNAP_M,
  joinToleranceM: street.DEFAULT_JOIN_M,
  closure: 'mufa-inline-24',
  direction: 'down',
  protection: 'diverse'
};

function isNum(v) { return typeof v === 'number' && isFinite(v); }
function round(n, places) {
  const f = Math.pow(10, places === undefined ? 2 : places);
  // `n * f` overflows to Infinity before the division brings it back, for a finite `n` above
  // ~1.8e306 at two decimals. A leased figure a caller wrote then came back as Infinity, and the
  // budget it was handed to refused it as "design.thirdParty[0].lengthM must be a non-negative
  // number" - a field the link caller never wrote, and a value that *is* a number (gh#899). At that
  // magnitude the figure is already whole at this resolution, so it is handed back unchanged; a
  // value that is genuinely non-finite stays non-finite and is refused where the sum is priced,
  // which names the sum (`the leased length on this path is beyond what this budget can price`).
  if (!isFinite(n) || Math.abs(n) * f >= Number.MAX_VALUE) return n;
  return Math.round(n * f) / f;
}
function sum(list, pick) {
  return list.reduce(function (n, item) { return n + (pick ? pick(item) : item); }, 0);
}
function latLon(p) { return p.lat.toFixed(6) + ',' + p.lon.toFixed(6); }

function modelOf(value) {
  if (typeof value === 'string' && value) return value;
  if (value && typeof value === 'object' && typeof value.model === 'string') return value.model;
  return null;
}

function siteOf(input, fallbackName) {
  if (!input) return null;
  return { name: input.name || fallbackName, lat: input.lat, lon: input.lon };
}

/**
 * A catalogue model named as an option - or a refusal naming the kind and the models that exist.
 *
 * `closure` has refused an unknown model by naming the catalogue since gh#192; the connector and the
 * splice are the same shape of option. Left to `budget.pointToPoint`, an unknown one was refused from
 * inside the per-leg loop in the budget's own field names (`design.connectors`), after the graph had
 * been routed - a sentence about a field the link caller never wrote. Refused here, by the option's
 * own name, before anything is measured.
 */
function partModelOption(registry, kind, value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value) {
    throw new TypeError('the link design reads "' + field + '" as a ' + kind + ' model name and got ' +
      JSON.stringify(value) + ' - name a part the ' + kind + ' catalogue carries');
  }
  if (registry.has(kind, value)) return value;
  const known = registry.all(kind).map(function (part) { return part.model; }).sort();
  throw new TypeError('the link design reads "' + field + '" as a model the ' + kind +
    ' catalogue carries, and "' + value + '" is not one' + (known.length
      ? ' - ' + kind + ' models: ' + known.join(', ')
      : ' - the ' + kind + ' catalogue is empty'));
}

/**
 * The strands a circuit occupies, when the caller names no `fibres`: one each way.
 *
 * A duplex pair is two strands - the light leaves on one and comes back on the other - and that is
 * the `fibres: 2` the link has always defaulted to. A single-fibre (BiDi) pair is **one** strand: a
 * 1000BASE-BX10-U launches 1310 nm and hears 1490, its -D partner is the mirror image, and both
 * directions cross the same glass. Charging that circuit the duplex default billed a purchase order
 * the site cannot use - on the grid fixture in `test/link-bidi-strands.test.js` a leg through one
 * joint quoted 2 splices and 60 m of splice reserve for a joint that crosses one strand, and a 167 m
 * run bought 2-fibre drop cable for a circuit that needs one fibre. The pair's windows are the fact,
 * so the default is read from them. An explicit `fibres` that is larger still wins, because pulling a
 * spare strand alongside the working one is the caller's decision, not the engine's; one that is
 * smaller is refused before the route is measured, by the guard at the read below.
 *
 * A model the catalogue does not carry, or a row with no readable window, is the budget's refusal
 * with the budget's own sentence (`pointToPoint` prices the pair after the route is measured), so
 * this reader falls back to the duplex default rather than reporting that fault as a fibre count.
 */
function defaultFibres(optics, registry) {
  // One strand only when *both* ends are single-fibre; a mixed pair is refused by the budget, and an
  // unreadable row answers `DEFAULTS.fibres` so the budget raises it with its own sentence.
  return opticStrands.strandsFor(optics.a, optics.b, registry);
}

function protectionOf(value) {
  if (value === undefined || value === null || value === 'diverse') return 'diverse';
  if (value === 'single') return 'single';
  throw new Error('protection must be "diverse" or "single", got "' + value + '"');
}

/**
 * Every top-level option the link design reads - and the last entry point that had no key list.
 *
 * `options` validated the *values* of the knobs below (`assertNumberField`, `assertChoiceField`) but
 * never asked whether a key was one it reads, so a near miss was not a setting the link rejected: it
 * was not a key at all, the default ran, and the answer looked complete. Measured on `main` at
 * 80e71b4 with the two-leg grid fixture in `test/link-design.test.js` (1164.22 m of leg):
 *
 *   { overlengthPct: 10 }  designM 1280.64 - both legs at 10% over
 *   { overlenghtPct: 10 }  designM 1199.15 - the 3% default, 81.49 m of cable short on the BOM
 *   { overlengthpct: 10 }  designM 1199.15 - the same, so a case slip was not refused either
 *   { marignDb: 10 }       both legs budgeted at `marginDb` 3: a 10 dB reserve turns their
 *                          10.39 / 10.37 dB of headroom from `ok` into `marginal`
 *
 * The budget design object, the cable calculation, the bill of materials and the design's own options
 * have refused a near miss by name since #137/#157/#192/#24; a circuit buys cable too, so it is
 * refused here rather than skipped. The rule stays narrow (case, singular/plural, prefix, one edit),
 * so a caller's own `name`/`notes` still pass.
 *
 * Read off `options` itself, not guessed: a name that is listed but never read would let the very
 * mistake this guard exists for through, and a name that is read but missing from the list would
 * refuse a caller who is right.
 */
const LINK_OPTION_FIELDS = ['sites', 'a', 'from', 'b', 'to', 'optics', 'optic', 'opticA', 'opticB',
  'fibres', 'connectors', 'splices', 'splicesPerJoint', 'protection', 'network', 'maxSnapM',
  'joinToleranceM', 'routeFactor', 'marginDb', 'direction', 'txDbm', 'cable', 'ladder', 'overlengthPct',
  // The parts the budget charges and the slack it carries. Both other budget surfaces
  // (`opticalBudget` and the project budget) read these three names and this one did not: a stated
  // `connectorModel` left `2 x sc-apc` in the breakdown and `sc-apc` on the purchase order, a
  // `spliceModel` left the fusion splice's 0.10 dB, and `allowanceDb: 2` never reached
  // `totalLossDb` - each answered `ok` with the default applied (gh#319). Listed here so a near
  // miss of one is a refusal rather than a silently different purchase order.
  'connectorModel', 'spliceModel', 'allowanceDb',
  'closure', 'thirdParty',
  // Read only to be refused - see `refuseSplitters`. It is a field the budget side of the engine
  // does read (a PON design carries it), so a caller who budgeted a PON and then asked for a
  // circuit keeps the key at hand; naming it here is also what makes `splitter` a near miss of
  // `splitters` rather than "not a key at all".
  'splitters'];

/** The two keys the link design's `optics` block names: one transceiver model per site. */
const LINK_OPTIC_FIELDS = ['a', 'b'];

/**
 * The six keys a leased segment is read through - and a near miss of one is refused.
 *
 * `leg` is the key that decides which leg's budget pays for the glass, and the segment block was the
 * one nested shape beside `optics` read with value guards only. A value guard cannot see a key that is
 * spelled wrong: `{ provider, lengthM, lossDb, legs: 'b' }` is not a segment scoped to the B-leg, it is
 * a segment with no scope at all, and the default (`both`) silently applies. Measured on the two-leg
 * grid fixture with 600 m / 6 dB of leased loss:
 *
 *   leg:  'b'  A-leg thirdPartyLossDb 0,      rxPowerDbm -5.41,  verdict ok
 *   legs: 'b'  A-leg thirdPartyLossDb 6,      rxPowerDbm -11.41, verdict marginal
 *              diversity: "diverse except a 600 m leased segment (CityFibre) carried on both legs"
 *
 * The A-leg is budgeted over leased fibre it never rides, the pad it asks for is for glass the light
 * does not enter, and a protected pair is reported as not diverse. The answer is a circuit and its
 * purchase order, so - like the budget's fields, the link's options, the `optics` pair and the BOM's
 * options - a near miss is refused by name rather than defaulted. A caller's own bookkeeping key on a
 * segment is still ignored: only a key close enough to be a typo is a refusal.
 */
const THIRD_PARTY_FIELDS = ['provider', 'lengthM', 'lossDb', 'leg', 'cost', 'reference'];

/**
 * One optic model a caller named, or null when the option is absent.
 *
 * The empty string, 0 and false are present values that name no part. Read through value || default,
 * each became the engine's default transceiver - the silence gh#360 fixed for spliceModel - so a
 * present value is read or refused, and only undefined/null is "absent".
 */
function namedOptic(value, field) {
  if (value === undefined || value === null) return null;
  const model = modelOf(value);
  if (!model) {
    throw new TypeError('the link design reads ' + field + ' as a transceiver model name and got ' +
      JSON.stringify(value) + ' - a present value this design cannot read is refused rather than ' +
      'replaced by a default optic, whose reach and loss budget the circuit would then be priced on');
  }
  return model;
}

/**
 * The optic named for one end: optics.<key>, then opticA/opticB, then the symmetric optic.
 *
 * A value present at any of those three places is read or refused; only an end named nowhere falls
 * through, and readOptics turns that into a refusal. null is "not named", as everywhere else here.
 */
function endOptic(block, key, alias, shorthand) {
  if (block[key] !== undefined && block[key] !== null) {
    return namedOptic(block[key], '"optics.' + key + '"');
  }
  const named = namedOptic(alias, key === 'a' ? '"opticA"' : '"opticB"');
  return named || shorthand;
}

/**
 * The optic at each end, named by the caller and never guessed.
 *
 * A circuit's reach, loss budget, overload point and verdict are the optics' own, so the module
 * header ("two named sites, an optic at each end") is a rule this function enforces rather than a
 * description. It used to default both ends to sfp-plus-10g-lr-10km: a body of only { sites }
 * answered ok: true with a complete 10G-LR circuit - 10 km of reach and a 6.2 dB budget - and
 * optic: "" took the same default, because || reads an empty cell as no opinion. A partial pair was
 * worse than silent: optics: { a: ER } defaulted B to LR and the answer blamed a wavelength mismatch
 * (1550 and 1310 nm) between an optic the caller sent and one they never named.
 *
 * optic names one model for both ends and opticA/opticB name the ends separately; those shorthands
 * are kept. An end with no optic is refused by its own name, and a body that names none is refused
 * once, as the pair it is missing.
 */
function readOptics(o) {
  const shorthand = namedOptic(o.optic, '"optic"');
  assertOpticPair(o.optics);
  const block = o.optics || {};
  const opticA = endOptic(block, 'a', o.opticA, shorthand);
  const opticB = endOptic(block, 'b', o.opticB, shorthand);
  const named = 'send "optics": { "a": "<model>", "b": "<model>" }, or one model for both ends as ' +
    '"optic": "<model>" (or "opticA" and "opticB" to name the ends separately)';
  if (!opticA && !opticB) {
    throw new TypeError('a link needs an optic at each end, and this body named none - ' + named +
      '. A circuit is budgeted on its optics: reach, loss budget and the overload point are theirs, ' +
      'so an engine-chosen pair would answer for a circuit the caller did not ask for.');
  }
  if (!opticA) {
    throw new TypeError('a link needs an optic at each end: "optics.a" (the optic at site A) is ' +
      'missing - ' + named + '. The other end was named, so the circuit was meant; an engine-chosen ' +
      'optic would give it a reach and a loss budget the caller never asked for.');
  }
  if (!opticB) {
    throw new TypeError('a link needs an optic at each end: "optics.b" (the optic at site B) is ' +
      'missing - ' + named + '. The other end was named, so the circuit was meant; an engine-chosen ' +
      'optic would give it a reach and a loss budget the caller never asked for.');
  }
  return { a: opticA, b: opticB };
}

/**
 * The optic pair, or a refusal naming the shape the link reads.
 *
 * `optics` is the one nested block the link reads, and it was read without a shape guard:
 * `const opticInput = o.optics || {}` then `opticInput.a` / `.b`, so anything that did not spell
 * those two keys was not a pair the link rejected - it was not a pair at all, and the default
 * `sfp-plus-10g-lr-10km` ran at both ends. Measured on the two-leg grid fixture (test/link-design),
 * with R = `sfp-plus-10g-er-40km`: `{ headEndOptic: R, cpeOptic: R }` (the auto-design's
 * `active.optics` pair), the same pair in a list, and a bare model name all answered `ok: true`
 * with both legs on LR-10KM optics and `reachM` 10000. The circuit is routed, budgeted and billed
 * on optics nobody named - a 40 km ER pair replaced by a 10 km LR one is a different reach and a
 * different loss budget, and the answer looked complete.
 *
 * The pair is exactly two models, so a third key is the wrong block, not a caller's bookkeeping. An
 * end named nowhere is refused by that end's own name (see readOptics), because the optic is what
 * the reach, the loss budget and the verdict are computed from; a pair that cannot meet (two
 * wavelengths, two rates) is already refused by the budget, so this guard only refuses a pair the
 * link cannot read at all.
 */
function assertOpticPair(value) {
  if (value === undefined || value === null) return;
  const example = '{"a":"sfp-1g-lx-10km","b":"sfp-1g-lx-10km"}';
  const consequence = ' A pair of another shape is refused rather than replaced: an optic the caller ' +
    'never named would be routed, budgeted and billed instead, with its own reach and loss budget.';
  if (typeof value !== 'object' || Array.isArray(value)) {
    const got = typeof value === 'string' ? JSON.stringify(value)
      : (Array.isArray(value) ? 'a list' : 'a ' + typeof value);
    throw new TypeError('the link design reads "optics" as { a: model, b: model } - one transceiver ' +
      'model at each site - and got ' + got + '.' + consequence + ' Name both ends, e.g. ' + example + '.');
  }
  for (const key of Object.keys(value)) {
    if (LINK_OPTIC_FIELDS.indexOf(key) !== -1) continue;
    const suggestion = designFields.suggestField(key, LINK_OPTIC_FIELDS);
    const refusal = 'the link design reads "optics" as { a: model, b: model } and has no "' + key + '" key';
    throw new TypeError(refusal + (suggestion ? ' - did you mean "' + suggestion + '"?' : '.') +
      ' It names one transceiver model per site: "a" at site A, "b" at site B.' + consequence +
      ' Name both ends, e.g. ' + example + '.');
  }
}

/**
 * The site pair, or a refusal naming the shape the link reads.
 *
 * `sites` is the other nested block the link reads, and it had no shape guard: the block was read as
 * `o.sites || { a: o.a || o.from, b: o.b || o.to }` and then `sitesInput.a`, so anything that did not
 * spell `a`/`b` was not a pair the link rejected - it was a pair with an end missing, and the answer
 * said so. Measured on main, a request that named both ends in the shape `/api/design/synthesise`
 * uses for `demand` answered as if it had named none:
 *
 *   {"sites":[A,B], "optics":{...}}
 *     -> 400 "sites.a { lat, lon } is required - a link has two ends"
 *
 * The caller sent two sites and was told one was missing, with no sign that the list was the fault.
 * `optics` one field over had already learned this (assertOpticPair): a pair the engine cannot read
 * is refused by the shape that arrived, never read as a missing half.
 *
 * `null` stays "not supplied", because a form that always sends the key still falls back to the
 * top-level `a`/`b` (or `from`/`to`) shorthands, and an object with no `a`/`b` keeps the ends-missing
 * sentence below - that one is about the ends being absent, not about the block's shape.
 */
function assertSitePair(value) {
  if (value === undefined || value === null) return;
  if (typeof value === 'object' && !Array.isArray(value)) return;
  const got = typeof value === 'string' ? JSON.stringify(value)
    : (Array.isArray(value) ? 'a list' : 'a ' + typeof value);
  const example = '{"a":{"lat":51.5,"lon":-0.1},"b":{"lat":51.5,"lon":-0.09}}';
  throw new TypeError('the link design reads "sites" as { a: { lat, lon }, b: { lat, lon } } - one ' +
    'site at each end - and got ' + got + '. A pair of another shape is refused rather than read as ' +
    'a missing end: the ends are named under "a" and "b" (or as the top-level "a"/"b", "from"/"to" ' +
    'shorthands), so a request that already carries both sites must not be told one is absent. ' +
    'Name both ends, e.g. ' + example + ', or send them as the top-level "a" and "b".');
}

/**
 * Refuse a splitter on a circuit, in the words the caller needs.
 *
 * An absent key, `null` or an empty list is not a splitter: a form that always sends
 * `splitters: []` is not wrong, and refusing it would refuse the caller who has none. Any other
 * value is refused whatever its shape - a bare model name is a caller who meant one splitter, and
 * `{ model }` is the object the PON budget takes - because the shape is a detail and the topology is
 * the contradiction.
 *
 * The sentence names the parts and the remedy, and points at the surface that can charge a splitter:
 * a caller who put a splitter on a circuit either wanted a PON (budget it with
 * `budget.opticalBudget`) or attached one by mistake (drop the key).
 */
function refuseSplitters(value) {
  if (value === undefined || value === null) return;
  if (Array.isArray(value) && !value.length) return;
  const models = [];
  if (Array.isArray(value)) {
    value.forEach(function (entry) {
      if (entry && typeof entry === 'object' && !Array.isArray(entry) &&
          typeof entry.model === 'string' && entry.model && models.indexOf(entry.model) === -1) {
        models.push(entry.model);
      }
    });
  }
  let what;
  if (Array.isArray(value)) {
    what = value.length + ' splitter' + (value.length === 1 ? '' : 's') +
      (models.length ? ' (' + models.join(', ') + ')' : '');
  } else if (typeof value === 'string') {
    what = 'a splitter named ' + JSON.stringify(value);
  } else {
    what = 'a splitter as ' + (typeof value === 'object' ? JSON.stringify(value) : String(value));
  }
  throw new TypeError('the link design reads "splitters" and refuses it: a link is two optics and ' +
    'fibre, and a splitter is a PON element, so this design puts ' + what + ' on a circuit that ' +
    'cannot be built. A budget is a purchase order, so the design is refused rather than priced - ' +
    'the insertion loss it names would be charged to a link nobody can pull, and the verdict that ' +
    'came out of that would blame the route for a part the route cannot have. Drop the key, or ' +
    'budget the PON with POST /api/design/budget, which charges a splitter.');
}

/** Normalise what a caller may hand us, and refuse the shapes that cannot describe a link. */
function options(input, registry) {
  // Before the values are read, because a typo is the cause and "marginDb must be a number" would be
  // the symptom: a caller who sent `marignDb` has a reserve, just not one this function reads.
  designFields.assertKnownFields(input, LINK_OPTION_FIELDS, 'the link design', {
    noun: 'option',
    consequence: 'An option the link design ignores does not narrow, widen or reserve anything: the ' +
      'default runs, and the route, the cable BOM and the verdict on both legs are computed on a ' +
      'setting the caller did not name, so a near miss is refused rather than skipped.'
  });
  // A circuit is two optics and fibre; a splitter is a PON element, and a link that carries one is
  // not a design - it is a design with a part nobody can pull.
  //
  // `budget.pointToPoint` refuses `splitters` by name (gh#169/#170), but the link builds each leg's
  // design itself and never hands the caller's list to the budget, so that guard cannot see it; the
  // key was not on the option list either, so the near-miss guard called it "not a key at all" and
  // the request answered 200. Measured on main at 5443234, A(51.50,-0.10) to B(51.51,-0.10) on
  // 10G-LR optics: `{"sites":{...},"splitters":[{"model":"plc-1x8-sca"}]}` answered `ok: true` with
  // a leg ODN loss of 1.067 dB - fibre and two connectors - and a cable BOM with no splitter in it.
  // The 10.50 dB part was in neither the loss nor the bill, and the verdict read as "this circuit
  // lights". A budget is a purchase order, so the contradiction is refused rather than priced.
  // `input` may be absent entirely; the missing-sites refusal below is the one that sentence belongs
  // to, so this guard must not read a property off nothing.
  // A *falsy* body is not an absent one: `NaN && NaN.splitters` is `NaN` and `'' && …` is `''`,
  // so the short-circuit handed this guard the caller's value *as* the splitters list, and
  // `refuseSplitters` reads any value that is not null, undefined or an empty array as a splitter -
  // measured on main at ca57ae2, `link.design(NaN)` answered "puts a splitter as NaN on a circuit",
  // and `link.design('')` answered "a splitter named """, for a body holding no such key. Only an
  // object can hold one, so only an object is asked; a primitive falls through to the missing-sites
  // refusal below, which is the sentence its actual fault is described by (`'x'`, `5`, `[]` and `{}`
  // already answered that one before this change).
  refuseSplitters(input !== null && typeof input === 'object' ? input.splitters : undefined);
  // A site-to-site budget reads the same two knobs, so it refuses the same two values: a reserve
  // that is not a number is not a reserve, and a direction it cannot place is a different receiver
  // at a different wavelength - `direction` was answered as `down` and nothing said so.
  designFields.assertNumberField(input, 'marginDb', 0, 'the link design');
  // Design slack is a budget knob, not a cable allowance: it is added to the ODN loss in both
  // directions and moves headroom, the class verdict and the pad. A value the link design cannot
  // read used to be dropped - `{"allowanceDb": 2}` answered the ODN loss with no slack in it
  // (gh#319).
  designFields.assertNumberField(input, 'allowanceDb', 0, 'the link design', {
    measure: 'dB of design slack added to the ODN loss in both directions',
    unusable: 'An allowance the link design cannot read is dropped, so both legs are budgeted ' +
      'optimistically and the verdict signs off loss the circuit still has.',
    belowMin: 'A negative allowance claims the circuit loses less than its own glass, which is not ' +
      'slack - it is a budget with the loss taken out of it.'
  });
  designFields.assertChoiceField(input, 'direction', ['up', 'down'], 'the link design');
  // The launch is a budget knob on every other surface (`/api/design/budget` and a project's
  // `/budget` both read it), and it is missing from the link's list only because the link builds
  // each leg's design itself and never handed this one through - see the `txDbm` option below.
  designFields.assertNumberField(input, 'txDbm', Number.NEGATIVE_INFINITY, 'the link design', {
    measure: 'a launch power in dBm',
    unusable: 'A launch the link cannot read is refused rather than dropped: falling back to the ' +
      "transmitting optic's minimum answers the one case that cannot hurt the receiver, which is " +
      'not the case the caller asked about.'
  });
  // The routing, BOM and crew knobs below are normalised the same way and move a number the plan is
  // bought on: `routeFactor: '1.4'` fell back to 1.2 (a leg 15% short of what was asked for),
  // `splicesPerJoint: '2'` fell back to the fibre count (12 splices at every joint instead of 2), and
  // `overlengthPct: '10'` to the cable default. A string is exactly what a JSON form field arrives as.
  designFields.assertNumberField(input, 'routeFactor', 1, 'the link design', {
    measure: 'a number of metres of route per metre of straight line',
    unusable: 'A route factor the link design cannot read falls back to ' + DEFAULTS.routeFactor +
      ', so both legs are quoted on a route the caller did not ask for.',
    belowMin: 'A route factor below 1 claims a leg shorter than the crow flies, so it cannot be a ' +
      'tighter detour - it is a duct length nobody can build.'
  });
  designFields.assertNumberField(input, 'maxSnapM', 0, 'the link design', {
    measure: 'a number of metres',
    unusable: 'A snap radius the link design cannot read falls back to ' + DEFAULTS.maxSnapM +
      ' m, which attaches a site to a manhole it is not on and measures the leg from there.',
    belowMin: 'A negative snap radius attaches nothing, so it is a link with no route rather than a tight one.'
  });
  designFields.assertNumberField(input, 'joinToleranceM', 0, 'the link design', {
    measure: 'a number of metres',
    unusable: 'A join tolerance the link design cannot read falls back to ' + DEFAULTS.joinToleranceM +
      ' m, which joins duct segments the caller kept apart or leaves a corner open.',
    belowMin: 'A negative tolerance joins nothing, so it is a graph in pieces rather than a tight one.'
  });
  designFields.assertNumberField(input, 'overlengthPct', 0, 'the link design', {
    measure: 'a percentage of design length',
    unusable: 'An overlength the link BOM cannot read falls back to the cable default, so both legs ' +
      'are quoted short of what the caller asked to buy.',
    belowMin: 'A negative overlength quotes less cable than the legs measure, which is a BOM nobody can pull.'
  });
  designFields.assertNumberField(input, 'splicesPerJoint', 1, 'the link design', {
    measure: 'a number of splices per joint',
    unusable: 'A splices-per-joint the link design cannot read falls back to the fibre count, which ' +
      'bills a 24-fibre joint as 24 splices the crew does not make.',
    belowMin: 'A joint that splices nothing is not a cheaper joint - it is a cable that was cut and ' +
      'never joined, so the count has to be at least 1.'
  });
  const o = input || {};
  // `ladder` is the one BOM knob that was still normalised with `Array.isArray(...) ? ... : default`,
  // and the answer is a purchase order: a bare model name was read as the default ladder (the 526 m
  // grid leg came out on 12-fibre cable, not the 48 the caller named) and a ladder naming a cable the
  // catalogue does not have was ignored whenever every leg was short enough for drop cable. The
  // auto-design endpoint has refused both shapes by name since #157; a circuit buys cable too.
  designFields.assertCableLadder(o.ladder, function (model) { return registry.has('cable', model); },
    registry.all('cable').map(function (cable) { return cable.model; }), 'the link design');
  const connectorModel = partModelOption(registry, 'connector', o.connectorModel, 'connectorModel');
  const spliceModel = partModelOption(registry, 'splice', o.spliceModel, 'spliceModel');
  // `cable` and `closure` are parts the BOM orders, so a present value is read or refused - the
  // rule `connectorModel` and `spliceModel` above already keep. `o.cable || null` and
  // `o.closure || DEFAULTS.closure` read `''`, `0` and `false` as no opinion: on main a body with
  // `"cable": ""` answered `ok: true` with every leg on the ladder's g652d-loose-12, and
  // `"closure": ""` put the default mufa-inline-24 on the order - a complete purchase order for
  // cable and a box the caller never named (gh#425). An absent field still takes the default: the
  // ladder is the documented fallback, and a circuit with no field names no part.
  const linkCable = partModelOption(registry, 'cable', o.cable, 'cable');
  const closureModel = o.closure === undefined || o.closure === null ? DEFAULTS.closure : o.closure;
  // A present `network` the graph builder cannot read is refused, not read as "no network supplied":
  // `o.network || null` answered `""`/`0`/`false` with `straight-line x1.2` although a graph was sent
  // (gh#803; see `designFields.readNetworkOption`).
  const network = designFields.readNetworkOption(o.network, 'the link design');
  // A crew count is whole, and this one reaches the purchase order: the BOM's `splices` is
  // `spliceEvents x splicesPerJoint` and each splice also charges 30 m of splice reserve. Three joints
  // at 2.5 splices is 7.5, which `round` answered as 8 - a splice nobody makes, quoted on a document
  // that is a purchase order. `fibres`, `connectors` and `splices` are all refused when they are not
  // whole numbers; this was the one count left to be multiplied through and rounded instead.
  if (isNum(o.splicesPerJoint) && !Number.isInteger(o.splicesPerJoint)) {
    throw new TypeError('the link design reads "splicesPerJoint" as a whole number of splices per ' +
      'joint and got ' + o.splicesPerJoint + ' (a number). A joint splices whole strands, so a ' +
      'fractional count is rounded into the BOM: 3 joints at 2.5 splices is 7.5, and the answer quotes ' +
      '8 splices for joints that make 2 or 3.');
  }
  assertSitePair(o.sites);
  const sitesInput = o.sites || { a: o.a || o.from, b: o.b || o.to };
  const sites = {
    a: siteOf(sitesInput && sitesInput.a, 'Site A'),
    b: siteOf(sitesInput && sitesInput.b, 'Site B')
  };
  for (const key of ['a', 'b']) {
    // The raw object, before `siteOf` keeps only lat/lon: a site placed under `lng` has a longitude,
    // so 'lat and .lon must be numbers' would blame a coordinate that is one key away. The latitude
    // half was missing here, so `sites.a.latitude` was answered by that same sentence - a latitude
    // one key from `lat` reported as a site without coordinates. Both aliases are named, in the order
    // `designFields.requiredPointProblem` reads them, so a link and an auto-design head-end describe
    // one body the same way.
    const rawSite = sitesInput && sitesInput[key];
    const aliasFault = designFields.latitudeAliasProblem(rawSite, 'sites.' + key) ||
      designFields.longitudeAliasProblem(rawSite, 'sites.' + key);
    if (aliasFault) throw new TypeError(aliasFault);
    const site = sites[key];
    if (!site) throw new TypeError('sites.' + key + ' { lat, lon } is required - a link has two ends');
    if (!isNum(site.lat) || !isNum(site.lon)) {
      throw new TypeError('sites.' + key + '.lat and .lon must be numbers (a site without coordinates is not a site)');
    }
    if (!geo.isCoordinate(site)) throw new Error('sites.' + key + ' is not a valid coordinate');
  }
  if (geo.distanceM(sites.a, sites.b) < 1) {
    throw new Error('sites A and B are the same place - a link needs two different sites');
  }

  // The optic pair is read, never defaulted: it is what the reach, the loss budget and the verdict
  // are computed from, and the module header says a link is "two named sites, an optic at each end".
  // See readOptics for the measured defect this replaces.
  const optics = readOptics(o);
  const opticA = optics.a;
  const opticB = optics.b;

  // The default follows the optic pair: a single-fibre (BiDi) circuit is one strand, a duplex
  // pair two. `defaultFibres` explains the purchase order that the constant used to get wrong.
  const fibres = o.fibres === undefined ? defaultFibres(optics, registry) : o.fibres;
  if (!isNum(fibres) || !Number.isInteger(fibres) || fibres < 1) {
    throw new TypeError('fibres must be a positive integer (the fibre count per leg)');
  }
  // A circuit cannot be pulled on fewer strands than its optic pair crosses. The `fibres` option is
  // there so a caller can buy a spare strand, and asking for MORE than the pair needs stays their
  // order; asking for fewer buys a cable that cannot carry the circuit, and because
  // `splicesPerJoint` defaults to `fibres` it also undercounts every joint. Measured on the grid in
  // `test/link-fibres-floor.test.js`, a duplex pair with `fibres: 1` answered `ok: true` with 1
  // splice and 592.32 m of BOM where its two strands make 2 splices and 622.32 m - a 30 m splice
  // reserve the crew does not get, for a 1310 nm launch in both directions down one fibre. Only a
  // pair this reader can see is duplex is taken here: a mixed pair and an unknown model are refused
  // by the budget with sentences that name the pair / the models that exist, and that fault is not a
  // fibre count.
  if (o.fibres !== undefined) {
    const reading = opticStrands.strandsOf(opticA, opticB, registry);
    if (reading.shape === 'duplex' && fibres < reading.strands) {
      throw new TypeError('a duplex optic pair needs ' + reading.strands + ' strands per leg: "' +
        opticA + '" transmits and hears on one window, so each direction is its own fibre, and this ' +
        'link asks for ' + fibres + '. Ask for ' + reading.strands + ' or more (a spare strand is the ' +
        "caller's order), or name a single-fibre (BiDi) -U/-D pair, the one circuit that rides one strand.");
    }
  }
  const connectors = o.connectors === undefined ? DEFAULTS.connectors : o.connectors;
  if (!isNum(connectors) || !Number.isInteger(connectors) || connectors < 0) {
    throw new TypeError('connectors must be a non-negative integer (patch panels per leg, both ends)');
  }
  const splices = o.splices;
  if (splices !== undefined && (!isNum(splices) || !Number.isInteger(splices) || splices < 0)) {
    throw new TypeError('splices must be a non-negative integer when given (otherwise it follows the joints)');
  }

  return {
    sites: sites,
    optics: { a: opticA, b: opticB },
    fibres: fibres,
    connectors: connectors,
    splices: splices,
    splicesPerJoint: isNum(o.splicesPerJoint) ? o.splicesPerJoint : fibres,
    protection: protectionOf(o.protection),
    network: network,
    maxSnapM: isNum(o.maxSnapM) ? o.maxSnapM : DEFAULTS.maxSnapM,
    joinToleranceM: isNum(o.joinToleranceM) ? o.joinToleranceM : DEFAULTS.joinToleranceM,
    routeFactor: isNum(o.routeFactor) && o.routeFactor >= 1 ? o.routeFactor : DEFAULTS.routeFactor,
    marginDb: isNum(o.marginDb) ? o.marginDb : DEFAULTS.marginDb,
    direction: o.direction === 'up' ? 'up' : DEFAULTS.direction,
    cable: linkCable,
    ladder: Array.isArray(o.ladder) && o.ladder.length ? o.ladder : designModule.DEFAULT_LADDER,
    // Whether that ladder was the caller's. The substitution is allowed - `assertCableLadder` says
    // "omit it (or pass []) for the default" - but it is a purchase-order knob, so the answer says
    // which ladder it bought from (`design()` below), the way `design.synthesise` has since #157.
    ladderSupplied: Array.isArray(o.ladder) && o.ladder.length > 0,
    overlengthPct: isNum(o.overlengthPct) ? o.overlengthPct : undefined,
    // Null when the caller named none: the budget's own default is then the one the BOM echoes, so
    // "which connector" is resolved once and not twice.
    connectorModel: connectorModel,
    spliceModel: spliceModel,
    allowanceDb: isNum(o.allowanceDb) ? o.allowanceDb : undefined,
    // The launch, when the caller names one. Absent stays undefined so the budget's own default -
    // the transmitting optic's minimum - is the figure both the verdict and the echo carry.
    txDbm: isNum(o.txDbm) ? o.txDbm : undefined,
    closure: closureModel,
    thirdParty: thirdPartySegments(o.thirdParty)
  };
}

/**
 * A leased segment: who owns it, how long it is, and what it costs in dB. All three are required - a
 * leased span whose loss is unknown is not a figure, and this tool refuses to assume zero.
 */
function thirdPartySegments(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw new TypeError('thirdParty must be an array of leased segments');
  return input.map(function (seg, i) {
    const where = 'thirdParty[' + i + ']';
    if (!seg || typeof seg !== 'object') throw new TypeError(where + ' must be an object');
    // A count on a leased segment is a second lease the circuit would not ride, on every leg it is
    // scoped to (gh#943).
    designFields.assertSingleEntry(seg, where, { subject: 'a leased segment' });
    // Before the values are read, because a typo is the cause and "lengthM must be a non-negative
    // number" would be the symptom of a key the caller never spelled. See `THIRD_PARTY_FIELDS`.
    designFields.assertKnownFields(seg, THIRD_PARTY_FIELDS, 'the leased segment ' + where, {
      noun: 'field',
      consequence: 'A key the link design does not read is not a setting: a misspelt length or loss ' +
        'is a segment it cannot read, and a misspelt leg is not a scope - the segment defaults to both ' +
        'legs, so the other leg is budgeted over leased loss it never rides and the diversity report ' +
        'calls the lease shared. A near miss is refused rather than skipped.'
    });
    if (!seg.provider || typeof seg.provider !== 'string') {
      throw new TypeError(where + '.provider is required - a leased segment names who owns it');
    }
    if (!isNum(seg.lengthM) || seg.lengthM < 0) {
      throw new TypeError(where + '.lengthM must be a non-negative number (the stated length of the leased segment)');
    }
    if (!isNum(seg.lossDb) || seg.lossDb < 0) {
      throw new TypeError(where + '.lossDb must be a non-negative number - a leased segment states its loss, it is never assumed to be zero');
    }
    if (seg.leg !== undefined && seg.leg !== 'a' && seg.leg !== 'b' && seg.leg !== 'both') {
      throw new Error(where + '.leg must be "a", "b" or "both"');
    }
    // `cost` is optional, but a present one has to be a figure. It was copied with
    // `isNum(seg.cost) ? seg.cost : null`, so a form field that arrived as "50" read as no price at
    // all: the answer carried `cost: null`, `costComplete: false` and a `costUnit` saying the caller
    // stated none - a stated 50 disappeared from the lease's money with nothing said, and a negative
    // one was summed into a credit nobody agreed to. Absent (or an explicit null) still means
    // "unpriced", and 0 is a figure - the lease is free - not the absent case.
    if (seg.cost !== undefined && seg.cost !== null && (!isNum(seg.cost) || seg.cost < 0)) {
      throw new TypeError(where + '.cost must be a non-negative number (the stated cost of the leased ' +
        'segment), got ' + JSON.stringify(seg.cost) + ' - a price the report cannot read is refused ' +
        'rather than answered as unpriced, so a stated cost cannot vanish from the circuit');
    }
    return {
      provider: seg.provider,
      lengthM: round(seg.lengthM, 2),
      lossDb: round(seg.lossDb, 3),
      leg: seg.leg || 'both',
      cost: isNum(seg.cost) ? seg.cost : null,
      reference: seg.reference || null
    };
  });
}

/** Intermediate junctions on a leg: the places a joint closure sits, not every bend. */
function jointNodes(graph, nodes) {
  const out = [];
  for (let i = 1; i < nodes.length - 1; i++) {
    const id = nodes[i];
    const degree = (graph.adjacency.get(id) || []).length;
    if (degree < 3) continue;
    const node = graph.nodes.get(id);
    out.push({ nodeId: id, lat: node.lat, lon: node.lon, degree: degree });
  }
  return out;
}

/**
 * A span may use fewer strands than its cable carries, never more.
 *
 * `design.cableFor` answers with the largest cable in the ladder when nothing in the ladder fits, which
 * is correct for an auto-design tree (the tree bundles cables per span) and wrong for a circuit (one
 * cable per leg). An explicit `cable` is never checked by the ladder at all, so a 24-fibre link could be
 * designed on 2-fibre drop cable and come back `ok` with a BOM nobody can splice - the overbooking
 * `network.strandLedger` refuses in a plant. The refusal names the cables that would carry the count,
 * because "that one is too small" is only half an answer.
 *
 * The length is the other half, and it is read here because this is the one place the ladder's choice
 * and a named `cable` converge. `design.cableForSpan` falls back to the ladder's largest rung when the
 * ladder names no distribution cable at the span's fibre count, so a ladder of drop rungs alone priced
 * a 415.32 m DC-to-DC leg on `g657a2-drop-12` - an 800 m drum of flat drop (gh#589) - while the same
 * ladder refuses the same span through `design.synthesise`, whose `dropClassRefusals` reads the plant
 * back. A saved plant that breaks the rule is a `network.validate` warning, because a long rural drop
 * is real; a circuit is a purchase order for a duct run, and there is no drop leg in it. The figure is
 * `engine/cable-class.ts`'s, so the three readers cannot drift apart on it.
 */
function cableForFibres(cable, fibres, registry, lengthM) {
  if (cable.fiberCount < fibres) {
    const fits = registry.all('cable')
      .filter(function (c) { return c.fiberCount >= fibres; })
      .map(function (c) { return c.model; })
      .sort();
    throw new Error('cable "' + cable.model + '" carries ' + cable.fiberCount +
      ' fibres but this link asks for ' + fibres + ' per leg - a span cannot use more strands than its cable has' +
      (fits.length
        ? '; cables that carry ' + fibres + ' fibres: ' + fits.join(', ')
        : '; no cable in the catalogue carries ' + fibres + ' fibres'));
  }
  if (!isNum(lengthM) || lengthM <= cableClass.DROP_CABLE_MAX_M || !cableClass.isDropCable(cable)) return cable;
  // The model cited is the default ladder's answer for this span, not a catalogue sort: the ladder is
  // richest-first and `cableFor` takes the smallest rung that fits, so `g652d-loose-12` is what the
  // engine itself buys for a 12-fibre leg over the limit. Naming the first eligible model by id would
  // have advised a blown microduct cable to a caller buying a duct run - the same "order in the
  // catalogue is a preference, never a match" trap `cableFor` documents.
  const onDefault = designModule.DEFAULT_LADDER
    .filter(function (model) { return registry.has('cable', model); })
    .map(function (model) { return registry.get('cable', model); })
    .filter(function (c) { return c.fiberCount >= fibres && !cableClass.isDropCable(c); })
    .sort(function (a, b) { return a.fiberCount - b.fiberCount || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0); });
  throw new TypeError('cable "' + cable.model + '" is drop cable, and this leg measures ' + round(lengthM, 2) +
    ' m - drop cable is the last leg, one cable at most ' + cableClass.DROP_CABLE_MAX_M + ' m (SPEC section 5), ' +
    'so a leg that long is a distribution run: it needs a distribution cable at ' + fibres + ' fibres or more' +
    (onDefault.length
      ? ', and the default ladder buys "' + onDefault[0].model + '" for it - name one as "cable", or put one in the "ladder"'
      : ' - name one as "cable", or put one in the "ladder"'));
}

/**
 * The closure the BOM orders, looked up and sized.
 *
 * `closure` was the one option this module echoed instead of read: `opts.closure` went straight into
 * `bom.closures.model`, so `closure: 'mufa-inline-99'` answered `ok` with a part nobody can buy, and
 * a 48-fibre leg through one joint billed a 24-splice mufa with nothing said. Every other part on the
 * order is resolved first - the optic by `budget.pointToPoint`, the cable by `cableForSpan` /
 * `cableForFibres` - and an unknown model there names the ones that exist. The plant agrees: an
 * unknown closure on a node is a `validate` error.
 *
 * Capacity is a warning, not a refusal, and that is deliberate: the plant reports the same overrun as
 * a note (`engine/network.js`, `splicesAtClosure`), the optic still carries the light, and the joint
 * can be built with a larger closure - so the link names the ones that hold `splicesPerJoint` and
 * leaves the choice with the caller, rather than refusing a circuit whose glass is fine.
 */
const INLINE_CLOSURE_TYPES = ['inline', 'mufa'];

function closureForLink(model, splicesPerClosure, registry) {
  let spec;
  try {
    spec = registry.get('closure', model);
  } catch (e) {
    const known = registry.all('closure').map(function (c) { return c.model; }).sort();
    throw new Error('the link design reads "closure" as a model the closure catalogue carries, and "' +
      model + '" is not one' + (known.length
        ? ' - closure models: ' + known.join(', ')
        : ' - the closure catalogue is empty'));
  }
  if (!isNum(spec.spliceCapacity) || splicesPerClosure <= spec.spliceCapacity) {
    return { spec: spec, warning: null };
  }
  // Only a closure that joins cable in line is an answer to an inline joint; a cabinet, a NAP or a
  // splitter box has the capacity but is the wrong product to bury in a duct at a straight-through
  // splice, so naming one would send the caller to a part that does not fit the job.
  const fits = registry.all('closure').filter(function (c) {
    return INLINE_CLOSURE_TYPES.indexOf(c.type) !== -1 && isNum(c.spliceCapacity) &&
      c.spliceCapacity >= splicesPerClosure;
  }).sort(function (a, b) {
    return a.spliceCapacity - b.spliceCapacity || (a.model < b.model ? -1 : a.model > b.model ? 1 : 0);
  });
  return {
    spec: spec,
    warning: 'closure "' + model + '" would carry ' + splicesPerClosure + ' splices, capacity ' +
      spec.spliceCapacity + ' - a joint splices every strand the cable carries, so this order names a ' +
      'closure that cannot hold its own joint' + (fits.length
        ? '; inline closures that would: ' + fits.map(function (c) { return c.model + ' (' + c.spliceCapacity + ')'; }).join(', ')
        : '; no inline closure in the catalogue holds ' + splicesPerClosure + ' splices')
  };
}

/**
 * The joints both legs pass through, as one clause: `both legs pass through 2 shared joint nodes
 * (51.500000,-0.099000; 51.500000,-0.098000): one failure in any of those chambers takes out both
 * legs`.
 *
 * A metre figure cannot express this - it is 0 m of shared duct - so the clause names the chambers, by
 * coordinate, which is how a planner finds them on the drawing. Ids are not printed: a vertex id is
 * `planarize`'s own numbering, not something on a map or in a duct record.
 */
function describeSharedJoints(joints) {
  if (!joints || !joints.length) return null;
  const one = joints.length === 1;
  return 'both legs pass through ' + joints.length + ' shared joint ' + (one ? 'node' : 'nodes') +
    ' (' + joints.map(function (joint) { return latLon(joint); }).join('; ') + '): one failure in ' +
    (one ? 'that chamber' : 'any of those chambers') + ' takes out both legs';
}

function describeShared(segment) {
  if (segment.kind === 'site-spur') {
    return segment.lengthM + ' m of site drop' + (segment.name ? ' at ' + segment.name : '') +
      ' shared by both legs';
  }
  return segment.lengthM + ' m of duct ' + latLon(segment.from) + ' -> ' + latLon(segment.to) +
    (segment.edgeId ? ' (' + segment.edgeId + ')' : '');
}

/**
 * The pad a budget asks for, whichever fault asked for it: an overload pads directly (`attenuator`),
 * a module that is only too loud at the top of its launch window pads via `launchWindowPad`. Null
 * when this direction asks for no pad, so a caller can tell "no pad" from "a pad of zero".
 *
 * The object is returned, not the number: `padDb` is the smallest pad that clears the fault and
 * `maxPadDb` the largest that still leaves this direction's margin and class, and a sentence that
 * names one size for both directions needs both halves to know whether that size can be bought.
 */
function requestedPad(result) {
  if (!result) return null;
  if (result.attenuator && isNum(result.attenuator.padDb)) return result.attenuator;
  if (result.launchWindowPad && isNum(result.launchWindowPad.padDb)) return result.launchWindowPad;
  return null;
}

/**
 * One pad sits in both paths of a circuit, so when both directions ask for one the report names the
 * single size to buy - but only a size both directions can take. `padDb` is a floor and `maxPadDb` a
 * ceiling per direction: a pad above the ceiling does not fix the link, it pushes that receiver below
 * sensitivity + margin with a part bought for it. Where the two windows do not overlap, no size is
 * offered and the sentence says the pair needs a different optic. At a 20 dB reserve neither direction
 * can take a pad at all, and naming one anyway told a planner to buy a part its own reason had just
 * ruled out (#203).
 */
function sharedPadSentence(down, up) {
  const downPad = requestedPad(down);
  const upPad = requestedPad(up);
  if (!downPad || !upPad) return '';
  const buy = Math.max(downPad.padDb, upPad.padDb);
  const limit = Math.min(downPad.maxPadDb, upPad.maxPadDb);
  if (downPad.fits && upPad.fits && buy <= limit) {
    return ' One pad is ODN loss in both directions: buy the larger, ' + buy + ' dB.';
  }
  const why = [];
  if (!downPad.fits) why.push('the downstream direction cannot take one at all');
  if (!upPad.fits) why.push('the upstream direction cannot take one at all');
  if (!why.length) {
    why.push('the ' + buy + ' dB the louder direction needs is over the ' + limit +
      ' dB the tighter one allows');
  }
  return ' No single pad clears both directions (' + downPad.padDb + ' dB downstream, ' + upPad.padDb +
    ' dB upstream) - ' + why.join(' and ') + ' - so this pair needs a different optic.';
}

/** One verdict for a set of them: any fail fails, else any marginal, else ok. Null for an empty set. */
function worstVerdict(verdicts) {
  if (!verdicts.length) return null;
  if (verdicts.indexOf('fail') !== -1) return 'fail';
  if (verdicts.indexOf('marginal') !== -1) return 'marginal';
  return 'ok';
}

/**
 * How the legs were measured, in one sentence that names the count it measured.
 *
 * A circuit is two legs when the graph carries a protected pair, and one when it does not: a
 * caller's `protection: "single"`, a graph with a single route, or two sites that snap to one
 * vertex. The sentence used to say "Both legs" in every case, because it was written when the
 * graph was parsed and nothing had been routed yet - so a one-leg answer carried "Both legs are
 * routed along the 6-edge duct/street graph" beside `legs: 1` and its own "there is one leg and no
 * protection" note. The count here is the one the answer reports, so the two cannot disagree.
 */
function linkRouteNote(stats, legCount, spurM) {
  const routed = (legCount > 1 ? 'Both legs are' : 'The leg is') +
    ' routed along the ' + stats.edges + '-edge duct/street graph (' + stats.lengthKm +
    ' km of network); ';
  // `ownM` is the cable a leg buys, and it carries both site drops as well as the routed duct - the
  // straight-line gap from a set-back building to the centreline it snapped to. The sentence said
  // "no length in this result is a straight-line estimate" beside a leg that billed 44.48 m of it,
  // a claim the answer itself contradicts in `legs[].spurM` and in the geometry `route` draws. The
  // site drops are named instead, with the metres, and only when there are any: a site on the duct
  // has nothing to disclose and keeps the routed-only sentence.
  if (spurM > 0) {
    return routed + 'no routed metre is a straight-line estimate, but ownM also bills the ' + spurM +
      ' m of site drop between the sites and the duct, and those metres are straight-line.';
  }
  return routed + 'no length in this result is a straight-line estimate.';
}

/**
 * A link that cannot be drawn is still a report: the sites, the method, and the one reason it failed.
 * It is never a straight line pretending to be a duct route.
 *
 * `snaps` is the snap that actually happened, passed in rather than dropped (gh#567). On a graph of
 * two components both sites are ON the network and the refusal is about the space between them; the
 * report used to answer `onNetwork: null` for both (`sitesOf(opts, null)`), which is this envelope's
 * word for "this site missed the network", which sent a planner after the wrong fault. A site that
 * genuinely did not snap keeps `null`, because that is what happened to it.
 *
 * `method` is `null` and not `context.method`, for the same reason `sharedM` is null: nothing was
 * measured. `context.method` still held the pre-graph default here, so a refusal that happened on the
 * street graph read `diversity.method: "straight-line"` in the same object whose `routeMethod` named
 * the graph - a shape no caller can act on. `protection.method` is null too, so the two envelopes stay
 * one shape: the key exists on every answer, and a caller reading it does not have to special-case the
 * answer it most needs to interpret.
 *
 * `notes` is empty: the notes this design carries describe a build ("both legs are routed along the
 * N-edge graph" - or "the leg is", when the build has one - and "each leg is bought from the default
 * ladder"), and none of those legs exist here. A
 * refusal describes itself in `reasons`, which names the fault and what to do about it.
 */
function refusal(opts, context, reason, snaps) {
  return {
    ok: false,
    mode: 'link',
    technology: 'p2p',
    routeMethod: context.routeMethod,
    network: context.network,
    sites: sitesOf(opts, snaps),
    protection: { requested: opts.protection, achieved: false, legs: 0, method: null },
    legs: [],
    paths: [],
    runs: [],
    diversity: {
      requested: opts.protection,
      achieved: false,
      method: null,
      legs: 0,
      sharedM: null,
      shared: [],
      sharedNodes: [],
      sharedNodeCount: 0,
      leasedSharedM: 0,
      leasedShared: [],
      sentence: 'no route was found: ' + reason
    },
    // Nothing was built, so no lease rides a leg: the segments are still listed, marked unattached.
    thirdParty: thirdPartyReport(opts, []),
    bom: null,
    verdict: 'fail',
    // Nothing was routed, so there is no path to read in either direction.
    upstreamVerdict: null,
    reasons: [reason],
    warnings: [],
    notes: []
  };
}

function sitesOf(opts, snaps) {
  function one(key) {
    const site = opts.sites[key];
    const snap = snaps && snaps[key] ? snaps[key] : null;
    return {
      name: site.name,
      lat: site.lat,
      lon: site.lon,
      onNetwork: snap ? { nodeId: snap.nodeId, lat: snap.at.lat, lon: snap.at.lon } : null,
      spurM: snap ? snap.spurM : null
    };
  }
  return { a: one('a'), b: one('b') };
}

/**
 * The leased side of the circuit, counted once per physical segment. A segment on `both` legs is one
 * purchase used twice, so it is not doubled in `totalM` or `cost` - but it IS a diversity gap, and the
 * caller is told so.
 *
 * A lease is in the totals only when it rides a leg this circuit actually has. A B-leg segment on a
 * one-leg circuit - `protection: 'single'`, or no graph to draw a second leg on - belongs to a leg that
 * was never built: the light never crosses it, so no budget is charged its loss, and nobody buys it.
 * Counting it anyway made the BOM quote a lease the circuit does not use (`thirdParty.totalM` read
 * 400 m while the one leg carried 100 m of lease), a purchase order for a duct the design does not
 * enter. Those segments are still listed, with `attached: false`, and summed in the `unattached*`
 * fields, because dropping one from the report silently is the other way to be wrong about money.
 */
function thirdPartyReport(opts, legIds) {
  const built = Array.isArray(legIds) ? legIds : [];
  const segments = opts.thirdParty.map(function (seg) {
    return {
      provider: seg.provider,
      lengthM: seg.lengthM,
      lossDb: seg.lossDb,
      leg: seg.leg,
      cost: seg.cost,
      reference: seg.reference,
      attached: seg.leg === 'both' ? built.length > 0 : built.indexOf(seg.leg) !== -1,
      onBothLegs: seg.leg === 'both' && built.length > 1
    };
  });
  const attached = segments.filter(function (seg) { return seg.attached; });
  const unattached = segments.filter(function (seg) { return !seg.attached; });
  function allPriced(list) { return list.every(function (seg) { return seg.cost !== null; }); }
  /**
   * A total the answer has to be able to print, or a refusal naming it.
   *
   * Each lease is finite, but their sum need not be: a lease of 1e308 m on each leg is priced by
   * its own leg's budget (`budget.computeOdn` sums one leg at a time) and then summed here across
   * both, and JSON writes the Infinity as `null`. On `cost` that silence was worse than silence -
   * two priced leases answered `cost: null` beside `costComplete: true`, a circuit reported as fully
   * priced with no price. The budget already has this rule for the sums it makes ("the leased
   * length on this path is beyond what this budget can price"); this report is the one other reader
   * of a leased sum, so it names the term and refuses rather than dropping the figure (gh#900).
   *
   * A `null` that means "a segment is unpriced" is a legitimate answer and never reaches here:
   * `costOf` only sums a list where every segment stated a price, and answers null otherwise.
   */
  function printableTotal(value, what) {
    if (isFinite(value)) return value;
    throw new TypeError(what + ' sums to Infinity: a total the report cannot print is refused, ' +
      'not answered as null');
  }
  function totalOf(list, pick, places, what) {
    return round(printableTotal(sum(list, pick), what), places);
  }
  function costOf(list, what) {
    if (!list.length) return 0;
    if (!allPriced(list)) return null;
    return printableTotal(sum(list, function (seg) { return seg.cost; }), what);
  }
  return {
    segments: segments,
    totalM: totalOf(attached, function (seg) { return seg.lengthM; }, 2,
      'the leased length on this circuit'),
    lossDb: totalOf(attached, function (seg) { return seg.lossDb; }, 3,
      'the leased loss on this circuit'),
    cost: costOf(attached, 'the leased cost on this circuit'),
    costComplete: allPriced(attached),
    unattached: unattached,
    unattachedM: totalOf(unattached, function (seg) { return seg.lengthM; }, 2,
      'the leased length not on this circuit'),
    unattachedLossDb: totalOf(unattached, function (seg) { return seg.lossDb; }, 3,
      'the leased loss not on this circuit'),
    unattachedCost: costOf(unattached, 'the leased cost not on this circuit'),
    unattachedCostComplete: allPriced(unattached),
    costUnit: 'unspecified: the caller states cost in whatever unit it buys in; this tool never invents a price',
    inCableBom: false
  };
}

/**
 * Design a site-to-site link.
 *
 * `input`:
 *   sites       { a: { name?, lat, lon }, b: { name?, lat, lon } }   (or `a`/`b`, or `from`/`to`)
 *   optics      { a: model, b: model }                              one optic at each end
 *   network     duct/street geometry: KML text, an array of polylines, or { edges: [...] }
 *   protection  'diverse' (default) | 'single'
 *   fibres, cable, ladder, connectors, splices, splicesPerJoint, marginDb, direction
 *   thirdParty  [{ provider, lengthM, lossDb, leg?: 'a'|'b'|'both', cost? }]
 *
 * Returns `{ ok, mode: 'link', routeMethod, sites, legs, paths, runs, diversity, thirdParty, bom,
 * verdict, reasons, warnings, notes }`. `ok: false` means at least one leg failed its budget or the
 * graph could not route it; the reasons name the leg and the figure.
 */
function design(input, registry) {
  if (!registry) throw new TypeError('link.design needs a parts registry');
  const opts = options(input, registry);
  const notes = [];
  const warnings = [];

  // `method` is not on the context: how a leg was measured is `diversity.method` / `protection.method`
  // (and `runs[].method` is the route method). A second copy on the context was read only by the
  // refusal, which claimed `straight-line` for a route that was never measured (gh#567).
  const context = { routeMethod: 'straight-line x' + opts.routeFactor, network: null, notes: notes };

  let graph = null;
  let snaps = null;
  // The slot of the sentence that says how the legs were measured. It is filled once the legs are
  // known, not when the graph is parsed: a circuit can end up with ONE leg - `protection: "single"`,
  // a graph with a single route, or two sites on one vertex - and "Both legs are routed along ..."
  // beside `legs: 1` is the build half of the sentence gh#567 fixed for a refusal. The slot keeps the
  // note first, where it read before; `-1` is "no graph, so no such sentence".
  let graphNoteAt = -1;
  if (opts.network) {
    graph = street.buildGraph(opts.network, { joinToleranceM: opts.joinToleranceM });
    const stats = graph.stats();
    context.network = stats;
    // The same count noun as the auto-design's: one edge reads `1 edge` (engine/street.js:countNoun).
    context.routeMethod = 'street-graph (' + street.countNoun(stats.edges, 'edge') + ', ' + stats.lengthKm + ' km)';
    graphNoteAt = notes.length;
    notes.push('');

    snaps = {};
    for (const key of ['a', 'b']) {
      const snapped = street.snap(graph, opts.sites[key], { maxSnapM: opts.maxSnapM });
      if (!snapped) {
        return refusal(opts, context, 'site ' + key.toUpperCase() + ' (' + opts.sites[key].name +
          ') is more than ' + opts.maxSnapM + ' m from the nearest duct/street edge - it is not on the network', snaps);
      }
      snaps[key] = snapped;
    }
  } else {
    notes.push('No duct/street network supplied: lengths are straight-line x' + opts.routeFactor +
      ' and no protected leg can be drawn without a graph.');
  }
  if (!opts.ladderSupplied && !opts.cable) {
    // The same sentence `design.synthesise` gives, for the same reason: a ladder the caller did not
    // name is the one the cable BOM is bought from, and an answer that does not say so cannot be
    // checked against what was asked for. Measured on the two-leg grid before this note: a body with
    // no `ladder` bought both legs on `g652d-loose-12` (the default ladder's 12-fibre floor over
    // 300 m) and the reply said only that no network was supplied. `[]` is the documented way to ask
    // for the default, so it is answered with the same sentence rather than treated as "no note".
    //
    // A named `cable` buys every leg directly - `cableForFibres(opts.cable ? registry.get(...) :
    // cableForSpan(...))` below - so the ladder never prices the BOM and the substitution sentence
    // would be false (gh#392: `cable: 'g652d-loose-24'` bought that model while the notes claimed
    // the default ladder). `ladderSupplied` alone is not the condition: the note's subject is which
    // ladder priced the BOM, not which key the caller filled in.
    notes.push('No cable ladder supplied: each leg is bought from the default cable ladder ' +
      designModule.DEFAULT_LADDER.join(', ') + '.');
  }

  let routedLegs = [];
  let diversity = null;
  // Set when both sites attach to one vertex of the graph - two buildings across one street, whose
  // drops land in the same chamber. There is no duct run between them, so there is no pair of legs to
  // draw and `street.diversePaths` is right to refuse two identical points (it is a programming guard
  // on its own API, not a verdict on this link). Left unhandled, that guard surfaced as a refusal of
  // the DEFAULT request - `protection` is `diverse` unless the caller says otherwise - blaming a
  // caller whose two sites are 66 m apart: `a link needs two different points on the network`. The
  // link is buildable and has a one-leg answer: 0 m of duct, Site A's drop, the chamber, Site B's
  // drop. The chamber is a splice, so it is a joint, and one chamber both drops land in is the reason
  // the circuit is not protected - stated, not thrown.
  let coincidentAt = null;
  if (graph) {
    if (snaps.a.nodeId === snaps.b.nodeId) {
      coincidentAt = graph.nodes.get(snaps.a.nodeId);
      routedLegs = [{
        nodes: [snaps.a.nodeId],
        edges: [],
        lengthM: 0,
        route: [{ lat: coincidentAt.lat, lon: coincidentAt.lon }]
      }];
      diversity = {
        requested: opts.protection,
        method: 'coincident',
        disjoint: false,
        shared: [],
        sharedM: 0,
        sharedNodes: []
      };
      notes.push('Both sites attach to the same node on the duct graph (' + latLon(coincidentAt) +
        '): there is no duct between them, so the leg is the drop from Site A and the drop from ' +
        'Site B, spliced in that chamber, and no pair of legs can be drawn.');
    } else if (opts.protection === 'diverse') {
      const routed = street.diversePaths(graph, snaps.a.nodeId, snaps.b.nodeId);
      if (!routed) {
        return refusal(opts, context, 'the duct/street graph does not connect ' + opts.sites.a.name +
          ' to ' + opts.sites.b.name + ' - the two sites are on different components', snaps);
      }
      routedLegs = routed.legs;
      diversity = {
        requested: 'diverse',
        method: routed.method,
        disjoint: routed.disjoint,
        shared: routed.shared,
        sharedM: routed.sharedM,
        sharedNodes: routed.sharedNodes || []
      };
      if (routed.method === 'single-route') {
        notes.push('The graph offers exactly one route between the sites, so there is one leg and no protection.');
      }
    } else {
      const path = street.routePath(graph, snaps.a.nodeId, snaps.b.nodeId);
      if (!path) {
        return refusal(opts, context, 'the duct/street graph does not connect ' + opts.sites.a.name +
          ' to ' + opts.sites.b.name, snaps);
      }
      routedLegs = [path];
      diversity = { requested: 'single', method: 'shortest-path', disjoint: false, shared: [], sharedM: null, sharedNodes: [] };
    }
  } else {
    const chord = round(geo.distanceM(opts.sites.a, opts.sites.b) * opts.routeFactor, 2);
    routedLegs = [{
      nodes: [],
      edges: [],
      lengthM: chord,
      route: [{ lat: opts.sites.a.lat, lon: opts.sites.a.lon }, { lat: opts.sites.b.lat, lon: opts.sites.b.lon }]
    }];
    diversity = { requested: opts.protection, method: 'straight-line', disjoint: false, shared: [], sharedM: null, sharedNodes: [] };
  }

  const spurA = graph ? snaps.a.spurM : 0;
  const spurB = graph ? snaps.b.spurM : 0;
  const spurM = round(spurA + spurB, 2);

  // After the spurs are known: the note says whether the leg bills a straight-line site drop, so it
  // cannot be written while the graph is parsed, before anything was snapped or measured.
  if (graphNoteAt >= 0) notes[graphNoteAt] = linkRouteNote(context.network, routedLegs.length, spurM);
  const legs = [];

  routedLegs.forEach(function (routed, index) {
    const id = index === 0 ? 'a' : 'b';
    const label = index === 0 ? 'A-leg' : 'B-leg';
    const ownM = round(routed.lengthM + spurM, 2);
    const leased = opts.thirdParty.filter(function (seg) { return seg.leg === 'both' || seg.leg === id; });
    const leasedM = round(sum(leased, function (seg) { return seg.lengthM; }), 2);
    // The chamber both drops meet in is a joint whatever the graph's degrees say: an interior vertex
    // is a joint because cable runs through it, and this one is where A's drop is spliced to B's.
    const joints = coincidentAt
      ? [{ nodeId: snaps.a.nodeId, lat: coincidentAt.lat, lon: coincidentAt.lon,
          degree: (graph.adjacency.get(snaps.a.nodeId) || []).length }]
      : (graph ? jointNodes(graph, routed.nodes) : []);
    // The drawn leg covers the cable the leg buys. `routed.route` is the duct geometry between the two
    // snap points; the site drops (`spurA`, `spurB`) are measured into `ownM` and paid for by the BOM,
    // so leaving them out of the route drew a circuit that ended at a manhole 44.5 m from the building
    // while the cable line billed the last metres. Auto-design attaches the terminal to a run for the
    // same reason. Only a non-zero drop is added, so a site already on the duct is not pinned twice.
    const route = routed.route.slice();
    if (spurA > 0) route.unshift({ lat: opts.sites.a.lat, lon: opts.sites.a.lon });
    if (spurB > 0) route.push({ lat: opts.sites.b.lat, lon: opts.sites.b.lon });
    // One splice event per joint on the path, not one per strand. A joint splices every strand the
    // cable carries - that is the crew's count (`splices`, below, times `splicesPerJoint`) - but the
    // light on any one strand crosses the joint once, which is what the budget charges (SPEC §3: "a
    // closure node: one splice"). Handing the crew's count to `budget.pointToPoint` charged a 24-fibre
    // leg 24 splices at a single joint and lost 2.3 dB to the cable's fibre count: the same duct route
    // came out `ok` on 2 fibres and `fail` on 24 with no change to the glass or the optics.
    const spliceEvents = opts.splices !== undefined ? opts.splices : joints.length;
    const splices = round(spliceEvents * opts.splicesPerJoint, 0);
    const cable = cableForFibres(
      opts.cable
        ? registry.get('cable', opts.cable)
        : designModule.cableForSpan(opts.fibres, ownM, opts.ladder, registry),
      opts.fibres, registry, ownM)

    // One path of glass, so both directions are the same ODN: the inputs are built once and only the
    // launch and the receiver change with `direction`. A fresh object per call because the budget
    // reads the arrays it is handed.
    function budgetInputs(direction) {
      return {
        headEnd: { model: opts.optics.a },
        cpe: { model: opts.optics.b },
        spans: ownM > 0 ? [{ cable: cable.model, lengthM: ownM }] : [],
        splices: spliceEvents,
        connectors: opts.connectors,
        thirdParty: leased.map(function (seg) {
          return { provider: seg.provider, lengthM: seg.lengthM, lossDb: seg.lossDb };
        }),
        marginDb: opts.marginDb,
        // The parts the plant budget would charge for the same glass. Both directions of a circuit
        // are the same ODN, so both pay the same connector and splice and carry the same slack.
        connectorModel: opts.connectorModel,
        spliceModel: opts.spliceModel,
        allowanceDb: opts.allowanceDb,
        // Both directions pay the same launch: the knob is the power of the optic that transmits in
        // the direction being budgeted, which is what `pointToPoint` reads it as.
        txDbm: opts.txDbm,
        direction: direction
      };
    }
    const budgetResult = budget.pointToPoint(budgetInputs(opts.direction), registry);
    budgetResult.warnings.forEach(function (w) { warnings.push(label + ': ' + w); });

    // A circuit is two links over one path: A launches into B at one wavelength, B launches into A
    // at the other. `pointToPoint` answers either direction (`direction: 'up'` reads the head-end
    // receiver), but the report only ever asked for the requested one, defaulting to down - so a 1G
    // circuit with an LX at the near end and an EX at the far end came back `ok` while the same ODN
    // read upstream was `fail`: the far optic launches -1 dBm into the head-end receiver's -3 dBm
    // overload point, and the fix is a 5 dB pad, not more reach. The two directions are not symmetric
    // whenever the ends are different optics, and a circuit's report is where that has to show.
    // This is the gap #185 fixed on the plant surfaces, with the same treatment: the upstream verdict
    // is reported (`upstream`, `upstreamVerdict`) and warned about by name, but `verdict` stays the
    // direction the caller asked for - gating a design on its upstream direction is the open decision
    // in #185/#111, and this module does not take it here.
    //
    // Only a failing direction is warned about, never its `warnings`: the launch-window band asks for
    // a pad sized from one receiver, and a second pad sentence for the same glass reads as a second
    // pad to buy. When both directions name a pad, the sentence says which size to buy - if a size
    // that clears both exists at all.
    //
    // The launch-window *range* sentence is not that sentence and is not the same fault twice: it
    // says the launch the caller asked for is outside an optic's own published window. `txDbm` is one
    // launch for both passes, and the pass that transmits it is the customer's optic - a duplex pair
    // forces both ends to publish the same window, so there the two directions say the same thing, but
    // a single-fibre pair does not. Dropped with the pad band, a circuit priced at a launch the far
    // module cannot make answered `ok` in silence: -2 dBm from a BX10-U whose ceiling is -3 dBm over
    // 7 km of glass is clean downstream, clean upstream, and no sentence anywhere on the report.
    const up = opts.direction === 'up' ? budgetResult : budget.pointToPoint(budgetInputs('up'), registry);
    if (up !== budgetResult && up.verdict === 'fail') {
      warnings.push(label + ': fails upstream over the same path - ' + up.reasons.join('; ') +
        sharedPadSentence(budgetResult, up));
    }
    // One row at both ends is one optic, so the near end's sentence already named it and the window it
    // publishes; a second copy would report one fault twice.
    if (up !== budgetResult && opts.optics.a !== opts.optics.b) {
      up.warnings.forEach(function (w) {
        // The band, not the window check: the pad sentence is about one receiver and is appended
        // last by `pointToPoint`, so only the launch-range warning is taken from the far pass.
        if (w.indexOf('requested transmit power ') === 0) warnings.push(label + ': ' + w);
      });
    }

    legs.push({
      id: id,
      label: label,
      optics: { a: opts.optics.a, b: opts.optics.b },
      routedM: round(routed.lengthM, 2),
      spurM: spurM,
      ownM: ownM,
      leasedM: leasedM,
      lengthM: round(ownM + leasedM, 2),
      joints: joints,
      spliceEvents: spliceEvents,
      splices: splices,
      cable: cable.model,
      fiberCount: cable.fiberCount,
      edges: routed.edges.map(function (edge) { return edge.edgeId; }),
      route: route,
      budget: budgetResult,
      verdict: budgetResult.verdict,
      // Always the upstream direction, whatever `direction` asked for: when the caller asked for
      // `up` this is the same object as `budget`, never a field that quietly means "the other one".
      upstream: up,
      upstreamVerdict: up.verdict
    });
  });

  // A leased segment on a leg that was never built is dropped from the budget and the cost, so the
  // warning has to say which one and why. `protection: 'single'` is the obvious case; the other is a
  // diverse request with no graph to draw a second leg on, which is one straight-line leg and no B-leg.
  const builtLegs = legs.map(function (leg) { return leg.id; });
  const orphaned = opts.thirdParty.filter(function (seg) {
    return seg.leg !== 'both' && builtLegs.indexOf(seg.leg) === -1;
  });
  if (orphaned.length) {
    warnings.push((opts.protection === 'single'
      ? 'protection is single'
      : 'no B-leg could be drawn (this circuit has one leg)') +
      ', so the leased segment(s) assigned to the B-leg (' +
      orphaned.map(function (seg) { return seg.provider; }).join(', ') + ') are not part of the circuit');
  }

  // ---- diversity report ---------------------------------------------------------
  const shared = (diversity.shared || []).slice();
  let sharedM = diversity.sharedM === null || diversity.sharedM === undefined ? 0 : diversity.sharedM;
  if (legs.length > 1 && spurM > 0) {
    // One entry per site that actually needs a drop, each with its own run. This pushed ONE entry
    // whose `from`/`to` were the two sites - and everywhere else in this list a segment's `from`/`to`
    // are the endpoints of one physical run (a duct uses its own edge's). So the report drew a cable
    // from DC-West to DC-East: 443.0 m of geometry quoted at the 27.68 m of the two drops it stood
    // for, across the block the router had just refused to cross (gh#989). The shared metres were
    // always the two drops, one at each site; `snaps[key].at` is where each site joins the network,
    // and a site snapped onto a vertex has no drop and contributes no entry.
    for (const key of ['a', 'b']) {
      const snap = snaps ? snaps[key] : null;
      if (!snap || !snap.at || !(snap.spurM > 0)) continue;
      const site = opts.sites[key];
      shared.push({
        kind: 'site-spur',
        site: key,
        name: site.name,
        edgeId: null,
        lengthM: round(snap.spurM, 2),
        from: { lat: site.lat, lon: site.lon },
        to: { lat: snap.at.lat, lon: snap.at.lon }
      });
    }
    sharedM = round(sharedM + spurM, 2);
  }
  const leasedShared = legs.length > 1 ? opts.thirdParty.filter(function (seg) { return seg.leg === 'both'; }) : [];
  const leasedSharedM = round(sum(leasedShared, function (seg) { return seg.lengthM; }), 2);
  // The joints both legs pass through (`street.diversePaths` reports them). Edge-disjoint is not the
  // same as diverse: two legs can share no duct at all and still meet in one chamber, and one fire or
  // one excavation there takes out both. Zero shared metres with a shared joint is not protection
  // achieved, so it counts here and the sentence names it.
  const sharedNodes = legs.length > 1 ? (diversity.sharedNodes || []) : [];
  const achieved = legs.length > 1 && sharedM === 0 && leasedSharedM === 0 && sharedNodes.length === 0;

  let sentence;
  if (legs.length < 2) {
    if (diversity.method === 'coincident') {
      sentence = 'both sites attach to the same node on the network (' + latLon(coincidentAt) + '): the two ' +
        'site drops meet in one chamber, so there is no duct run between them and nothing to protect';
    } else if (diversity.method === 'straight-line') {
      sentence = 'one straight-line leg: without a graph no protected pair can be drawn';
    } else if (diversity.requested === 'single') {
      // The caller asked for one leg, so the reason is the request and not the duct (gh#118). This
      // branch used to fall through to the graph sentence below: on the `test/link-design` grid the
      // same network gives two edge-disjoint legs under the `diverse` default, while
      // `protection: 'single'` reported "the graph offers a single route between the sites" - a claim
      // about the duct, which a planner reads as the reason to build a second one.
      sentence = 'one leg: protection is "single", so the shortest route is built and the circuit is unprotected';
    } else {
      sentence = 'one leg only: the graph offers a single route between the sites, so the circuit is unprotected';
    }
  } else if (achieved) {
    sentence = 'the two legs are edge-disjoint along the supplied graph: ' + legs[0].routedM.toFixed(1) +
      ' m and ' + legs[1].routedM.toFixed(1) + ' m, 0 m shared';
  } else {
    const bits = [];
    if (sharedM > 0) {
      bits.push(sharedM + ' m across ' + shared.length + ' shared segment(s): ' +
        shared.map(describeShared).join('; '));
    }
    if (leasedSharedM > 0) {
      const providers = leasedShared.map(function (seg) { return seg.provider; });
      bits.push('a ' + leasedSharedM + ' m leased segment (' + providers.join(', ') + ') carried on both legs');
    }
    const joints = describeSharedJoints(sharedNodes);
    if (bits.length) {
      sentence = 'diverse except ' + bits.join(' and ') + (joints ? ', and ' + joints : '');
    } else {
      // No duct and no lease shared, but the legs still meet: the metres read clean and the circuit
      // is not diverse, which is exactly the case that used to be answered as fully protected.
      sentence = 'no duct is shared, but ' + joints;
    }
  }

  if (opts.protection === 'diverse' && !achieved) {
    warnings.push('protection was requested but the legs are not diverse: ' + sentence);
  }

  // ---- the closure the BOM orders -------------------------------------------------
  // Resolved once, after routing: a leg with no interior joint buys no closure, so a small default
  // there is not a defect and must not be warned about. A splice event that melds nothing (`splices`
  // given as 0) makes no splices, so capacity is not the question at that joint either.
  // A chamber both legs pass through is ONE closure holding both legs' joints, not one per leg.
  //
  // This is the rule `engine/design.js` applies to a planted tree (a closure is sized by its joint,
  // gh#1080), read for a circuit. The count was `sum(legs, leg => leg.joints.length)` and the size
  // `opts.splicesPerJoint`, both of which answer a one-leg question: on the four-way block of
  // `test/link-shared-chamber-closure.test.js` (24 fibres, two edge-disjoint legs meeting at one
  // degree-4 chamber) it bought `{ model: 'mufa-inline-24', count: 2 }` - two 24-splice boxes for one
  // chamber whose joint is 48 splices, the figure `bom.splices` states a few lines below. A crew has
  // one hole to open and one joint to make in it, so the answer is one box that holds the splices of
  // every leg through it; where the catalogue has none, `closureForLink` names the shortfall in its
  // warning exactly as it does for a single leg.
  //
  // The splices in one chamber are one per fibre per leg: each leg's cable enters the box and leaves
  // it, so both legs' 24 fibres are spliced there. A stated `splices` count is not a graph joint
  // (gh#973 owns what that reserve is per), so a circuit with no joint on its route keeps the
  // one-joint reading it has always had.
  const legsAtChamber = new Map();
  legs.forEach(function (leg) {
    leg.joints.forEach(function (joint) {
      legsAtChamber.set(joint.nodeId, (legsAtChamber.get(joint.nodeId) || 0) + 1);
    });
  });
  const jointCount = legsAtChamber.size;
  // One model is ordered for the whole circuit, so the size asked for is the largest joint in it.
  let mostLegsAtOneChamber = 1;
  legsAtChamber.forEach(function (legsHere) {
    if (legsHere > mostLegsAtOneChamber) mostLegsAtOneChamber = legsHere;
  });
  const splicesPerClosure = legs.some(function (leg) { return leg.spliceEvents > 0; })
    ? opts.splicesPerJoint * mostLegsAtOneChamber
    : 0;
  const closureChoice = closureForLink(opts.closure, splicesPerClosure, registry);
  if (jointCount > 0 && closureChoice.warning) warnings.push(closureChoice.warning);

  // ---- bill of materials --------------------------------------------------------
  const bomSpans = legs.filter(function (leg) { return leg.ownM > 0; }).map(function (leg) {
    return {
      id: 'link-' + leg.id,
      from: opts.sites.a.name,
      to: opts.sites.b.name,
      cable: leg.cable,
      lengthM: leg.ownM,
      splices: leg.splices,
      closures: leg.joints.length
    };
  });
  const plantBom = bomSpans.length
    ? lengthModule.billOfMaterials({ spans: bomSpans }, registry,
      opts.overlengthPct === undefined ? {} : { overlengthPct: opts.overlengthPct })
    : { lines: [], byCable: [] };
  const byCable = plantBom.byCable;
  const thirdParty = thirdPartyReport(opts, legs.map(function (leg) { return leg.id; }));
  const bom = {
    cable: byCable,
    lengths: plantBom.lines,
    cableM: round(sum(bomSpans, function (span) { return span.lengthM; }), 2),
    designM: round(sum(byCable, function (row) { return row.designM; }), 2),
    // The term is defined once (AUTO-DESIGN.md, GLOSSARY.md): span length x bundles x fibres, and
    // `design.js`'s `bomOf` computes exactly that. Reading `designM` here priced the route plus the
    // overlength and the splice/closure reserves, so the same 12-fibre, 1164.22 m circuit reported
    // 14389.8 fibre-metres from a link and 13970.6 from the documented formula - two numbers under
    // one name (gh#330). `designM` and `purchaseM` keep their own figures below.
    fibreMetres: round(sum(plantBom.lines, function (line) {
      return line.routeM * (line.bundles || 1) * line.fiberCount;
    }), 1),
    drums: sum(byCable, function (row) { return row.drums; }),
    splices: sum(legs, function (leg) { return leg.splices; }),
    closures: {
      model: closureChoice.spec.model,
      count: jointCount
    },
    // The model the budget charged, not a constant: `bom.connectors.model` read `sc-apc` whatever
    // the circuit was budgeted on, so an order could buy a part its own loss figures did not
    // describe (gh#319). `options` resolved it against the catalogue, so it is a part a supplier
    // sells; absent means the budget's default, which is the same one the breakdown names.
    connectors: {
      model: opts.connectorModel || budget.DEFAULT_CONNECTOR_MODEL,
      count: opts.connectors * legs.length
    },
    thirdParty: thirdParty,
    leasedTotalM: thirdParty.totalM
  };

  const verdicts = legs.map(function (leg) { return leg.verdict; });
  const verdict = verdicts.indexOf('fail') !== -1 ? 'fail'
    : (verdicts.indexOf('marginal') !== -1 ? 'marginal' : 'ok');
  const reasons = [];
  legs.forEach(function (leg) {
    leg.budget.reasons.forEach(function (reason) { reasons.push(leg.label + ': ' + reason); });
  });

  return {
    ok: verdict !== 'fail' && legs.length > 0,
    mode: 'link',
    technology: 'p2p',
    routeMethod: context.routeMethod,
    network: context.network,
    sites: sitesOf(opts, snaps),
    protection: {
      requested: opts.protection,
      achieved: achieved,
      legs: legs.length,
      method: diversity.method
    },
    legs: legs,
    paths: legs.map(function (leg) {
      return { id: leg.id, lengthM: leg.lengthM, edges: leg.edges, route: leg.route };
    }),
    runs: legs.map(function (leg) {
      return {
        id: 'link-' + leg.id,
        leg: leg.id,
        from: opts.sites.a.name,
        to: opts.sites.b.name,
        cable: leg.cable,
        lengthM: leg.lengthM,
        routedM: leg.routedM,
        ownM: leg.ownM,
        leasedM: leg.leasedM,
        purpose: 'link',
        method: context.routeMethod,
        route: leg.route
      };
    }),
    diversity: {
      requested: opts.protection,
      achieved: achieved,
      method: diversity.method,
      legs: legs.length,
      shared: shared,
      sharedM: legs.length > 1 ? round(sharedM, 2) : null,
      sharedNodes: sharedNodes,
      sharedNodeCount: sharedNodes.length,
      leasedShared: leasedShared,
      leasedSharedM: leasedSharedM,
      sentence: sentence
    },
    thirdParty: thirdParty,
    bom: bom,
    verdict: verdict,
    // The other half of the circuit, for a caller that reads one field instead of walking `legs`.
    // The worst of the legs, so a protected pair is only ok upstream when both legs are.
    upstreamVerdict: worstVerdict(legs.map(function (leg) { return leg.upstreamVerdict; })),
    reasons: reasons,
    warnings: warnings,
    notes: notes
  };
}

module.exports = {
  DEFAULTS: DEFAULTS,
  LINK_OPTION_FIELDS: LINK_OPTION_FIELDS,
  design: design,
  jointNodes: jointNodes,
  thirdPartySegments: thirdPartySegments
};
