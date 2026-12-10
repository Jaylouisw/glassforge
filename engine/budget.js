'use strict';
/**
 * Optical budgets: the arithmetic that decides whether a design lights.
 *
 * Two kinds of link, one loss model:
 *
 *   PON     OLT ── splitter(s) ── ONT      `opticalBudget`
 *   active  optic ────────────── optic     `pointToPoint`
 *
 * Both are the same sum — fibre + splices + connectors + splitters + allowance — charged against a
 * receiver. What differs is where the ends get their figures from and what the second verdict means:
 * a PON is held to its ITU-T class budget (28/32/35 dB), while an active link is held to the loss its
 * own pair of transceivers can afford (`launch − sensitivity`). Keeping both in one file is what stops
 * them drifting into two definitions of "loss".
 *
 * Three things make this more than a subtraction:
 *
 * 1. **The loss is wavelength-specific.** 1490 nm downstream and 1310 nm upstream attenuate
 *    differently through the same glass. A cable that does not publish the window being asked for is
 *    an error - never a silent zero.
 * 2. **Two verdicts, not one.** The receiver has to see enough power (`headroomDb` above sensitivity)
 *    *and* the plant has to stay inside the budget the technology allows (`classHeadroomDb`). A link
 *    can pass the first and fail the second.
 * 3. **A design margin is not optional.** A network that computes to 0.2 dB of headroom does not work
 *    in the rain; `marginDb` (default 3) is the design reserve.
 */

const partsModule = require('./parts');
const designFields = require('./design-fields');
const opticWindow = require('./optic-window');
const opticPair = require('./optic-pair');

const DEFAULT_SPLICE_MODEL = 'fusion';
const DEFAULT_CONNECTOR_MODEL = 'sc-apc';
const DEFAULT_MARGIN_DB = 3;
const DEFAULT_WAVELENGTH = { down: '1490', up: '1310' };

/**
 * The carriers a PON actually has, per direction: the OLT launches downstream at 1490 nm (1550 nm
 * for an RF video overlay) and the ONT launches upstream at 1310 nm.
 *
 * `wavelength` used to be read independently of `direction`, so any of the three was accepted in
 * either one and an *upstream* verdict could be computed at a downstream wavelength - a figure for a
 * link no PON has, on an answer labelled "Upstream". It is not a rounding difference: the same 16 km
 * GPON B+ plant through a 1:64 is `fail` upstream at 1310 nm (ODN 27.10 dB, headroom 1.40 dB against
 * a 3 dB margin) and `marginal` labelled 1550 nm (ODN 24.86 dB, headroom 3.64 dB), because 16 km of
 * G.652.D attenuates 5.60 dB at 1310 and 3.36 dB at 1550. The loss is wavelength-specific, so a pair
 * no PON carries is refused by name - the rule `pointToPoint` already applies to an optic ("a link is
 * budgeted at the wavelength it transmits on").
 */
const PON_WAVELENGTH_BY_DIRECTION = { down: ['1490', '1550'], up: ['1310'] };

/**
 * The windows an XG-PON / XGS-PON plant really uses, which this engine does not price.
 *
 * GPON's pair is 1310 nm upstream and 1490 nm downstream; an XG-PON or XGS-PON plant is 1270 nm
 * upstream and 1577 nm downstream (ITU-T G.987 / G.9807.1 - the figures the XGS-PON rows in
 * `parts/olt/` state in their own notes). `PON_WAVELENGTH_BY_DIRECTION` above is therefore *the
 * GPON pair this engine budgets every PON at*, not a claim about the plant in hand, and a refusal
 * that quoted it as "a PON transmits..." told an XGS-PON caller their ONT launches at 1310 nm - a
 * figure their plant does not use, offered as the reason their own 1270 nm request was refused.
 *
 * The rows here carry the two facts the refusal needs to tell the truth about the plant: its own
 * pair and the Recommendation it comes from. Budgeting at those windows is a separate change (a
 * cable has to publish an attenuation figure there first, and none does yet), so this table changes
 * words only - no loss, verdict or cable choice reads it.
 */
const PON_OWN_WINDOWS = {
  'xg-pon': { down: 1577, up: 1270, name: 'an XG-PON plant', standard: 'ITU-T G.987' },
  'xgs-pon': { down: 1577, up: 1270, name: 'an XGS-PON plant', standard: 'ITU-T G.9807.1' }
};

/**
 * The windows the plant in hand uses, when the OLT row says it is not GPON, or `null`.
 *
 * `olt` may be absent, a model name the caller sent instead of a row, or a row with no `pon`: all
 * three are "no plant known here", which is what a caller with a request body and no registry has.
 * Never throws, because this is read to word a refusal that has already been decided.
 */
function ownWindowsOf(olt) {
  if (!olt || typeof olt !== 'object') return null;
  const pon = typeof olt.pon === 'string' ? olt.pon : '';
  if (Object.prototype.hasOwnProperty.call(PON_OWN_WINDOWS, pon)) return PON_OWN_WINDOWS[pon];
  return null;
}

/**
 * The windows a PON *plant* is budgeted at, downstream first - what its cable has to carry.
 *
 * `PON_WAVELENGTH_BY_DIRECTION.down` holds two legal windows because an RF video overlay rides 1550 nm;
 * the overlay is optional, so only the first downstream window (1490 nm) is required of a cable. The
 * upstream pass is 1310 nm and `direction: 'up'` is a budget the plant surfaces offer, so a cable that
 * publishes 1490 nm alone is still a plant that cannot be priced. Derived from the map above rather
 * than written out again, because two lists of "what a PON transmits on" is how the pair rule and the
 * budget came apart (gh#1006).
 */
const PON_PLANT_WINDOWS = [PON_WAVELENGTH_BY_DIRECTION.down[0], PON_WAVELENGTH_BY_DIRECTION.up[0]];

/**
 * The wavelength a budget was asked for, or `undefined` when the caller named none.
 *
 * A value that is *present and unusable* used to fall through `design.wavelength || default`: an
 * empty form cell became the default wavelength and was echoed, so the caller never learned the
 * field they sent was not read (gh#161 for the PON; the note on `activeWavelength` below for a link).
 * This is the readability half only, and it is a fact about the request, not the plant: no optic in
 * the catalogue is budgeted at "1550 ", so a headend root has no more use for the value than an OLT
 * root and the answer is one 400 either way. The PON **pair** rule is deliberately not part of it -
 * an active link runs each direction at the window of the optic that launches in it - one window for a
 * duplex pair, the launch window for a single-fibre one (gh#1006) - and a legal window that is neither
 * stays `pointToPoint`'s per-optic sentence, row by row.
 *
 * Absent and `null` are absent: `null` means "not set" everywhere else in this model.
 *
 * Only a string or a number is a wavelength. `String(raw)` read everything else as text, and a
 * one-element list is text that looks like a window: `wavelength: [1490]` answered a full
 * downstream budget at 1490 nm - a knob that is present and unusable, read anyway (gh#750) - while
 * `{ nm: 1490 }` was refused as `unknown wavelength "[object Object]"`, a value nobody typed. Every
 * other knob on the same design refuses the shape by name (`got an array (an array)` from marginDb,
 * allowanceDb, txDbm and direction), and this reader is shared by the PON budget, a project's
 * /budget and the active pointToPoint path, so the one silence was on three surfaces. A scalar keeps
 * the sentence it always had: `""`, `0` and `"1550 "` are quoted as the caller wrote them.
 */
function assertWavelengthValue(design) {
  const raw = design.wavelength;
  if (raw === undefined || raw === null) return undefined;
  const scalar = typeof raw === 'string' || typeof raw === 'number';
  const wavelength = scalar ? String(raw) : null;
  if (wavelength === null || partsModule.WAVELENGTHS.indexOf(wavelength) === -1) {
    // A shape is named as a shape as well as quoted, because `[1490]` and `{ nm: 1490 }` are what
    // the caller has to change: the number inside them is already a window.
    const shape = Array.isArray(raw) ? 'a list' : typeof raw === 'object' ? 'an object' : 'a ' + typeof raw;
    throw new Error('unknown wavelength ' + (scalar ? '"' + wavelength + '"' : showValue(raw)) +
      ' - expected one of ' + partsModule.WAVELENGTHS.join(', ') +
      (scalar ? '' : ' (that is ' + shape + ', not a wavelength: send the number itself, e.g. "wavelength": 1490)'));
  }
  return wavelength;
}

/**
 * The OLT row a PON design names, or `null` when this design cannot be read that far.
 *
 * Only used to word a refusal, so it never throws: a design whose `olt` is absent, is a model name,
 * or names a model the registry does not hold is "no plant known here", which is exactly what a
 * caller holding a request body and no plant is. Resolving it separately keeps the *order* of
 * refusals unchanged - the pair rule still fires before `designEnd` names a missing model.
 */
function namedOltOf(design, registry) {
  const input = design && design.olt;
  if (!input || typeof input !== 'object') return null;
  const model = input.model;
  if (typeof model !== 'string' || !model) return null;
  if (!registry.has('olt', model)) return null;
  try {
    return registry.get('olt', model);
  } catch (err) {
    return null;
  }
}

/**
 * Refuse a PON budget whose `wavelength` and `direction` do not describe a link.
 *
 * The value's readability is `assertWavelengthValue` above, which this calls first and which any
 * budget can call on its own. This adds the pair rule on top: a PON is budgeted downstream at 1490 nm
 * (or 1550 for an RF overlay) and upstream at 1310 nm, and an active link is not bound by it.
 *
 * **The pair is the engine's, the windows are the plant's.** `olt` is optional and is the row the
 * design names, used for one thing: naming the plant's own windows when it is an XG-PON or XGS-PON
 * one, whose carriers are 1270 nm up and 1577 nm down (`PON_OWN_WINDOWS`). Without it the sentence is
 * the GPON one this function has always printed, which is right for GPON and is what a caller with no
 * registry gets.
 *
 * `/api/projects/:id/budget` calls this once, before any ONT is budgeted, so an impossible pair is
 * one 400 naming the rule rather than a row repeating it. A plant with no root yet has no pair to
 * break and is not put through it; the value's readability is still checked, by the reader above.
 */
function assertPonWavelength(design, olt) {
  const direction = design.direction === 'up' ? 'up' : 'down';
  const wavelength = assertWavelengthValue(design);
  if (wavelength === undefined) return;
  const legal = PON_WAVELENGTH_BY_DIRECTION[direction];
  if (legal.indexOf(wavelength) !== -1) return;
  const label = direction === 'up' ? 'upstream' : 'downstream';
  throw new Error(label + ' is budgeted at ' +
    (legal.length > 1 ? legal.join(' or ') : legal[0]) + ' nm, not ' + wavelength +
    ' nm - ' + ponPairWords(label, wavelength, ownWindowsOf(olt)));
}

/**
 * Why the pair was refused, in the plant's own terms when the OLT row says they are not GPON's.
 *
 * Two sentences, because the two plants have two answers. A GPON plant (or a caller that handed no
 * row at all) gets the sentence this function has always printed: 1490 nm down, 1310 nm up, and a
 * pair outside them describes a link that does not exist. An XG-PON / XGS-PON plant gets its own
 * windows and the engine's limitation named: 1270 nm *is* the window that ONT launches on, so the
 * request is refused for the window this budget can price, not for a window the plant lacks.
 */
function ponPairWords(label, wavelength, own) {
  if (!own) {
    return 'a PON transmits downstream at 1490 nm (or 1550 for an RF overlay) and upstream at 1310 nm, ' +
      'so an ODN measured at ' + wavelength + ' nm in the ' + label +
      ' direction describes a link that does not exist';
  }
  return own.name + ' transmits downstream at ' + own.down + ' nm and upstream at ' + own.up +
    ' nm (' + own.standard + '), and this engine budgets every PON at the GPON pair - 1490 nm ' +
    'downstream (1550 for an RF overlay) and 1310 nm upstream - so ' + wavelength + ' nm is the ' +
    'window this plant really uses in the ' + label + ' direction, and the engine cannot price it yet';
}

/**
 * The wavelength an active link is budgeted at: the launching optic's own, unless the caller named one.
 *
 * Absent (`undefined`/`null`) is the documented default and echoes as the optic's window. A value
 * that is *present* is read or refused. It used to be `String(design.wavelength || headEnd.wavelengthNm)`,
 * and `""`, `0` and `false` are all falsy - so each was answered `200` at the optic's own 1310 nm
 * with the caller's field never read, the one silence this project refuses. Measured on this engine
 * (10G-LR pair, 1 km): `{"wavelength":""}` and `{"wavelength":0}` both answered
 * `wavelength: "1310", verdict: "ok"`. The PON path has refused exactly these values since #161
 * ("a wavelength the budget cannot read ... is refused by the same check instead of falling through
 * to the default"); docs/API.md says an active plant enforces its own window separately, and this
 * is that enforcement. A value outside the three windows is refused by name; a legal window that is
 * not this optic's stays `pointToPoint`'s mismatch sentence, which names both figures.
 */
function activeWavelength(design, opticNm) {
  const wavelength = assertWavelengthValue(design);
  return wavelength === undefined ? String(opticNm) : wavelength;
}

/**
 * The fields each budget entry point reads, for `design-fields.assertKnownFields`.
 *
 * A field this engine does not read is a near miss the caller meant to type - a singular `splitter`
 * removes 10.5 dB of splitter loss from a 1:8 ODN without a warning and still answers `200` - so the
 * two lists are kept next to the code that reads them and a test asserts every name is read here.
 */
const PON_DESIGN_FIELDS = ['direction', 'wavelength', 'olt', 'ont', 'spans', 'splices', 'spliceModel',
  'connectors', 'connectorModel', 'splitters', 'thirdParty', 'allowanceDb', 'marginDb', 'txDbm'];
const ACTIVE_DESIGN_FIELDS = ['direction', 'wavelength', 'headEnd', 'cpe', 'spans', 'splices', 'spliceModel',
  'connectors', 'connectorModel', 'splitters', 'thirdParty', 'allowanceDb', 'marginDb', 'txDbm'];
// `splitters` is listed because the active budget *does* meet the key - to refuse it (see
// `refuseActiveSplitters`). Leaving it out said the opposite: `computeOdn` charges whatever the list
// holds, so a design carrying one was priced on a 10.5 dB part the technology forbids, while the key
// itself was "unrelated" to a guard that only knows the names it is given. A singular `splitter` then
// suggested nothing and the default ran - the caller's splitter was neither charged nor mentioned.
// The **project** budget (`network.designForOnt` as the server calls it) is not handed a design: it
// builds the spans, splices and connectors from the plant it traced, and reads only these knobs off the
// request body. `ontId` is the server's own narrowing key, not a budget field, and is listed because a
// body carrying it is not a typo. Kept separate from the two design lists for the same reason they are
// separate from each other: a near miss is refused against the fields the reader really reads.
const PROJECT_BUDGET_FIELDS = ['ontId', 'direction', 'wavelength', 'spliceModel', 'connectorModel',
  'marginDb', 'allowanceDb', 'txDbm'];

/**
 * The fields an end of a design is read through - and the one a span entry is.
 *
 * The two blocks every budget is built from were the last readers with no near-miss guard, and the
 * slip was read as an absence: `{"olt":{"modle":"gpon-b-plus-8"}}` answered `design.olt.model is
 * required` - a model the caller did write, reported as one they did not - and a span whose
 * `lengthM` arrived as `lengthm` answered "a length sent as text is not a route nobody measured",
 * which names the symptom and guesses at the cause. The silent half is worse: a span carrying both
 * keys priced `lengthM` and dropped `lengthm` with no word, so the answer looked complete on a
 * figure the caller had written twice and meant once.
 *
 * Narrow on purpose, the rule `design-fields` documents: only a near miss of a name read here is a
 * refusal. A project span copied into a design keeps its `from`/`to`/`id`, and a caller's own
 * `note` is still not a typo.
 */
const END_FIELDS = ['model'];
const DESIGN_SPAN_FIELDS = ['cable', 'lengthM'];

/**
 * The keys a leased segment is measured through at the budget, and the two a caller may carry in from
 * a link request. A near miss of one is refused, for the reason `design-fields.ts` states: a key the
 * engine does not read is not a setting, and on a segment it is the worst kind - the lease silently
 * leaves the path it was written on.
 *
 * `leg` is deliberately **not** listed. A link scopes a lease to one leg of a circuit; a budget is one
 * ODN path, so the key has nothing to scope. Reading it as absent is what the budget used to do, which
 * told a caller their lease was on one leg when the whole path paid for it - so it is refused by name
 * below rather than ignored. `cost` and `reference` are listed because a segment lifted from a
 * `/api/design/link` body carries them and neither moves a budget.
 */
const THIRD_PARTY_FIELDS = ['provider', 'lengthM', 'lossDb', 'cost', 'reference'];

/**
 * The two keys a splice entry is read through - and a near miss of one is refused.
 *
 * The block guards stop at the top level of a design, and the splice list is one object below it:
 * `s.model || DEFAULT_SPLICE_MODEL` and `s.lossDb === undefined` meant a key this code cannot read
 * was not a setting the budget rejected - it was not a key at all, so the DEFAULT part was charged
 * and the answer looked complete. Measured on the 76 km GPON C+ design in
 * `test/budget-part-block-near-miss.test.js` (2 x 0.10 dB fusion splices unless the entry names one):
 *
 *   [{ model: 'mechanical' } x 2]          splice 0.30 dB each, ODN 27.82 dB, verdict ok
 *   [{ modle: 'mechanical' } x 2]          splice 0.10 dB each, ODN 27.42 dB - **0.40 dB optimistic**,
 *                                          and the sheet says `fusion` at both joints
 *   [{ model, lossd: 0.05 }]               the stated 0.05 dB vanishes and the part's 0.30 is charged
 *
 * The budget already refuses a near miss on the design, on a leased segment and, through
 * `LINK_OPTION_FIELDS`, on a link; a splice entry names a part that goes on the purchase order, so it
 * is refused here too rather than defaulted. The rule stays narrow: a caller's own `vendor`/`notes` on
 * an entry is still ignored.
 */
const SPLICE_ENTRY_FIELDS = ['model', 'lossDb'];

/**
 * The two keys a connector block is read through: how many, and which pair.
 *
 * `design.connectors` accepts a bare count or `{ count, model }`, and the object was read with value
 * guards only - the count was refused when it was not a whole number, and the model was read as
 * `connectorSpec.model || design.connectorModel || DEFAULT_CONNECTOR_MODEL`. So a misspelt `model`
 * did not fail: it fell through to the default sc-apc, a different part with a different loss.
 * Measured on the 76 km GPON C+ design with two low-loss connectors at 0.15 dB:
 *
 *   { count: 2, model: 'sc-apc-lowloss' }   0.30 dB pairs, ODN 27.72 dB, headroom 5.28 dB, verdict ok
 *   { count: 2, modle: 'sc-apc-lowloss' }   0.60 dB sc-apc, ODN 28.02 dB, headroom 4.98 dB, marginal
 *
 * The verdict moved from `ok` to `marginal` on a typo, the breakdown named `sc-apc`, and nothing in
 * the answer said the part had been replaced. The block has exactly two keys, so a near miss of one
 * is refused by name here the way the link's `optics` pair is (see `assertOpticPair` in
 * `engine/link.js`); metadata such as `vendor` still passes.
 */
const CONNECTOR_BLOCK_FIELDS = ['count', 'model'];

/**
 * The one key a splitter entry is read through - and the two settings it must not carry.
 *
 * The block guards stop at the top level of a design and read a splice entry's `model`/`lossDb` one
 * object down; a splitter entry had no such guard. Its loss and ratio are the part's datasheet
 * figures (`splitLossDb`, `excessLossDb`, `ratio`), which is why the entry reads only `model`, but a
 * caller who has just written `lossDb` on a splice entry - where it *is* honoured - reasonably
 * writes it here too, and the key was dropped without a word. Measured on this engine, GPON C+ over
 * 1 km of G.652.D 12F at 1490 nm (fibre 0.22 dB + plc-1x8-sca 10.50 dB = ODN 10.72 dB):
 *
 *   [{ model: 'plc-1x8-sca', lossDb: 1 }]   answered ODN 10.72, the part's 10.50 dB, no warning -
 *                                           the caller's 1 dB was in neither the loss nor the plan
 *   [{ model: 'plc-1x8-sca', ratio: 64 }]   answered cascade 8, the 1:8 part's loss and price -
 *                                           a caller who meant a 1:64 chip bought a 1:8
 *   [{ modle: 'plc-1x8-sca' }]              answered `model is required`, where the same typo in a
 *                                           `splices[]` entry is refused with `did you mean "model"?`
 *
 * So the entry is held to both halves of the rule its neighbours keep: a near miss of the one key it
 * reads is refused, and a key that would have been a setting is refused by name. A caller's own
 * bookkeeping (`note`, `vendor`) still passes, because it is not a figure the budget could honour.
 */
const SPLITTER_ENTRY_FIELDS = ['model'];

/** The settings a splitter entry must not carry, case-folded: the part owns both figures. */
const SPLITTER_ENTRY_SETTINGS = { lossdb: 'loss', loss: 'loss', ratio: 'ratio', ratios: 'ratio' };

function isNum(v) { return typeof v === 'number' && isFinite(v); }
/**
 * A figure rounded to the places it is reported at - or, when scaling it for that rounding would
 * overflow the double, the figure as it arrived.
 *
 * `1e308 * 1000` is Infinity, and `JSON.stringify` writes Infinity as `null`: measured on main,
 * `{"allowanceDb": 1e308}` answered `totalLossDb: null, rxPowerDbm: null, headroomDb: null` beside
 * `verdict: "fail"` - a budget with every figure missing. Every value here arrives finite, so a
 * finite value is what the answer carries; a sum that really overflows is refused where it is
 * summed (`priceable`), never quoted as null. `engine/length.js` carries the same guard for the same
 * measured defect (a 1e308 m route answered `routeM: null`).
 */
function round(n, places) {
  const f = Math.pow(10, places === undefined ? 2 : places);
  const scaled = n * f;
  if (!isFinite(scaled)) return n;
  return Math.round(scaled) / f;
}

/**
 * A figure the answer has to be able to print, or a refusal naming what could not be.
 *
 * Finite terms still sum to Infinity (two 1e308 m spans), and a launch minus a total can leave the
 * range a double holds the other way. JSON writes either as `null`, which on this surface is a
 * missing figure - the one silence the model refuses - rather than the verdict it looks like. The
 * refusal carries the term and the figure it computed, so the caller can find the input that did it.
 */
function priceable(value, what) {
  if (isFinite(value)) return value;
  throw new TypeError(what + ' is beyond what this budget can price: it computes to ' + value +
    ', and a budget that cannot print a figure is refused, not answered with null');
}

/**
 * A part figure a verdict is computed from, or a refusal by part and field.
 *
 * Every comparison in this file is `<` or `>`, and both are false against `NaN` - so a figure a part
 * does not publish was not "unknown", it was a verdict that quietly stopped being computed:
 *
 *   a transceiver with no `reachM`   `Math.min(undefined, 10000)` is `NaN`, `pathLengthM > NaN` is
 *                                    false, and a 25 km route on a 10 km optic answered `verdict: "ok"`
 *                                    with `reachM: null` on the wire and no reason at all;
 *   an optic with no sensitivity     `headroomDb` is `NaN`, `NaN < marginDb` is false, and a receiver
 *                                    nobody stated a sensitivity for passed the headroom test;
 *   an OLT with no `budgetDb`        `classHeadroomDb` is `NaN`, and the class verdict it exists for
 *                                    was never applied.
 *
 * A part file is user work - adding a part is dropping `parts/<kind>/<model>.json`, and
 * `createRegistry` loads a spec that failed validation (the server prints the problems and keeps
 * serving) - so the budget is the last place the figure can be refused, the rule `cableAttenuation`
 * keeps for a cable with no attenuation at the wavelength asked for and `splitterLoss` for a splitter
 * with no excess loss. SPEC section 8: a missing figure stays missing - never zero, and never "no
 * limit".
 */
function requireFigure(part, kind, field, consequence) {
  const value = part[field];
  if (isNum(value)) return value;
  throw new Error(kind + ' "' + part.model + '" publishes no ' + field + ' - ' + consequence +
    ', and a missing figure is refused rather than read as a limit the part never published (a NaN ' +
    'comparison is false, so the verdict would simply stop being computed): add "' + field +
    '" to parts/' + kind + '/' + part.model + '.json (node scripts/audit-parts.js names the parts ' +
    'that do not validate)');
}

function cableAttenuation(cable, wavelength) {
  const problem = attenuationProblem(cable, wavelength);
  if (problem) throw new Error(problem);
  return cable.attenuationDbPerKm[String(wavelength)];
}

/**
 * Why this cable cannot be priced at this window, or `null` when it can.
 *
 * The sentence `cableAttenuation` throws, on its own, so the plant gate can ask the same question the
 * budget asks and answer it in the same words (`network.validate`, gh#1023). A gate that re-typed the
 * rule is how the two surfaces came to disagree in the first place: a 1550 nm-only cable on a 1490 nm
 * plant validated clean and only `/budget` refused it.
 */
function attenuationProblem(cable, wavelength) {
  const wl = String(wavelength);
  const att = cable.attenuationDbPerKm || {};
  if (isNum(att[wl])) return null;
  const known = Object.keys(att).sort();
  return 'cable "' + cable.model + '" publishes no attenuation at ' + wl + ' nm' +
    (known.length ? ' (it publishes ' + known.join(', ') + ' nm)' : '') +
    ' - refusing to assume a fibre loss';
}

/**
 * The insertion loss a splitter part charges: its split plus its excess loss.
 *
 * Both are the part's figures, and the rule is SPEC §8's: a missing figure stays missing. The excess
 * used to be read as 0 dB, so a `parts/splitter/*.json` that omitted `excessLossDb` was priced at the
 * ideal split alone - a 1:8 cassette charged 9.03 dB instead of 10.50, 1.47 dB the budget invented
 * for a part that never stated it, on the very figure the class verdict is decided by.
 * `parts.validateSpec` refuses such a file, but `createRegistry` still loads it - the server prints
 * the catalogue problems and keeps serving - so the budget is the last place the figure can be
 * refused, exactly as `cableAttenuation` refuses a cable that publishes no attenuation.
 *
 * The ideal split is different: `10*log10(ratio)` is arithmetic, not a datasheet claim, so a part
 * that states only its excess is priced at the ideal split plus that excess. A part that states
 * neither - no `splitLossDb` and no usable `ratio` - has nothing to price and is refused by the
 * fields it is missing.
 */
function splitterLoss(part) {
  const model = String(part.model);
  let split;
  if (isNum(part.splitLossDb)) {
    split = part.splitLossDb;
  } else if (isNum(part.ratio) && part.ratio > 1) {
    split = round(10 * Math.log10(part.ratio), 2);
  } else {
    throw new Error('splitter "' + model + '" publishes no split loss and no usable ratio (' +
      showValue(part.ratio) + ') - the ideal split is 10*log10(ratio) and the part states neither, ' +
      'so there is nothing to price: give it "splitLossDb" or a "ratio" in parts/splitter/' + model + '.json');
  }
  if (!isNum(part.excessLossDb)) {
    throw new Error('splitter "' + model + '" publishes no excess loss - a splitter charges its ' +
      'split plus its excess, and the excess is a datasheet figure, so the budget refuses to assume ' +
      '0 dB: add "excessLossDb" to parts/splitter/' + model + '.json (node scripts/audit-parts.js ' +
      'names the parts that do not validate)');
  }
  return round(split + part.excessLossDb, 3);
}

function lossPart(registry, kind, model, fallbackModel) {
  const chosen = model || (registry.has(kind, fallbackModel) ? fallbackModel : null);
  if (!chosen) {
    const known = registry.all(kind).map(function (p) { return p.model; });
    throw new Error('a ' + kind + ' model is required' + (known.length ? ' - known: ' + known.join(', ') : ''));
  }
  return registry.get(kind, chosen);
}

/**
 * The loss a connector or splice part publishes, as a figure this budget can charge.
 *
 * `part.lossDb` was read straight into the ODN, and a part file is user work: adding a part is
 * dropping `parts/<kind>/<model>.json`, and `createRegistry` loads a spec that failed validation -
 * the server prints the catalogue problems and keeps serving, so the budget is the last place a bad
 * figure can be refused. Three of them reached the sum:
 *
 *   lossDb missing    `undefined * 2` is NaN, and `priceable` answered "the connector loss on this
 *                     path is beyond what this budget can price: it computes to NaN" - a sentence
 *                     about an overflow for a datasheet figure nobody wrote, naming neither the
 *                     model nor the file to fix.
 *   lossDb: -0.3      charged as written. On a 1 km PON (G.652.D, 2 splices, 2 connectors) the ODN
 *                     was 1.02 dB with `sc-apc` and **-0.18 dB** with the same part at -0.3: two
 *                     negative connectors *removed* 0.6 dB from a link that only loses light, and
 *                     verdict was computed on the figure.
 *   lossDb: "0.3"     multiplied as a string, so text was silently read as the number it looks like
 *                     - the quotes every other refusal in this engine quotes back.
 *
 * A loss below zero is gain, not a smaller loss, so both shapes are refused by model and by file,
 * exactly as `splitterLoss` refuses an excess it does not have. The upper end is the catalogue's
 * (`lossDb` is [0, 1] dB in `parts.validateSpec`) and is deliberately not repeated here: a second
 * copy of one bound is the drift gh#157 warns about, and a figure above it still *loses* light.
 */
function publishedLoss(part, kind) {
  const model = String(part.model);
  const value = part.lossDb;
  if (!isNum(value)) {
    throw new Error(kind + ' "' + model + '" publishes no loss this budget can charge (lossDb is ' +
      showValue(value) + ') - the loss of a ' + kind + ' is a datasheet figure, so it is refused ' +
      'rather than assumed: add "lossDb" (dB) to parts/' + kind + '/' + model + '.json ' +
      '(node scripts/audit-parts.js names the parts that do not validate)');
  }
  if (value < 0) {
    throw new Error(kind + ' "' + model + '" publishes a negative loss (' + value + ' dB) - a ' +
      kind + ' cannot return light, so a figure below zero is gain, not a smaller loss; correct ' +
      '"lossDb" in parts/' + kind + '/' + model + '.json');
  }
  return value;
}

/**
 * A part model the design *names*, read instead of defaulted.
 *
 * `design.spliceModel` and `design.connectorModel` were read through `model || DEFAULT_*`, and `''`,
 * `0` and `false` are all falsy - so an empty form cell, and a `{ count, model }` block whose model
 * arrived empty, silently became `fusion` or `sc-apc`. The caller named a part and the plan priced a
 * different one. Measured on this engine (GPON B+, 10 km of 12 F at 1490 nm, 10 splices, 2 connectors):
 *
 *   spliceModel absent / '' / 0   fusion   10 x 0.10 dB   ODN 3.80 dB
 *   spliceModel 'mechanical'      mechanical 10 x 0.30 dB ODN 5.80 dB
 *
 * Two decibels of ODN loss silently removed - enough to move a design across the class verdict - on a
 * request that did carry the field. `engine/link.js` has read both names through `partModelOption`
 * since the link budget shipped and refuses a present value that is not a model; this is the budget
 * entry point applying the same rule to the same two knobs.
 *
 * Absent (`undefined`/`null`) is still the documented default: the caller who omits the knob is not
 * wrong, and `lossPart` supplies `fusion`/`sc-apc`. The check is made only where the name reaches the
 * plan - a priced part, or a splice entry, whose model is what the schedule prints beside the joint -
 * so a design with no splices or no connectors is not refused for an empty name it never uses. A name
 * outside the catalogue keeps its existing refusal, which lists the models that exist.
 */
function namedModel(value, where) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value === '') {
    throw new TypeError(where + ' must name a part model and got ' + showValue(value) + ' - a value ' +
      'this budget cannot read is refused rather than replaced by the default part, which would price ' +
      'a splice or connector the caller did not name and charge its loss to the ODN');
  }
  return value;
}

/**
 * A value as it arrived, for a refusal sentence: JSON where JSON can say it, `String` otherwise.
 *
 * `JSON.stringify(NaN)` is `"null"` and the value is only ever shown after a number check has failed,
 * so the text is the caller's own body rather than a re-description of it.
 */
function showValue(value) {
  // `JSON.stringify(NaN)` is `"null"`, and NaN reaches `wholeCount` as "not a number" - the sentence
  // must say NaN rather than null, so a non-finite number is printed as itself.
  if (typeof value === 'number' && !isFinite(value)) return String(value);
  const text = JSON.stringify(value);
  return text === undefined ? String(value) : text;
}

/**
 * A count of lossy plant, read strictly instead of as zero.
 *
 * `splices: -3`, `connectors: "6"` and `connectors: { count: -6 }` all used to reach
 * `isNum(x) && x > 0`, fail it, and be read as *no* splices or connectors: a key the engine reads,
 * with a value it silently deleted from the ODN loss. Measured on this engine with a GPON B+ design of
 * 22.7 km of G.652.D at 1:64, 10 splices and 6 connectors (ODN 28.294 dB, 0.29 dB over the 28 dB
 * class, verdict `fail`): `connectors: -6`, `connectors: "6"` and `connectors: { count: -6 }` each
 * answered `ok` at ODN 26.494 dB, because 1.80 dB of plant disappeared from a plan the caller asked
 * for it in.
 *
 * Refused rather than defaulted, the same call `assertNumberField` makes for a negative `marginDb`
 * (#146): the request is what is wrong, and every one of these readings moves the answer in the
 * optimistic direction. An *absent* field is still zero plant - that is a documented default, and the
 * result's own totals say so - a present value the budget cannot read is not.
 */
function wholeCount(value, field) {
  if (value === undefined) return 0;
  if (!isNum(value) || !Number.isInteger(value) || value < 0) {
    throw new TypeError(field + ' must be a whole number at or above 0 and got ' + showValue(value) +
      ' - a count the budget cannot read is refused rather than read as zero, which would delete the ' +
      'loss it names from the ODN');
  }
  return value;
}

/** The connector count, in either documented form: a number, or `{ model, count }`. */
function connectorCountOf(input) {
  if (input === undefined) return 0;
  if (input !== null && typeof input === 'object' && !Array.isArray(input)) {
    // Before the count is read, because a typo is the cause and "connectors.count is required" would
    // be the symptom: a caller who sent `modle` named a part, just not one this block reads.
    designFields.assertKnownFields(input, CONNECTOR_BLOCK_FIELDS, 'design.connectors', {
      noun: 'key',
      consequence: 'A connector block the budget cannot read keeps the default part ' +
        DEFAULT_CONNECTOR_MODEL + ', so the loss, the breakdown line and the purchase order describe ' +
        'a connector the caller did not name - a near miss is refused rather than replaced.'
    });
    if (input.count === undefined) {
      throw new TypeError('design.connectors names a model without a count and got ' + showValue(input) +
        ' - a connector model on its own is no connectors, so give { model, count }');
    }
    return wholeCount(input.count, 'design.connectors.count');
  }
  return wholeCount(input, 'design.connectors');
}

/**
 * A design's list of plant - its spans, its splitters - or a refusal naming the value it got.
 *
 * `design.spans || []` read a present-but-unusable list as an empty one: `null`, `0`, `false` and
 * `''` are all falsy, so they became "no cable" and the ODN loss the verdict is computed on came out
 * lower than the plant the caller named. Measured on the baseline design in
 * `test/budget-odn-counts.test.js` with `spans: null`: 0 m of fibre, ODN 23.3 dB and `verdict: ok`,
 * where the plant it names is `fail` - 0.294 dB outside the GPON B+ class budget. A verdict computed
 * on a cable that was dropped is worse than a refusal. `{}` and `"x"` were already refused; every
 * present value is refused the same way now, and an absent key stays the empty plant it describes.
 */
function listField(design, name, what) {
  const value = design[name];
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new TypeError('design.' + name + ' must be an array of ' + what + 's and got ' +
      showValue(value) + ' - a list the budget cannot read is refused rather than read as no ' + what +
      ', which would delete the loss it names from the ODN');
  }
  return value;
}

/**
 * A splice entry's own `lossDb`, when it states one instead of taking the model's rated loss.
 *
 * `lossDb: -5` used to be used as-is, so a splice list could *gain* 5 dB, and `lossDb: "0.1"` fell back
 * to the model default without a word - two ways for the number the caller wrote not to be the number
 * in the plan.
 */
function spliceEntryLossDb(value, where) {
  if (!isNum(value) || value < 0) {
    throw new TypeError(where + ' must be a non-negative number of dB and got ' + showValue(value) +
      ' - a splice entry states its loss where it is not the model default, and a value the budget ' +
      'cannot read would silently become that default');
  }
  return value;
}

/**
 * The passive side of any link: fibre, splices, connectors, splitters.
 *
 * Shared so the PON path and the active path charge exactly the same losses for the same plant.
 * Returns the individual sums as well as the total, because a report that cannot show its parts is
 * not reviewable.
 */
function computeOdn(design, wavelength, registry) {
  const breakdown = [];

  // --- fibre ---------------------------------------------------------------------
  const spans = listField(design, 'spans', 'span');
  let fibreDb = 0;
  let fibreLengthM = 0;
  spans.forEach(function (span, i) {
    const where = 'design.spans[' + i + ']';
    // A list entry that is not an object was answered "cable is required" - a field of a span the
    // caller never sent - so `null` and `"x"` read as a cable that went missing rather than as the
    // entries they are. The value that arrived, as `listField` and `spliceEntryLossDb` already do.
    if (span === null || typeof span !== 'object' || Array.isArray(span)) {
      throw new TypeError(where + ' must be a span object with a cable and a measured length, and got ' +
        showValue(span) + ' - a list entry the budget cannot read is refused rather than priced as 0 m, ' +
        'which would delete the loss it names from the ODN');
    }
    // One element of the path, read once: a count of 2 on a span is two runs, and pricing one was
    // the silent half of gh#943 (designFields.assertSingleEntry).
    designFields.assertSingleEntry(span, where);
    // Before the two figures are read, for the same reason the design's own fields are: `lengthm`
    // beside `lengthM` priced one and dropped the other without a word.
    designFields.assertKnownFields(span, DESIGN_SPAN_FIELDS, where, {
      noun: 'field',
      consequence: 'A budget span is a cable model and a measured length, and both are read by those ' +
        'names, so a near miss is refused rather than priced as a cable that went missing or a span ' +
        'of no length - either changes the ODN without saying so.'
    });
    if (!span.cable) throw new TypeError(where + '.cable is required');
    // A key that is not there is the field the caller owes, not a value that arrived:
    // `got undefined` and `a length sent as text` described a length nobody sent, and `null` is how
    // an unset field travels. The neighbouring `cable is required` and `project.apply`'s add-span read
    // an absent length the same way, so the reason names the missing field instead of guessing at it.
    if (span.lengthM === undefined || span.lengthM === null) {
      throw new TypeError(where + '.lengthM is required - the measured span length in metres, which ' +
        'the budget charges as fibre');
    }
    // gh#517's rule on the endpoint that still speaks in `design.spans[0]`: `"100"` (a JSON form
    // field that arrived as text) and `-5` (a sign slip) used to answer one sentence with no figure
    // in it, so a caller could not tell which they had typed. The validator, the BOM and the printed
    // plan all quote the value now; this was the last reader that did not.
    if (!isNum(span.lengthM) || span.lengthM < 0) {
      throw new TypeError(where + '.lengthM must be a non-negative number of metres and got ' +
        showValue(span.lengthM) + ' - a length sent as text is not a route nobody measured, and a ' +
        'negative length is not a short one');
    }
    const cable = registry.get('cable', span.cable);
    const dbPerKm = cableAttenuation(cable, wavelength);
    const db = dbPerKm * (span.lengthM / 1000);
    fibreDb += db;
    fibreLengthM += span.lengthM;
    breakdown.push({
      kind: 'fibre',
      label: cable.model + ' ' + Math.round(span.lengthM) + ' m @ ' + wavelength + ' nm (' + dbPerKm + ' dB/km)',
      db: round(db, 3)
    });
  });

  // --- splices -------------------------------------------------------------------
  // Both forms are read strictly: a count the budget cannot use is refused by name (`wholeCount`),
  // never rounded, floored or dropped to zero.
  let spliceLossDb = 0;
  const spliceInput = design.splices === undefined ? 0 : design.splices;
  if (Array.isArray(spliceInput)) {
    spliceInput.forEach(function (s, i) {
      const where = 'design.splices[' + i + ']';
      if (!s || typeof s !== 'object' || Array.isArray(s)) {
        throw new TypeError(where + ' must be an object naming a splice model or its loss, and got ' + showValue(s));
      }
      // A count on a splice entry is two joints the answer would have charged one of (gh#943).
      designFields.assertSingleEntry(s, where);
      // Same rule one object down: `modle` used to leave the entry with no model, which is the
      // default fusion splice - 0.20 dB per joint optimistic on two mechanical joints, with the
      // sheet printing `fusion` at both. See `SPLICE_ENTRY_FIELDS`.
      designFields.assertKnownFields(s, SPLICE_ENTRY_FIELDS, where, {
        noun: 'key',
        consequence: 'A splice entry the budget cannot read keeps the default part ' +
          DEFAULT_SPLICE_MODEL + ', so the loss in the plan is not the loss the entry names - a near ' +
          'miss is refused rather than replaced.'
      });
      const model = namedModel(s.model, where + '.model') || DEFAULT_SPLICE_MODEL;
      const part = s.lossDb === undefined ? lossPart(registry, 'splice', model, DEFAULT_SPLICE_MODEL) : null;
      const db = part ? publishedLoss(part, 'splice') : spliceEntryLossDb(s.lossDb, where + '.lossDb');
      spliceLossDb += db;
      breakdown.push({ kind: 'splice', label: 'splice ' + (i + 1) + ' (' + model + ')', db: round(db, 3) });
    });
  } else {
    const spliceCount = wholeCount(spliceInput, 'design.splices');
    if (spliceCount > 0) {
      const part = lossPart(registry, 'splice',
        namedModel(design.spliceModel, 'design.spliceModel'), DEFAULT_SPLICE_MODEL);
      spliceLossDb = publishedLoss(part, 'splice') * spliceCount;
      breakdown.push({ kind: 'splice', label: spliceCount + ' x ' + part.model + ' splice', db: round(spliceLossDb, 3) });
    }
  }

  // --- connectors ----------------------------------------------------------------
  let connectorLossDb = 0;
  const connectorInput = design.connectors === undefined ? 0 : design.connectors;
  const connectorSpec = connectorInput !== null && typeof connectorInput === 'object' && !Array.isArray(connectorInput)
    ? connectorInput
    : null;
  const connectorCount = connectorCountOf(connectorInput);
  if (connectorCount > 0) {
    // Named models are read, not defaulted - see `namedModel`. A block whose `model` is empty no
    // longer falls through to the design's knob or to sc-apc: it names no part, so it is refused.
    const blockModel = connectorSpec ? namedModel(connectorSpec.model, 'design.connectors.model') : null;
    const connectorModel = blockModel ||
      namedModel(design.connectorModel, 'design.connectorModel') || DEFAULT_CONNECTOR_MODEL;
    const part = lossPart(registry, 'connector', connectorModel, DEFAULT_CONNECTOR_MODEL);
    connectorLossDb = publishedLoss(part, 'connector') * connectorCount;
    breakdown.push({ kind: 'connector', label: connectorCount + ' x ' + part.model + ' connector', db: round(connectorLossDb, 3) });
  }

  // --- splitters -----------------------------------------------------------------
  let splitterLossDb = 0;
  let cascadeRatio = 1;
  const splitters = listField(design, 'splitters', 'splitter');
  splitters.forEach(function (s, i) {
    const where = 'design.splitters[' + i + ']';
    if (!s || typeof s !== 'object' || Array.isArray(s)) {
      throw new TypeError(where + ' must be an object naming a splitter model, and got ' + showValue(s));
    }
    // A count of 2 here answered the one-splitter ODN and 1:64 - 20.50 dB and a second x64
    // missing from a 1:4096 path (gh#943).
    designFields.assertSingleEntry(s, where);
    // One object below the design guard, the same rule `splices[]` and `connectors` keep: a near miss
    // of `model` is a key the budget never reads, and the default part would be priced instead.
    designFields.assertKnownFields(s, SPLITTER_ENTRY_FIELDS, where, {
      noun: 'field',
      consequence: 'A splitter entry names the part it is, and the part supplies the split loss and ' +
        'the ratio, so a near miss is refused rather than left to price a chip the entry did not name.'
    });
    if (!s.model) throw new TypeError(where + '.model is required');
    const part = registry.get('splitter', s.model);
    const db = splitterLoss(part);
    // A figure echoed on the entry is the part's own or it is a different part. An agreeing value is
    // accepted the way `cableToBuy` accepts a re-sent answer (it changes nothing, and a caller who
    // lifts a splitter out of a report carries its ratio); a disagreeing one is refused by both
    // figures, because the budget would price the model and say nothing - a 1:64 site billed as 1:8.
    for (const key of Object.keys(s)) {
      const setting = SPLITTER_ENTRY_SETTINGS[key.toLowerCase()];
      if (!setting) continue;
      const value = s[key];
      if (setting === 'ratio') {
        if (value === part.ratio) continue;
        throw new TypeError(where + ' carries "' + key + '" ' + showValue(value) + ', but ' + part.model +
          ' is 1:' + part.ratio + ' - a splitter entry names the part, and the ratio the part publishes is what ' +
          'the budget cascades and the splice sheet numbers. A disagreeing ratio would be ignored and ' +
          'the model priced instead, so it is refused rather than dropped: a splitter with a different ' +
          'ratio is a different model');
      }
      if (value === db) continue;
      throw new TypeError(where + ' carries "' + key + '" ' + showValue(value) + ' dB, but ' + part.model +
        ' charges ' + db + ' dB - a splitter entry names the part, and the split and excess loss the part publishes ' +
        'loss are what the budget charges. A disagreeing loss would be ignored and the part priced ' +
        'instead, so it is refused rather than dropped: a splitter with a different loss is a different model');
    }
    // The ratio is not only the label: the cascade every limit is checked against is the product of
    // these, so a part that states its loss and not its ratio would make the cascade `NaN` and the
    // OLT's split limit a comparison that is never true.
    const ratio = requireFigure(part, 'splitter', 'ratio',
      'the splitter cascade and the OLT split limit are computed from it');
    splitterLossDb += db;
    cascadeRatio *= ratio;
    breakdown.push({ kind: 'splitter', label: 'splitter ' + (i + 1) + ' 1:' + ratio + ' ' + part.model, db: round(db, 3) });
  });

  // --- third-party (leased) segments ---------------------------------------------
  // A leased span is real fibre with a stated length and a stated loss, owned by somebody else. It is
  // charged to the budget and counted in the path length, and it is not a cable span: nobody buys
  // cable for a duct they rent. Every field is required - an unknown loss is refused, never zero.
  let thirdPartyLossDb = 0;
  let thirdPartyLengthM = 0;
  const thirdPartyInput = design.thirdParty === undefined ? [] : design.thirdParty;
  if (!Array.isArray(thirdPartyInput)) throw new TypeError('design.thirdParty must be an array of leased segments');
  thirdPartyInput.forEach(function (segment, i) {
    const where = 'design.thirdParty[' + i + ']';
    if (!segment || typeof segment !== 'object') throw new TypeError(where + ' must be an object');
    // Two leases are two entries; a count on one is a lease that leaves the path (gh#943).
    designFields.assertSingleEntry(segment, 'the leased segment ' + where);
    // Before the values are read: a key this engine cannot read is the cause, and "lengthM must be a
    // non-negative number" is only the symptom of one the caller never spelled. A caller's own
    // bookkeeping key still passes - only a near miss of a field the segment is read through is a
    // refusal.
    designFields.assertKnownFields(segment, THIRD_PARTY_FIELDS, 'the leased segment ' + where, {
      noun: 'field',
      consequence: 'A key the budget does not read is not a setting: a misspelt length or loss is a ' +
        'segment it cannot read, so the lease is missing from the path it was written on.'
    });
    // A budget is one ODN path, so there are no legs here to scope and `leg`/`legs` are refused with
    // the reason instead of being answered as if absent - the caller who sent one believes the lease
    // is on a single leg, and on this surface the whole path pays for it.
    if (segment.leg !== undefined || segment.legs !== undefined) {
      const key = segment.leg !== undefined ? 'leg' : 'legs';
      throw new TypeError(where + ' carries "' + key + '" - a budget is one ODN path, not a circuit ' +
        'with legs, so a leased segment is charged to the whole path and a leg scope cannot be read. ' +
        'Drop the key; the link design is where a segment is scoped to a leg.');
    }
    if (!segment.provider) throw new TypeError(where + '.provider is required - a leased segment names who owns it');
    if (!isNum(segment.lengthM) || segment.lengthM < 0) {
      throw new TypeError(where + '.lengthM must be a non-negative number (the stated length of the leased segment)');
    }
    if (!isNum(segment.lossDb) || segment.lossDb < 0) {
      throw new TypeError(where + '.lossDb must be a non-negative number - a leased segment states its loss, it is never assumed to be zero');
    }
    thirdPartyLossDb += segment.lossDb;
    thirdPartyLengthM += segment.lengthM;
    breakdown.push({
      kind: 'third-party',
      label: 'leased ' + segment.provider + ' ' + Math.round(segment.lengthM) + ' m (' + segment.lossDb + ' dB)',
      db: round(segment.lossDb, 3)
    });
  });

  // The terms are finite; their sum need not be. Two 1e308 m spans each charge a finite loss and the
  // fibre total is Infinity, which the answer would carry as `null` - the silence `priceable` exists
  // to refuse. The piece that ran away is named, not the sum it landed in.
  priceable(fibreDb, 'the fibre loss on this path');
  priceable(spliceLossDb, 'the splice loss on this path');
  priceable(connectorLossDb, 'the connector loss on this path');
  priceable(splitterLossDb, 'the splitter loss on this path');
  priceable(thirdPartyLossDb, 'the leased-segment loss on this path');
  // The length the lease adds, not only the loss it charges. It was the one summed term without the
  // guard: two segments that each state a finite 1e308 m summed to Infinity, and `leasedLengthM` was
  // written as null on the wire - the silence `priceable` exists to refuse. The sum is the budget's,
  // so the budget names it, exactly as it does for the leased loss beside it.
  priceable(thirdPartyLengthM, 'the leased length on this path');
  priceable(fibreLengthM, 'the path length');

  return {
    fibreDb: fibreDb,
    fibreLengthM: fibreLengthM,
    spliceLossDb: spliceLossDb,
    connectorLossDb: connectorLossDb,
    splitterLossDb: splitterLossDb,
    thirdPartyLossDb: round(thirdPartyLossDb, 3),
    thirdPartyLengthM: round(thirdPartyLengthM, 2),
    cascadeRatio: cascadeRatio,
    breakdown: breakdown,
    warnings: [],
    spanCount: spans.length
  };
}

function verdictFor(headroomDb, marginDb, classHeadroomDb, reasons) {
  if (reasons.length) return 'fail';
  if (headroomDb < marginDb + 2 || classHeadroomDb < 1) return 'marginal';
  return 'ok';
}

/**
 * Why a budget is `marginal`, in the engine's own words.
 *
 * `marginal` is a verdict this engine invented because a design inside 2 dB of its margin - or with
 * under 1 dB of class budget left - is not a clean sign-off, it is a decision somebody has to make
 * (`docs/SPEC.md` §4, `test/budget-optics.test.js`). But the verdict carried no sentence: `reasons` is
 * empty by definition (a reason means `fail`) and `warnings` is the launch-window list, so every caller
 * that wanted to say *why* rebuilt the same subtraction by hand - the printed plan (#138) built one,
 * and the auto-design report built none at all and called the candidate clean.
 *
 * The clause names the figure that is tight, and only that figure:
 *
 *   headroom-tight  headroom 4.56 dB is only 1.56 dB above the 3 dB design margin (sensitivity -30 dBm)
 *   class-tight     only 0.62 dB of the GPON B+ budget of 28 dB is left
 *
 * Both when both are tight. `null` for `ok` and for `fail`: a failing budget has `reasons`, which name
 * the fault and the fix, and a healthy one has nothing to explain. A marginal verdict that reached here
 * with neither figure tight would mean `verdictFor` and this function disagree, so it says the general
 * case rather than going silent.
 *
 * figures: { headroomDb, marginDb, classHeadroomDb, sensitivityDbm, budgetLabel }
 */
function marginalReasonFor(figures) {
  const clauses = [];
  // `headroomDb - marginDb` is the slack the marginal band is measured in; rounding to 2 places so the
  // sentence prints the number the same way the rest of the budget does.
  const slackDb = round(figures.headroomDb - figures.marginDb, 2);
  if (slackDb < 2) {
    clauses.push('headroom ' + figures.headroomDb + ' dB is only ' + slackDb + ' dB above the ' +
      figures.marginDb + ' dB design margin (sensitivity ' + figures.sensitivityDbm + ' dBm)');
  }
  if (figures.classHeadroomDb < 1) {
    clauses.push('only ' + figures.classHeadroomDb + ' dB of the ' + figures.budgetLabel + ' is left');
  }
  if (!clauses.length) {
    return 'the design passes with under 2 dB above the ' + figures.marginDb +
      ' dB margin or under 1 dB of its budget left - a decision to make, not a clean sign-off';
  }
  return clauses.join(', and ');
}

/**
 * The limit a pad is bounded by, in the words of the technology that set it.
 *
 * A PON has a G.984 class, and "the class budget" is the right name there. A site-to-site link has
 * no class: its bound is the pair's own loss budget (the launching optic's minimum power minus the
 * receiving optic's sensitivity), which the marginal verdict on the same figures already names as
 * "the 21 dB this optic pair can afford". The band warning and the overload clause are shared by
 * both paths, so they take the phrase; the default keeps the PON wording, which is what every
 * earlier caller meant.
 */
function budgetPhrase(label) {
  return label || "the class budget";
}

/** The same phrase for a link, in the words `pointToPoint`'s marginal verdict already uses. */
function linkBudgetPhrase(budgetDb) {
  return "the " + budgetDb + " dB this optic pair can afford";
}

/**
 * The three numbers a pad is bought on, from the power the receiver sees at its strongest launch.
 *
 * Overload is the one failure more power cannot fix: a long-reach optic on a short duct run receives
 * more than its own receiver tolerates, and the remedy is an inline attenuator. Naming the fault
 * without naming the fix leaves the planner to work the pad out by hand, which is the subtract-and-
 * buy arithmetic the engine exists to do. Three numbers and a verdict, because each answers a
 * different question:
 *
 *   overDb    how far the receiver is above its overload point - the loss that has to be added
 *   padDb     the smallest whole-dB pad that gets there (pads are sold in 1 dB steps, so 1.05 dB of
 *             overload needs a 2 dB pad, and a pad is never a fractional thing you can buy)
 *   maxPadDb  the most pad that still leaves `marginDb` of headroom and the class budget intact -
 *             a pad is ODN loss, so it spends the same budget the route spends
 *
 * `fits` is false when the design is contradictory: too loud *and* too tight, so no pad satisfies both
 * and the answer is a shorter reach optic or a different split, not a number.
 *
 * **The pad is sized for the strongest launch, not the weakest.** A pad is fitted once and the optic
 * that lands in the chassis can sit anywhere in its own `txPowerDbmMin..txPowerDbmMax` window - a
 * C+ OLT line card may paint +3 or +7 dBm, and the head-end optic a -4.7 or a +4. A pad computed from
 * the minimum launch is therefore sized for the one case that cannot hurt the receiver, and leaves it
 * above its overload point whenever the module runs hot: 4 dB short on every OLT in the catalogue,
 * whose launch windows are 3-4 dB wide. The number a crew buys must cover the worst case, so `overDb`
 * and `padDb` are taken at `rxPowerMaxDbm` (the receiver's power at the transmitter's maximum launch,
 * or at a requested `txDbm` when one is given) and `atTxDbm` says which launch the pad is sized for.
 */
function padSizing(rxPowerMaxDbm, txDbmMax, rxSpec, headroomDb, marginDb, classHeadroomDb) {
  const overDb = round(rxPowerMaxDbm - rxSpec.overload, 2);
  const padDb = Math.ceil(overDb);
  // Floor as well as min: the pad itself is a whole number of dB, so a 14.6 dB allowance funds 14 dB.
  // The margin bound is the headroom at the *minimum* launch - the tight side - so a pad that clears
  // it leaves the margin intact at every launch.
  const maxPadDb = Math.floor(round(Math.min(classHeadroomDb, headroomDb - marginDb), 2));
  return {
    overDb: overDb,
    padDb: padDb,
    maxPadDb: maxPadDb,
    atTxDbm: round(txDbmMax, 2),
    fits: maxPadDb >= padDb
  };
}

/**
 * The pad a too-loud link has to carry, or null.
 *
 * Returns null when the receiver is at or below its overload point at the minimum launch - a healthy
 * link needs no pad, and reporting "0 dB" would be a plate somebody orders.
 *
 * Which end is *too loud* is still judged at the minimum launch: that is the worst-case loss budget
 * the class verdict is built on, and a link that is inside its overload point there can always be
 * brought to full launch by the pad this returns. A link that is inside the point there and over it
 * at the ceiling gets no pad from here and a warning instead - see `launchWindowWarning`.
 */
function attenuatorFor(rxPowerDbm, rxPowerMaxDbm, txDbmMax, rxSpec, headroomDb, marginDb, classHeadroomDb) {
  if (!(rxPowerDbm > rxSpec.overload)) return null;
  return padSizing(rxPowerMaxDbm, txDbmMax, rxSpec, headroomDb, marginDb, classHeadroomDb);
}

/**
 * The pad a hot module needs: the other half of the launch-window story.
 *
 * Overload is judged at the floor of the transmitter's window, because that is the worst-case loss
 * budget the class verdict is built on - but a design can be inside its overload point there and over
 * it at the ceiling. Every OLT in the catalogue has a 3-4 dB window, so for a C+ line card (+3..+7 dBm)
 * an ODN between about 11 and 15 dB is clean with a weak module and overdrives the ONT with a hot one,
 * and that is an ordinary 1:8 estate with a short feeder. Whether such a design should *fail* is a
 * product decision (#111): failing every one of them would leave auto-design no feasible candidate for
 * a small estate, so the verdict stays where `docs/SPEC.md` §4 puts it. What must not happen is the
 * band passing in silence - a plan signed off on a link that only works with a cold optic.
 *
 * This is the structured form, so a caller can count the band or size its pad without reading prose:
 * the same `{ overDb, padDb, maxPadDb, atTxDbm, fits }` object `attenuator` carries, sized for the top
 * of the launch window. It and `attenuator` are mutually exclusive - one says the receiver is too loud
 * at the floor launch, the other says it is only too loud once the module runs hot. `design.js` counts
 * these to report a synthesised plan whose ONTs all sit in the band.
 *
 * Returns null when the floor launch is already too loud (`attenuatorFor` owns that, and its reason
 * already names the pad) or when the ceiling launch is still inside the overload point.
 */
function launchWindowPad(rxPowerDbm, rxPowerMaxDbm, txDbmMax, rxSpec, headroomDb, marginDb, classHeadroomDb) {
  if (rxPowerDbm > rxSpec.overload) return null;
  if (!(rxPowerMaxDbm > rxSpec.overload)) return null;
  return padSizing(rxPowerMaxDbm, txDbmMax, rxSpec, headroomDb, marginDb, classHeadroomDb);
}

/**
 * The launch blind zone, said out loud: one sentence built from the pad `launchWindowPad` returned.
 *
 * `txDbm` is the launch the receiver is clean at and `txSpec` names the transmitter it belongs to, so
 * the sentence reads as a band of the window rather than a second fault.
 */
function launchWindowWarning(pad, rxPowerDbm, txDbm, txSpec, rxSpec, marginDb, budgetLabel) {
  if (!pad) return null;
  return 'the ' + rxSpec.who + ' is inside its overload point only at the bottom of the ' + txSpec.who +
    ' launch window: ' + rxPowerDbm + ' dBm at ' + round(txDbm, 2) + ' dBm, but ' + pad.overDb +
    ' dB above ' + rxSpec.overload + ' dBm at the ' + pad.atTxDbm + ' dBm top of the window - ' +
    (pad.fits
      ? 'fit a ' + pad.padDb + ' dB inline pad (up to ' + pad.maxPadDb + ' dB still passes the ' + marginDb +
        ' dB margin and ' + budgetPhrase(budgetLabel) + ')'
      : 'and no whole-dB pad clears it without breaking the ' + marginDb +
        ' dB margin or ' + budgetPhrase(budgetLabel) + ', so this needs a different split or optic');
}

/**
 * A launch power inside an end object is refused, because the launch is a design field.
 *
 * Both doc blocks used to advertise the ends as `{ model, txDbm? }` from 0.1.0 until this guard, and
 * `opticalBudget`/`pointToPoint` have only ever read `design.txDbm`. A caller who followed the shape
 * got the launch silently reset to the transmitter's minimum: on the 15 km GPON B+ design in
 * `test/budget-design-fields.test.js` that is -13.30 dBm instead of -9.80 dBm - 3.50 dB optimistic,
 * with the headroom, the overload check and the pad all sized for a module running cold.
 * `assertKnownFields` cannot catch it: it guards the design's top level, and the typo is one object
 * down, so the refusal has to live where the end is read.
 *
 * Only `txDbm` is refused, because it is the one knob the shape ever advertised. An end object may
 * carry whatever else a caller likes - pass the whole catalogue entry, vendor and ports and all - and
 * the budget still reads `model` and nothing else from it: a guard that refused every unknown key
 * would refuse a part object, which is a shape the API hands straight through.
 */
function refuseEndpointLaunch(end, path) {
  if (!end || typeof end !== 'object' || end.txDbm === undefined) return;
  throw new TypeError(path + '.txDbm is not a field the budget reads and got ' + showValue(end.txDbm) +
    ' - the launch power is the design field "txDbm", beside the end and not inside it: {"' +
    path.split('.')[1] + '":{"model":"..."},"txDbm":5}');
}

/**
 * One end of a design - `olt`, `ont`, `headEnd`, `cpe` - as the object the budget reads, or a refusal
 * that names what arrived.
 *
 * The ends used to be tested as `!design.olt || !design.olt.model`, which is right for an absent end
 * and wrong for every other shape: `{ "olt": "gpon-b-plus-8" }` - a real catalogue model, and the
 * shape auto-design's `pon` block documents (`pon: { olt: 'gpon-c-plus-8' }`) - answered
 * `design.olt.model is required`, a field the caller never wrote, for a value that was right there.
 * A caller moving from `POST /api/design/synthesise` to `POST /api/design/budget` had no way to read
 * that sentence as "the batch takes the bare string, the budget takes an object".
 *
 * The other entry fields have named the shape since the splitter guard -
 * `design.splitters[0] must be an object naming a splitter model, and got "plc-1x8-sca"` - so the
 * four ends are read the same way here. An absent end, and an object that carries no model, still
 * answer `.model is required`: there the model really is the missing piece, and docs/API.md quotes
 * that sentence.
 */
function designEnd(design, field, kind, detail) {
  const end = design[field];
  const label = 'design.' + field;
  if (end !== null && typeof end === 'object' && !Array.isArray(end)) {
    // Before the model is read: a key this end does not read is the cause, and `.model is required`
    // is only the symptom of one the caller spelled a keystroke off.
    designFields.assertKnownFields(end, END_FIELDS, label, {
      noun: 'field',
      consequence: 'An end names the part it is by "model", and nothing else inside it is read, so a ' +
        'near miss is refused rather than answered as an end with no model - the caller did write one, ' +
        'and the budget would have read the absence instead.'
    });
  }
  if (end !== null && typeof end === 'object' && !Array.isArray(end) &&
      typeof end.model === 'string' && end.model !== '') {
    return end;
  }
  if (end === undefined || end === null || (typeof end === 'object' && !Array.isArray(end))) {
    throw new TypeError(label + '.model is required' + (detail || ''));
  }
  // A value that is not an object at all: a bare model string is the one a caller has, so it is
  // shown back with the object that carries it rather than described as a type.
  throw new TypeError(label + ' must be an object naming ' + kind + ', and got ' + showValue(end) +
    (typeof end === 'string' && end !== ''
      ? ' - send { "model": ' + showValue(end) + ' }: the model is right, the end around it is missing'
      : ' - an end of a budget is an object with the model in it, the way docs/API.md writes it'));
}


/**
 * The pad a row carries, whichever side of the launch window owns it.
 *
 * `attenuator` and `launchWindowPad` are mutually exclusive - one owns a receiver already too loud at
 * the floor launch, the other one that is only too loud at the ceiling - so a direction's pad is
 * whichever of the two its row carries.
 */
function padOfRow(row) {
  if (!row || !row.result) return null;
  return row.result.attenuator || row.result.launchWindowPad || null;
}

/** The direction, as a sentence says it. */
function directionWord(direction) { return direction === 'up' ? 'upstream' : 'downstream'; }

/**
 * The receiver a direction is judged at, named for a sentence.
 *
 * `bandVoice` leaves the downstream PON receiver implicit ("inside the overload point" - the ONT is
 * the only thing below the OLT), which reads well in the band sentence and not at all in a clause
 * that has to say whose overload point a pad clears.
 */
function receiverName(result, direction) {
  const voice = bandVoice(result, direction);
  if (voice.receiver) return voice.receiver;
  return result.technology === 'p2p' ? 'the customer optic' : 'the ONT';
}

/**
 * The rows of one direction, summarised: which ONTs are in the band, the worst by overshoot, and the
 * sizes an order needs. `direction` comes from the budget result the row carries - `allOntBudgets`
 * stamps every one - and rows a caller built by hand default to downstream, which is the direction
 * every caller passed before the reverse pass existed.
 *
 * Split out of `launchWindowNote` because the note is now a sentence about *two* passes over one ODN:
 * it has to compare the downstream band with the upstream one and quote the larger pad, and two
 * copies of the count-and-size arithmetic would disagree the first time one of them changed.
 *
 * It also carries `floorPad`: the largest pad any receiver in this direction needs - the band's, or
 * the `attenuator`'s when a row is already over its overload point at the floor launch. Those rows
 * are never `hot`, and a note built from `hot` alone promised the smaller pad.
 */
function bandSummary(rows) {
  const budgeted = (rows || []).filter(function (r) { return r && r.result; });
  const hot = budgeted.filter(function (r) { return r.result.launchWindowPad; });
  const direction = budgeted.length && budgeted[0].result.direction === 'up' ? 'up' : 'down';
  // Pads are bought in whole dB, so the sizes are what an order needs: a 1:16 estate can need a 1 dB
  // pad on six drops and a 2 dB pad on two, and quoting the worst size for all eight over-pads the six.
  const bySize = new Map();
  hot.forEach(function (r) {
    const db = r.result.launchWindowPad.padDb;
    bySize.set(db, (bySize.get(db) || 0) + 1);
  });
  const sizes = Array.from(bySize.keys()).sort(function (a, b) { return b - a; });
  const sizeList = sizes.map(function (db) { return bySize.get(db) + ' x ' + db + ' dB'; }).join(', ');
  // The largest pad any receiver in this direction needs: the band's, or the one a receiver already
  // over its overload point at the **floor** launch needs. `attenuator` and `launchWindowPad` are
  // mutually exclusive (each owns one side of the window), so a hard-over row is never in `hot` and
  // its pad was invisible to the note - which then promised a smaller pad than the OLT receiver needs.
  let floorRow = null;
  budgeted.forEach(function (r) {
    const p = padOfRow(r);
    if (!p) return;
    if (!floorRow || p.padDb > padOfRow(floorRow).padDb) floorRow = r;
  });
  const floorPad = floorRow ? padOfRow(floorRow) : null;
  if (!hot.length) {
    return { direction: direction, budgeted: budgeted, hot: hot, worst: null, pad: null,
      sizes: sizes, sizeList: sizeList, noPad: 0, rest: budgeted.length, bySize: bySize,
      floorPad: floorPad, floorRow: floorRow };
  }
  // The worst overshoot, ties broken on the ONT id: the sentence must not depend on the order the
  // plant happened to be built in, and `reduce` keeps whichever row came first.
  const worst = hot.reduce(function (a, b) {
    const diff = b.result.launchWindowPad.overDb - a.result.launchWindowPad.overDb;
    if (diff > 0) return b;
    if (diff < 0) return a;
    return String(b.ont) < String(a.ont) ? b : a;
  });
  const noPad = hot.filter(function (r) { return !r.result.launchWindowPad.fits; }).length;
  return { direction: direction, budgeted: budgeted, hot: hot, worst: worst,
    pad: worst.result.launchWindowPad, sizes: sizes, sizeList: sizeList, noPad: noPad,
    rest: budgeted.length - hot.length, bySize: bySize, floorPad: floorPad, floorRow: floorRow };
}

/**
 * How the band is named in one direction. Downstream the OLT launches into the ONT, so the receiver
 * is the ONT and the window is the OLT's; upstream it is the other way round, and quoting the OLT's
 * window for a figure measured at the ONT's launch is how a report stops describing the plant in front
 * of the crew. An active plant has no OLT: its two ends are a head-end and a customer optic.
 */
function bandVoice(result, direction) {
  const p2p = result.technology === 'p2p';
  const up = direction === 'up';
  const windowModel = up
    ? (p2p ? result.cpe : result.ont)
    : (p2p ? result.headEnd : result.olt);
  const limit = p2p
    ? 'the ' + result.budgetDb + ' dB this optic pair can afford'
    : 'the class budget';
  return {
    // Downstream reads as before: 'inside the overload point only at the bottom of the OLT X launch
    // window' - the ONT is the implied receiver of a PON, and naming it too would change every plan
    // quote without adding a fact. An active plant reads the same way: the count already says
    // "customer optics", and "1 of 1 customer optic is inside the customer optic's overload point"
    // names the same thing twice in one clause. Upstream still names the head end, which is not the
    // thing being counted.
    receiver: up ? (p2p ? 'the head-end optic' : 'the OLT receiver') : null,
    window: (up ? (p2p ? 'customer optic ' : 'ONT ') : (p2p ? 'head-end optic ' : 'OLT ')) + windowModel,
    // A closed window is not a stale chassis: an active plant's launch is the optic's own, so "every
    // line card lands at" names hardware the design does not have.
    stale: up
      ? (p2p ? 'every customer optic launches at ' : 'every ONT laser launches at ')
      : (p2p ? 'every head-end optic launches at ' : 'every line card lands at '),
    // The nouns and the limit a band is reported in. An active plant has no ONT and no OLT: its ends
    // are a head end and a customer optic, so the count, the place a shared pad is fitted and the
    // remedy all say so. A link also has no G.984 class - the pad is bounded by the pair's own loss
    // budget, which `pointToPoint`'s class-overloss reason and its marginal verdict already print as
    // "the <n> dB this optic pair can afford", so the same words are used here rather than a class
    // limit the pair does not have.
    unit: p2p ? 'customer optic' : 'ONT',
    padSite: p2p ? 'the head end' : 'the OLT',
    remedy: p2p ? 'a different optic' : 'a different split or optic',
    limit: limit,
    // The two clauses a pad is refused in when its limit, not the margin, is what runs out. The PON
    // wording is quoted in docs/OPTICAL.md and must not move.
    funds: 'the margin and ' + limit + (p2p ? ' leave' : ' can fund'),
    unfunded: 'the margin and ' + limit + (p2p ? ' do not leave room for' : ' cannot fund')
  };
}

/** The band as one sentence, for one direction's summary. */
function bandSentence(sum, marginDb, binds) {
  const worst = sum.worst;
  const pad = sum.pad;
  const voice = bandVoice(worst.result, sum.direction);
  const hot = sum.hot.length;
  const total = sum.budgeted.length;
  const units = voice.unit + (total === 1 ? '' : 's');
  // **The reverse direction is already too loud at the floor launch.** Its row carries the pad in
  // `attenuator`, which `bandSummary` never puts in `hot` - so this note used to promise its own,
  // smaller pad "carries the design to full launch" while the failure line above it said "fit a
  // 6 dB inline pad". One pad in the ODN serves both receivers, so this one must name the larger.
  if (binds) {
    // The pad that binds belongs to the other direction, so the limit it is refused against is that
    // direction's too: on an active plant that is the optic pair's budget, not a PON class.
    const bindsVoice = bandVoice(binds.result, binds.direction);
    const shared = sum.rest === 0 && sum.bySize.size === 1;
    const need = binds.pad.fits
      ? binds.db + ' dB'
      : binds.db + ' dB, which ' + bindsVoice.unfunded;
    // A pad in an ONT's own path is that ONT's loss in **both** directions: its launch passes its own
    // pad on the way to the OLT, so a pad at each ONT clears the OLT receiver exactly as a pad on the
    // shared path does, and the sentence used to deny it - "needs 6 dB on the shared path, where a pad
    // at each ONT does not reach it" - is false whenever every ONT is affected, which is the case this
    // branch reports. What is true, and is what an order has to know, is the **size**: a pad at each
    // ONT smaller than the binding figure leaves that receiver above its overload point, so the sizes
    // the band's own line quotes (4 dB, 3 dB) are not the ones to buy. See
    // `test/band-note-pad-per-ont-remedy.test.js`, which drives this note.
    const buy = shared
      ? (binds.pad.fits
        ? ', so one pad in this ODN serves both receivers and this plant takes the larger: ' +
          binds.db + ' dB'
        : ', and this plant needs ' + bindsVoice.remedy)
      : ', and it needs ' + need + ' - a pad at each ' + bindsVoice.unit + ' must be that size, ' +
        'because a smaller one leaves ' + binds.receiver + ' above its overload point' +
        (binds.pad.fits ? '' : ', and this plant needs ' + bindsVoice.remedy);
    return hot + ' of ' + total + ' ' + units + ' ' + (hot === 1 ? 'is' : 'are') +
      ' inside ' + (voice.receiver ? voice.receiver + "'s overload point" : 'the overload point') +
      ' only at the bottom of the ' + voice.window + ' launch window: worst ' + pad.overDb +
      ' dB over at the ' + pad.atTxDbm + ' dBm top, but the ' + directionWord(binds.direction) + ' direction is ' +
      'already over ' + binds.receiver + "'s overload point at the floor launch" + buy +
      (sum.noPad ? '; ' + sum.noPad + ' of them cannot be padded inside the ' + marginDb +
        ' dB margin and ' + voice.limit + ', so those need ' + voice.remedy : '');
  }

  // One pad at the launching end is only the right purchase when every receiver in the band needs the
  // same pad. A pad is one size, so a band that needs a 1 dB pad on six drops and a 2 dB pad on two
  // cannot be served from the feeder: the 2 dB pad over-pads the six and spends their margin to fix
  // the two.
  const where = sum.rest === 0 && sum.bySize.size === 1
    ? pad.padDb + ' dB of inline pad at ' + voice.padSite + ' carries the design to full launch'
    : 'a pad at each of the ' + hot + ' affected ' + voice.unit + (hot === 1 ? '' : 's') +
      ' carries the design to full launch (' + sum.sizeList + ')' +
      (sum.rest === 0
        ? ', because one pad size does not serve the whole band'
        : ', and the other ' + sum.rest + ' cannot share a pad on the feeder');

  return hot + ' of ' + total + ' ' + units + ' ' + (hot === 1 ? 'is' : 'are') +
    ' inside ' + (voice.receiver ? voice.receiver + "'s overload point" : 'the overload point') +
    ' only at the bottom of the ' + voice.window + ' launch window: worst ' + pad.overDb +
    ' dB over at the ' + pad.atTxDbm + ' dBm top, ' +
    (pad.fits
      ? 'so ' + where
      : 'and the worst of them needs ' + pad.padDb + ' dB of pad against the ' + pad.maxPadDb +
        ' dB ' + voice.funds) +
    ' - as it stands it holds only while ' + voice.stale + worst.result.txDbm + ' dBm' +
    (sum.noPad ? '; ' + sum.noPad + ' of them cannot be padded inside the ' + marginDb +
      ' dB margin and ' + voice.limit + ', so those need ' + voice.remedy : '');
}

/**
 * The launch-window band, said once for the whole plant rather than once per ONT.
 *
 * `launchWindowWarning` is a per-ONT sentence, because a budget describes one link. A plant is not a
 * link: a 1:16 splitter with short drops puts every ONT in the band at once, and a report that repeats
 * one sentence sixteen times buries the number the report exists for - how much of the estate is in
 * the band, and how much pad to buy. This is that sentence, built from the rows `allOntBudgets`
 * returned, so the design report and the printed plan quote one implementation instead of two
 * (`engine/design.js` used to carry its own copy).
 *
 * Where the pad goes is the part a purchase order gets wrong:
 *
 * - **Every ONT in the band**: one pad at the OLT holds the whole plant, because there is no receiver
 *   below it that a pad would push under its margin.
 * - **Some of them**: the pad belongs at each affected ONT. A pad on the shared feeder is one pad
 *   doing the same 1-4 dB to the ONTs that were fine, spending their margin to fix somebody else's
 *   overload, so the note names the ONTs it does not cover and never says "at the OLT".
 *
 * The verdict does not move (#111): the band is a warning on an `ok` budget, and only the
 * `pad.fits === false` clause - a pad the margin and the class budget cannot fund - points at a
 * different split or optic.
 *
 * **Both directions of one ODN.** `opts.other` is the reverse pass's rows, and it changes the size,
 * not the verdict: a pad is ODN loss, so one pad serves both receivers and the note must name the
 * largest either direction needs. The direction that binds leads the sentence - upstream reads "the
 * OLT receiver is inside its overload point only at the bottom of the ONT's launch window" - and the
 * milder direction is named beside it when the two sizes differ. Without that, a C+ 1:8 estate 3 km
 * out is told to fit the 3 dB pad its downstream band asks for and the OLT receiver is 1.45 dB over
 * its overload point at the top of the ONT's window, with every row `ok` and no other sentence on the
 * page about it.
 *
 * **The other direction's floor launch, too.** A receiver already over its overload point at the
 * *floor* launch reports its pad in `attenuator` and is not in the band at all, so the two-direction
 * swap above cannot see it - and the note used to promise the band's pad "carries the design to full
 * launch" while the failure line on the same page said "fit a 6 dB inline pad". Measured on a C+ OLT
 * with a 1:8 cassette 200 m out and a 30 m drop (ODN 11.251 dB downstream, 11.281 dB up): the
 * downstream band is 4 dB, the OLT receiver is 1.22 dB over at the ONT's floor launch and needs 6 dB,
 * and 4 dB leaves it 2 dB over at the top of the ONT's window. The sentence names the larger pad,
 * says which receiver needs it, and `padBinds` says which direction set the size.
 *
 * rows are `{ ont, name, result }` as `network.allOntBudgets` returns them; rows whose budget threw
 * carry no result and are not counted, because "2 of 3" has to mean three budgeted ONTs. Returns null
 * when no row in either pass is in the band - an empty note is not a warning, and a 0 dB pad is a
 * plate nobody orders.
 */
function launchWindowNote(rows, opts) {
  const o = opts || {};
  const marginDb = isNum(o.marginDb) ? o.marginDb : DEFAULT_MARGIN_DB;
  const mine = bandSummary(rows);
  const theirs = o.other ? bandSummary(o.other) : null;
  const theirsHot = !!(theirs && theirs.hot.length);
  if (!mine.hot.length && !theirsHot) return null;

  // A pad is ODN loss, so one pad in the ODN serves both receivers - and the size to buy is the
  // largest either direction needs. Sizing it from the downstream band alone leaves the OLT receiver
  // over its overload point whenever the ONT runs at the top of its window (#233): on a C+ 1:8 estate
  // 3 km out the downstream band asks for 3 dB and the upstream band for 5 dB, and both rows are `ok`.
  // The direction that binds leads the sentence, because its figure is the one an order has to match;
  // the reverse band, when it needs less, is named beside it rather than left to be discovered.
  let primary = mine;
  let other = theirs;
  if (!mine.hot.length) { primary = theirs; other = mine; }
  else if (theirsHot && theirs.pad.padDb > mine.pad.padDb) { primary = theirs; other = mine; }

  // A receiver already over its overload point at the floor launch needs its pad from `attenuator`,
  // not from `launchWindowPad`, so the two-direction swap above cannot see it. It is still the pad
  // order, and a pad is ODN loss: when it is larger than the band's, it is the one this note names.
  const binds = other && other.floorPad && other.floorPad.padDb > primary.pad.padDb
    ? { pad: other.floorPad, db: other.floorPad.padDb, direction: other.direction,
        receiver: receiverName(other.floorRow.result, other.direction),
        // Kept so `bandSentence` can name the limit in the binding direction's own words.
        result: other.floorRow.result }
    : null;

  let text = bandSentence(primary, marginDb, binds);
  if (!binds && other && other.hot.length && other.pad.padDb !== primary.pad.padDb) {
    // The other direction's own sizes, said only when they differ: an equal size is one purchase and
    // one sentence. It cannot promise a single pad, because the advice above may already be a pad at
    // each ONT - what holds in both cases is that a pad is ODN loss and serves both receivers.
    text += '; the ' + directionWord(other.direction) + ' direction needs ' +
      other.sizeList + ', and a pad is ODN loss in both directions, so size it for the larger';
  }

  return {
    text: text,
    onts: primary.hot.length,
    total: primary.budgeted.length,
    worstOnt: primary.worst.ont,
    olt: primary.worst.result.olt,
    direction: primary.direction,
    // The size a crew buys: this band's, or the larger pad a receiver in the reverse direction needs
    // already at the floor launch. `padBinds` names the direction that set it, because the other
    // figures here would otherwise read as one direction's arithmetic.
    padDb: binds ? binds.pad.padDb : primary.pad.padDb,
    padBinds: binds ? binds.direction : primary.direction,
    overDb: binds ? binds.pad.overDb : primary.pad.overDb,
    atTxDbm: binds ? binds.pad.atTxDbm : primary.pad.atTxDbm,
    maxPadDb: binds ? binds.pad.maxPadDb : primary.pad.maxPadDb,
    sizes: primary.sizes,
    fits: binds ? binds.pad.fits : primary.pad.fits,
    unpadded: primary.noPad
  };
}

/**
 * The upstream half of every link over this ODN, said once for the plant.
 *
 * A PON is two links over one loss: the OLT launches into the ONT at 1490 nm and the ONT launches into
 * the OLT at 1310 nm, which is the more lossy wavelength. `opticalBudget` answers either direction -
 * `direction: 'up'` reads the OLT's own receiver - but every surface that summarised a *plant* asked
 * for the default one, so a design that is `ok` on every ONT downstream and `fail` upstream was
 * reported as clean (#185). This is the sentence that stops that, built from the rows
 * `allOntBudgets(..., { direction: 'up' })` returned so the design report and any other consumer
 * quote one implementation instead of two - the same contract as `launchWindowNote`.
 *
 * What it deliberately does **not** do is move a verdict. An upstream failure is reported, not made
 * infeasible: no PON class floor is modelled (only the ceiling, `CLASS_BUDGET_DB`), so gating on the
 * upstream direction would empty auto-design for an ordinary short-feed estate - the open decision in
 * #185 and #111. The note says so in as many words, because a reader who sees one direction fail and
 * a `feasible: true` beside it deserves the reason rather than a contradiction.
 *
 * `rows` are `{ ont, name, result }` as `allOntBudgets` returns them, and a row whose budget threw is
 * not counted: "1 of 3" has to mean three budgeted ONTs. Returns null when nothing fails upstream, so
 * a clean plant carries no sentence at all - the printed plan's own rule for a warning.
 *
 * The worst row is the one furthest past its verdict, not the one with the least headroom: an overload
 * failure has plenty of headroom and still fails, so the figure compared is the largest of the three
 * ways a budget fails - dB over the overload point, dB short of the margin, dB over the budget.
 */
function upstreamNote(rows, opts) {
  const o = opts || {};
  const marginDb = isNum(o.marginDb) ? o.marginDb : DEFAULT_MARGIN_DB;
  const budgeted = (rows || []).filter(function (r) { return r && r.result; });
  const failing = budgeted.filter(function (r) { return r.result.verdict === 'fail'; });
  if (!failing.length) return null;

  // How far past the verdict a row is, in dB, so overload, headroom and budget failures compare on
  // one number. A row that fails none of them (a route longer than the optic reaches) scores 0 and is
  // still nameable when it is the only failure.
  function shortfallDb(row) {
    const r = row.result;
    const over = isNum(r.rxPowerDbm) && isNum(r.overloadDbm) ? r.rxPowerDbm - r.overloadDbm : -Infinity;
    const tight = isNum(r.headroomDb) ? marginDb - r.headroomDb : -Infinity;
    const overBudget = isNum(r.classHeadroomDb) ? -r.classHeadroomDb : -Infinity;
    const worst = Math.max(over, tight, overBudget);
    return worst === -Infinity ? 0 : worst;
  }

  // Ties break on the ONT id, so the sentence never depends on the order the plant was built in.
  const worst = failing.reduce(function (a, b) {
    const diff = shortfallDb(b) - shortfallDb(a);
    if (diff > 0) return b;
    if (diff < 0) return a;
    return String(b.ont) < String(a.ont) ? b : a;
  });
  const pad = worst.result.attenuator;
  const others = failing.length - 1;
  const reason = worst.result.reasons[0] || 'the budget fails with no reason recorded';

  const text = failing.length + ' of ' + budgeted.length + ' ONT' + (budgeted.length === 1 ? '' : 's') +
    ' ' + (failing.length === 1 ? 'fails' : 'fail') + ' upstream over the same ODN - ' +
    (worst.name || worst.ont) + ': ' + reason +
    // A second parenthetical reads as a footnote to the fix; a semicolon keeps the counts in one
    // breath, which is what a report of 'how much of the estate is failing' is.
    (others > 0 ? '; ' + others + ' more ONT' + (others === 1 ? '' : 's') + ' fail upstream' : '') +
    // The reason above is a clause, not a sentence: it has no full stop of its own, and the parenthetical
    // is where one used to go missing when a plant had more than one failing ONT.
    '.' +
    // One pad is ODN loss in both directions, and the upstream overload is the loud side: the band
    // note offers the pad that clears the ONT receiver, which is the smaller of the two numbers.
    (pad ? ' A pad is ODN loss and serves both directions, so ' + pad.padDb +
      ' dB is the size to buy - a pad sized for the launch band alone leaves the other receiver over its limit.' : '') +
    ' The design is still ranked and offered on its downstream verdict: an upstream failure is ' +
    'reported here rather than treated as infeasibility, because the plant is only ever judged ' +
    'against a ceiling on ODN loss.';

  return {
    text: text,
    onts: failing.length,
    total: budgeted.length,
    worstOnt: worst.ont,
    // Named the way the technology names it: an active plant has no OLT to blame.
    receiver: worst.result.technology === 'p2p'
      ? 'head-end optic ' + worst.result.headEnd
      : 'OLT ' + worst.result.olt,
    rxPowerDbm: isNum(worst.result.rxPowerDbm) ? worst.result.rxPowerDbm : null,
    overloadDbm: isNum(worst.result.overloadDbm) ? worst.result.overloadDbm : null,
    shortfallDb: round(shortfallDb(worst), 2),
    padDb: pad ? pad.padDb : null,
    fits: pad ? pad.fits : null
  };
}

/** The clause an overload reason carries, so the refusal says what to do about it. */
function attenuatorClause(pad, marginDb, budgetLabel) {
  if (!pad) return '';
  if (!pad.fits) {
    return '; no inline pad clears the overload point without breaking the ' + marginDb +
      ' dB margin, so this needs a shorter-reach optic or a different split';
  }
  return '; fit a ' + pad.padDb + ' dB inline pad, which holds the receiver inside its overload point ' +
    'even at the ' + pad.atTxDbm + ' dBm top of its launch window (up to ' + pad.maxPadDb +
    ' dB still passes the ' + marginDb + ' dB margin and ' + budgetPhrase(budgetLabel) + ')';
}

/**
 * The knobs every budget entry point reads, checked once - by the PON budget, by the active budget,
 * and by `/api/projects/:id/budget` before it budgets a single ONT.
 *
 * They are the same four on every path, and they all move the verdict: a negative `marginDb` or
 * `allowanceDb` is read straight into the headroom test, a `direction` that is not `up` or `down`
 * is answered as `down` - a different receiver at a different wavelength - and `txDbm` is the launch
 * the headroom, the overload check and the pad are all sized for. A value that is present and
 * unusable is refused here rather than dropped, because a dropped reserve is a verdict computed
 * without the loss the caller asked for. Absent is absent: the defaults are documented and echoed in
 * the result.
 *
 * `txDbm` is checked here for the reason #161 added the nested-launch refusal: a launch the caller
 * asked for and the budget cannot read used to fall back to the transmitter's minimum, which is the
 * one case that cannot hurt the receiver, so the answer was optimistic and silent. A launch outside
 * the module's window is *not* refused - it is a real case to budget (a weak laser) and the budget
 * already answers it with a warning naming the range. Only a value that is not a number is a mistake.
 */
function assertDesignKnobs(design, what) {
  designFields.assertChoiceField(design, 'direction', ['up', 'down'], what);
  designFields.assertNumberField(design, 'marginDb', 0, what);
  designFields.assertNumberField(design, 'allowanceDb', 0, what);
  designFields.assertNumberField(design, 'txDbm', Number.NEGATIVE_INFINITY, what, {
    measure: 'a launch power in dBm',
    unusable: "A launch the budget cannot read is refused rather than dropped: falling back to the " +
      "transmitter's minimum answers the one case that cannot hurt the receiver, which is not the " +
      "case the caller asked about."
  });
}

/**
 * Refuse a **run carried on the design's envelope** - a `cable` or a length beside `olt`/`ont`
 * instead of inside a span.
 *
 * A design's fibre lives in `spans: [{ cable, lengthM }]`; there is no top-level run, so these keys
 * are not near misses of a field the budget reads (they are spelled right and complete), and the
 * near-miss guard above leaves them alone. That silence is the defect: measured on this engine,
 * `{"olt": {...}, "ont": {...}, "lengthM": 12000}` against `/api/design/budget` answered `200` with
 * `odnLossDb: 0` and `"1.5 dBm at the ONT calix-803g is above its overload point - fit a 13 dB
 * inline pad"` - the caller's 12 km of fibre dropped, and a remedy offered for a receiver with
 * nothing in front of it. On the active side the dropped run is worse than misleading: the same
 * 12 km on the envelope answered `ok: true, verdict: "marginal"` (headroom 4.1 dB) where the run as
 * a span answered headroom -0.1 dB, `fail` - one number, two verdicts, and the envelope one signs a
 * link off that does not close.
 *
 * `length` and `routeM` are refused with `lengthM` because they name the same mistake: a hand-built
 * single-run design written flat. The refusal shows the shape to send, so a caller who read
 * `lengthM` off a span and pasted it one level up is told where it belongs rather than what the
 * receiver would do with no fibre in front of it. A key that names nothing a span carries (`notes`,
 * a caller's bookkeeping) is still ignored.
 */
const RUN_FIELDS = ['cable', 'lengthM', 'length', 'routeM'];

function assertRunIsOnASpan(design, what) {
  if (typeof design !== 'object' || design === null || Array.isArray(design)) return;
  const carried = RUN_FIELDS.filter(function (key) {
    return Object.prototype.hasOwnProperty.call(design, key);
  });
  if (!carried.length) return;
  const named = carried.map(function (key) { return '"' + key + '"'; }).join(', ');
  throw new TypeError(what + ' reads a cable and its length on a span, not at the top level: ' + named +
    (carried.length === 1 ? ' is a span field' : ' are span fields') +
    ', and a design with no spans budgets no fibre - it answers ODN 0 dB and an overload refusal that ' +
    'has nothing to do with the route. Send the run as a span: ' +
    '{"spans": [{"cable": "g652d-loose-12", "lengthM": 12000}]}.');
}

/**
 * Refuse a **design field carried inside a span** - the mirror of `assertRunIsOnASpan` above.
 *
 * A design's counts are charged once for the whole path, and a span reads a `cable` and a
 * `lengthM` only. A *plant* span carries `splices` and `closures` per run, so a caller who lifts a
 * span off a saved plant into `{ spans: [...] }` writes `{ cable, lengthM, splices, connectors }`,
 * which parses, budgets and reads complete - with the loss it names missing from the verdict.
 * Measured on this engine: 9 km between two 10G-LR optics with `"splices": 8, "connectors": 2` on
 * the span answers ODN 3.15 dB, headroom 3.05 dB and `marginal`; the same two counts beside the
 * design answer 4.55 dB, headroom 1.65 dB and `fail`. One glass, two verdicts, and the span-level
 * one signs the link off.
 *
 * The work is `design-fields.ts`'s, so the PON and the active budget refuse it with one wording and
 * the near-miss rules are the ones the design object already gets (`lenghtM`, `splice`).
 */
function assertCountsAreOnTheDesign(design, known, what) {
  designFields.assertDesignFieldsNotOnSpans(design.spans, known, what);
}

/**
 * The values a **project** budget supplies from the plant - and a leased segment, which a project
 * cannot supply at all - refused when one arrives on the body.
 *
 * `network.designForOnt` builds `splices`, `connectors` and `splitters` from the path it traced - one
 * splice at each closure node, one at a fusion splitter, two connectors at the ONT and two more at
 * each connectorised splitter - and the near-miss guard beside this one cannot see a count on the
 * body: `splices` and `connectors` are the design budget's own field names, exactly, so there is no
 * distance to measure and nothing to suggest. A caller who reuses the design shape therefore wrote
 * `{"splices": 8, "connectors": 2}` and got a `200` whose verdict was computed without either -
 * gh#784's shape one endpoint over, a body that reads complete and a loss that left the plan with no
 * number leaving it. Refused by name (gh#858), saying where the plant charges each one and which
 * endpoint does take a count.
 *
 * `thirdParty` is that silence with a longer tail, because a project has nowhere to put a lease: no
 * node or span of a plant carries a provider, a stated length or a stated loss, so the list is not
 * built from the plant and cannot be read against it. Measured on this engine at 45 km of
 * `g652d-loose-12`, two connectors, `gpon-b-plus-8` to `gpon-ont-4ge` - ODN 10.50 dB, class
 * headroom 17.50 dB, `ok`:
 *
 *   {}                                                      200  ODN 10.50  leased 0     ok
 *   {"thirdParty":[{"provider":"CityFibre","lengthM":1000,"lossDb":20}]}
 *                                                           200  ODN 10.50  leased 0     ok
 *
 * - 20 dB of leased fibre on the path the light rides, and not a figure on the answer. The same list
 * where the engine reads it (`/api/design/budget`, inside `design`) answers ODN 30.50,
 * `leasedLengthM` 1000 and `fail`: 1 dB of headroom against the 3 dB margin, 2.5 dB past the B+
 * class. A lease is a path figure the budget design and the link price, not a setting a project has,
 * so it is refused here by name rather than dropped (gh#963).
 *
 * The three the plant supplies that this list was missing are the **spans** and the **two ends**.
 * `network.designForOnt` builds all three from the plant - the route it traced, the root node's OLT
 * model and the ONT (or transceiver) at the far end - and reads none of them off the body, so a
 * caller who reused a design's shape had them dropped in silence. Measured on this engine: a plant
 * of `gpon-b-plus-8` - 240 m of g652d-loose-12 - `plc-1x8-sca` - 60 m of g657a2-drop-2 -
 * `gpon-ont-1ge` answers ODN 11.266 dB, and `{"spans":[{"cable":"g652d-loose-12","lengthM":20000}]}`
 * answered the same 11.266 dB and `ok` - a 20 km feeder, 4.40 dB of fibre, priced by nothing, where
 * the same spans as a design answer **15.613 dB**. A body naming an OLT and an ONT model answered
 * `200` too, with the plant's own models echoed back under `olt` and `ont`: the request and the
 * answer disagreed, and neither said so.
 *
 * The spans are the one that costs a design - a route is the figure the whole answer hangs on, and a
 * body that reads complete while pricing a different plant is the shape gh#784 refused one level
 * down. The rule is the one the rest of this block keeps: the field is refused by name, where the
 * value belongs is named, and the empty state (`[]`, `null`, `undefined`) still passes.
 *
 * The empty state is not a claim: `undefined`, `null` and an empty list pass, the rule the active
 * budget's `splitters: []` set, so a form that always sends the key is not refused for sending it.
 */
const PLANT_SUPPLIED_FIELDS = {
  spans: {
    why: 'the spans it prices are the plant\'s own - each ONT\'s route to the OLT, measured on ' +
      'the nodes and spans the project holds',
    where: 'POST /api/design/budget takes spans on a design; PUT /api/projects/:id (or an /ops ' +
      'edit) moves a route the plant holds'
  },
  olt: {
    why: 'the OLT it budgets at is the project\'s root node - its model, launch power, ' +
      'sensitivity and PON class are that node\'s part',
    where: 'change the root node\'s model in the plant (PUT /api/projects/:id, or a node edit ' +
      'on /ops), or budget a design with POST /api/design/budget'
  },
  ont: {
    why: 'the customer end it budgets is the ONT (or transceiver) node at the other end of the ' +
      'traced path - its model and receiver are that node\'s part',
    where: 'change the node\'s model in the plant (PUT /api/projects/:id, or a node edit on ' +
      '/ops), or budget a design with POST /api/design/budget'
  },
  splices: {
    why: 'the splices it charges come from the plant - one at each closure node, and one at a ' +
      'fusion splice on each splitter',
    where: 'POST /api/design/budget takes splices on a design'
  },
  connectors: {
    why: 'the connectors it charges come from the plant - two at the ONT, and two more at each ' +
      'connectorised splitter',
    where: 'POST /api/design/budget takes connectors on a design'
  },
  splitters: {
    why: 'the splitters it charges are the splitter nodes of the plant, at the loss each model ' +
      'publishes',
    where: 'POST /api/design/budget takes splitters on a design'
  },
  thirdParty: {
    why: 'a project stores no leased fibre - a segment names a provider, a stated length and a ' +
      'stated loss, and no node or span of a plant carries those',
    where: 'POST /api/design/budget takes thirdParty inside "design", and POST /api/design/link ' +
      'prices a leased segment on the leg it is bought for'
  }
};

/**
 * Refuse a **near miss of a plant-supplied field** by the name it meant.
 *
 * `designFields.assertKnownFields` above matches the eight fields a project budget body is *read*
 * through, and the plant-supplied names are deliberately not on that list - they are refused, not
 * read - so a near miss of one was suggested by nothing and dropped without a word: `{"span": [...]}`
 * and `{"splitter": {...}}` read as keys this endpoint has never heard of. Measured on this engine,
 * the singular `splitter` - the 15 km B+ slip docs/API.md names one endpoint over, where the design
 * budget answers ODN 4.3 dB against 14.8 dB - answered `200` here with no splitter charged, and
 * `{"span": [...]}` answered the plant's own spans.
 *
 * A key that is an exact member of either list is skipped: the first is a field the budget reads and
 * the second is refused by the loop below with the sentence that says where it belongs. The refusal
 * here carries that same sentence, because the caller's next request will carry the name.
 */
function assertNoNearMissOfAPlantSuppliedField(body) {
  const supplied = Object.keys(PLANT_SUPPLIED_FIELDS);
  for (const key of Object.keys(body)) {
    if (supplied.indexOf(key) !== -1) continue;
    if (PROJECT_BUDGET_FIELDS.indexOf(key) !== -1) continue;
    const suggestion = designFields.suggestField(key, supplied);
    if (suggestion === null) continue;
    const entry = PLANT_SUPPLIED_FIELDS[suggestion];
    throw new TypeError('the project budget does not read "' + key + '" - did you mean "' +
      suggestion + '"? ' + entry.why + ', so a value in this body would be dropped and every ' +
      'verdict computed without it; ' + entry.where);
  }
}

function assertNoUnreadableValuesOnTheBody(body) {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return;
  for (const field of Object.keys(PLANT_SUPPLIED_FIELDS)) {
    if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    const entry = PLANT_SUPPLIED_FIELDS[field];
    throw new TypeError('the project budget does not read "' + field + '" - ' + entry.why +
      ', so a value in this body would be dropped and every verdict computed without the loss it ' +
      'names; ' + entry.where);
  }
}

/**
 * Refuse a **project budget** body whose key is a near miss of one the budget reads.
 *
 * The project budget is the one endpoint that takes its knobs off a hand-written body and then hands
 * that body to `network.designForOnt`, which reads eight named fields. Without this guard a near miss
 * was simply not read: `{"margindb": 40}` answered `200` with `marginDb: 3` echoed, so a link 30 dB
 * short of the reserve the caller asked for was signed off - the same defect `opticalBudget` refuses
 * one endpoint over, and the same narrow rule (case, plural, prefix, one letter wrong); a key that is
 * not a near miss of a field that exists is still ignored.
 */
function assertProjectBudgetFields(body) {
  designFields.assertKnownFields(body, PROJECT_BUDGET_FIELDS, 'the project budget');
  // A near miss of a field the plant supplies is named, not dropped - the sentence says where
  // the value the caller wrote is read.
  if (typeof body === 'object' && body !== null && !Array.isArray(body)) {
    assertNoNearMissOfAPlantSuppliedField(body);
  }
  assertNoUnreadableValuesOnTheBody(body);
}

/**
 * Refuse a **design setting carried beside the design** on `/api/design/budget`.
 *
 * That endpoint reads a design under `design`, or reads the body itself when the key is absent - and
 * when the key is present it reads only what is inside it. A field the budget reads, spelled right
 * on the envelope instead, is therefore not a field the budget rejected: it is a field it never saw.
 * Measured on this engine, a 15 km B+ design with a 1:8 splitter:
 *
 *   { "design": {...}, "marginDb": 40 }    200, marginDb 3 - the 40 dB reserve the caller asked for
 *                                          dropped, and every verdict computed against 3
 *   { "design": {...}, "margindb": 40 }    the same, so a case slip was dropped too
 *   { "Design": {...} }                    400 `design.olt.model is required` - the design is right
 *                                          there, under a key one capital letter off
 *
 * This is the defect gh#749 refused for a design's `pon`/`active` blocks ("a correctly spelled
 * option one level high is not a setting") applied to the envelope around the design. The list a
 * key is matched against is the design's own (`PON_DESIGN_FIELDS`): those are the names a caller
 * means to move one level in, so a near miss of one is named with the field it meant. A key that is
 * not near a design field (`note`, a caller's bookkeeping) is still ignored, and a body that carries
 * no `design` at all is the design - its own guards read it.
 *
 * Only a design that is an object puts the envelope in play: a `design` of another shape has a
 * larger fault, and `assertDesignObject` names that shape rather than a knob beside it.
 */
const DESIGN_ENVELOPE_FIELDS = ['design'];

/**
 * The value a caller carried beside `design`, short enough to put in a sentence.
 *
 * The value here is a whole design or a whole knob, and the request body can be 25 MiB - quoting it
 * back is not a refusal, it is the upload again. A string is elided, an object or list is named by
 * its kind, and a scalar is the caller's own text.
 */
function envelopeValue(value) {
  if (value !== null && typeof value === 'object') {
    return Array.isArray(value) ? 'an array' : 'an object';
  }
  if (typeof value === 'string' && value.length > 40) return JSON.stringify(value.slice(0, 37) + '...');
  return showValue(value);
}

function assertDesignEnvelope(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return;
  const carries = Object.prototype.hasOwnProperty.call(body, 'design');
  const inner = carries ? body.design : undefined;
  if (inner !== null && typeof inner === 'object' && !Array.isArray(inner)) {
    for (const key of Object.keys(body)) {
      if (key === 'design') continue;
      const meant = PON_DESIGN_FIELDS.indexOf(key) !== -1
        ? key
        : designFields.suggestField(key, PON_DESIGN_FIELDS);
      if (meant) {
        const carried = 'the budget reads "' + meant + '" inside its "design" object, and this body ' +
          'carries "' + key + '" beside it (' + envelopeValue(body[key]) + ')' +
          (key === meant ? '' : ' - did you mean "' + meant + '"?');
        throw new TypeError(carried + '. Nothing beside "design" is read, so the answer is computed ' +
          'from the budget default instead: move "' + meant + '" inside "design", beside "olt", ' +
          '"ont" and "spans".');
      }
    }
    return;
  }
  // The body is read as the design, so a key that is a near miss of `design` is a whole design the
  // budget would read as its own (absent) fields - the OLT the caller wrote is then reported missing.
  // Only when the body does not already look like a design: a caller's own `designs` list beside a
  // real `olt`/`ont`/`spans` is bookkeeping the budget ignores, not a misplaced envelope.
  if (PON_DESIGN_FIELDS.some(function (field) {
    return Object.prototype.hasOwnProperty.call(body, field);
  })) return;
  for (const key of Object.keys(body)) {
    // The key itself is not a typo of itself: a `design` of another shape has a larger fault, and
    // `assertDesignObject` names the shape rather than a knob that was spelled correctly.
    if (key === 'design') continue;
    if (designFields.suggestField(key, DESIGN_ENVELOPE_FIELDS) === null) continue;
    throw new TypeError('the budget reads a design under "design", and this body carries "' + key +
      '" instead (' + envelopeValue(body[key]) + ') - did you mean "design"? A design under another name ' +
      'is not a design: the body is read as the design itself, and the fields inside "' + key +
      '" sit one level too deep for it to see. ' +
      'Send {"design": { "olt": ..., "ont": ..., "spans": ... }}.');
  }
}

/**
 * A figure an optic part publishes, as a number this budget can charge.
 *
 * `opticalBudget` and `pointToPoint` read an OLT's, an ONT's or a transceiver's launch power,
 * sensitivity, overload point, class budget and reach straight out of the part, and every one of them
 * decides part of a verdict. A part file is user work - adding one is dropping
 * `parts/<kind>/<model>.json` - and `createRegistry` loads a spec that failed `validateSpec` (the
 * server prints the catalogue problems and keeps serving), so the budget is the last place a bad
 * figure can be refused. A figure that is not a number is not a smaller figure, it is an absent one,
 * and each shape removed a verdict instead of refusing:
 *
 *   rxOverloadDbm missing         `rxPowerDbm > undefined` is false, so the overload question is
 *                                 never asked. A 1 km GPON plant (G.652.D 12F at 1490 nm, two
 *                                 connectors) answered `verdict: "ok"`, `ok: true` on a receiver
 *                                 sitting 8.68 dB past the overload point the part never published.
 *   rxSensitivityDbm missing      headroom is NaN, `headroomDb < marginDb` is false, and the answer
 *                                 printed `headroomDb: null`: the receiver verdict was gone.
 *   olt.budgetDb missing          `classHeadroomDb: null` and the PON class verdict with it.
 *   transceiver.reachM missing    `Math.min(undefined, ...)` is NaN, so `pathLengthM > NaN` is false
 *                                 and the reach check is never asked: a 12 km route on an optic with
 *                                 a published 10 km reach is `fail` ("the route is 12000 m but the
 *                                 shorter optic reaches 10000 m"); delete `reachM` and it is `ok`.
 *   txPowerDbmMin missing         NaN reaches `priceable`, which answers "receive power (launch
 *                                 undefined dBm minus total loss 0.82 dB) is beyond what this budget
 *                                 can price" - an overflow sentence for a datasheet figure nobody
 *                                 wrote, naming neither the model nor the file.
 *   "3" / "-27"                   multiplied and compared as a string, so text was read as the
 *                                 number it looks like and published back on the answer as a string.
 *
 * The bounds are deliberately not repeated here: a launch or a sensitivity outside what a datasheet
 * allows is still a figure that loses light, and a second copy of the catalogue's bounds is the drift
 * gh#157 warns about. A reach is the one figure where the sign is arithmetic rather than opinion - a
 * route is never shorter than a negative or zero reach - so it is required to be positive.
 */
const OPTIC_ROW_FIGURES = [
  ['txPowerDbmMin', 'transmit power floor', false],
  ['txPowerDbmMax', 'transmit power ceiling', false],
  ['rxSensitivityDbm', 'receive sensitivity', false],
  ['rxOverloadDbm', 'receive overload point', false]
];

function publishedOpticFigure(part, kind, field, what, positive) {
  const model = String(part.model);
  const value = part[field];
  if (!isNum(value) || (positive && value <= 0)) {
    throw new Error(kind + ' "' + model + '" publishes no ' + what + ' this budget can price (' +
      field + ' is ' + showValue(value) + ') - these are datasheet figures, and the budget refuses ' +
      'to assume one, because a missing figure here deletes the verdict it decides rather than ' +
      'lowering it: give it a ' + (positive ? 'positive' : 'finite') + ' "' +
      field + '" in parts/' + kind + '/' + model + '.json (node scripts/audit-parts.js names the ' +
      'parts that do not validate)');
  }
  return value;
}

function assertOpticFigures(part, kind, extras) {
  const figures = extras ? OPTIC_ROW_FIGURES.concat(extras) : OPTIC_ROW_FIGURES;
  figures.forEach(function (f) { publishedOpticFigure(part, kind, f[0], f[1], f[2]); });
}

/**
 * The design as the caller sent it, in the words a refusal can print.
 *
 * A design that is not a JSON object is not a design, and it is the shape a refusal has to name -
 * `opticalBudget needs a design object` named the engine's own function, which a caller has never
 * called and cannot send; `design.olt.model is required` (what an array got) named a field inside a
 * design that is not an object at all. The value is shown beside its kind, and a string is elided
 * because the common mistake here is a whole stringified design: sixty characters are enough to
 * recognise it as the design the caller meant to send as an object.
 */
function designShape(design) {
  if (design === undefined) return 'nothing';
  if (design === null) return 'null';
  if (Array.isArray(design)) return 'an array';
  if (typeof design === 'string') {
    // The empty string is its own mistake - a form cell that was never filled, or a client that
    // cleared the field - and `a string ("")` reads as a value rather than as no value.
    if (design === '') return 'an empty string';
    const shown = design.length > 60 ? design.slice(0, 57) + '...' : design;
    return 'a string (' + JSON.stringify(shown) + ')';
  }
  if (typeof design === 'number' || typeof design === 'boolean') {
    return 'a ' + typeof design + ' (' + String(design) + ')';
  }
  return 'a ' + typeof design;
}

/**
 * Refuse a design that is not the object the budget reads its fields off.
 *
 * The guard at both entry points was `!design || typeof design !== 'object'`, which let an array
 * through - `typeof []` is `'object'` - so `POST /api/design/budget {"design": []}` was budgeted as
 * a design with no OLT and answered `design.olt.model is required`, a field the caller never wrote,
 * instead of naming the list it sent. The wording named the internal function for the shapes it did
 * catch. `engine/design-fields.js` leaves a non-object to the entry point on purpose, so this is the
 * one sentence both entry points give, and it says what to send instead.
 *
 * `null` is refused here rather than read as "no design named": the endpoint decides that question
 * before it calls (`design: null` means the body is the design), so a `null` that reaches this guard
 * is a caller who handed the engine a bare null, and "null is not a design" is the true sentence.
 */
function assertDesignObject(design, what, example) {
  if (design !== null && typeof design === 'object' && !Array.isArray(design)) return;
  throw new TypeError('design must be a JSON object - ' + what + ' reads its fields off one - and this ' +
    'call carries ' + designShape(design) + ': send ' + example + ', not the design as text or a list of them');
}

/**
 * Run a PON budget.
 *
 * `design` (all lengths in metres):
 *   direction    'down' | 'up'                       (default 'down')
 *   wavelength   '1310' | '1490' | '1550'            (default 1490 down / 1310 up)
 *   olt          { model }                           the launch is `txDbm`, below
 *   ont          { model }
 *   spans        [{ cable: model, lengthM }]
 *   splitters    [{ model }]                         (cascade, in order from the OLT)
 *   splices      number | [{ model?, lossDb? }]      (default model: parts/splice/fusion)
 *   connectors   number | { count, model }
 *   allowanceDb  extra design allowance              (default 0)
 *   marginDb     design reserve required             (default 3)
 *   txDbm        launch power to budget at           (default: the transmitter's minimum)
 */
function opticalBudget(design, registry) {
  assertDesignObject(design, 'the PON budget',
    '{ "olt": { "model": ... }, "ont": { "model": ... }, "spans": [ ... ] }');
  if (!registry) throw new TypeError('opticalBudget needs a parts registry');
  designFields.assertKnownFields(design, PON_DESIGN_FIELDS, 'the PON budget');
  assertDesignKnobs(design, 'the PON budget');
  assertRunIsOnASpan(design, 'the PON budget');
  assertCountsAreOnTheDesign(design, PON_DESIGN_FIELDS, 'the PON budget');

  // The pair (wavelength, direction) is checked here rather than left to the caller: a downstream
  // wavelength on an upstream verdict quotes a loss the link never sees. The OLT row is resolved
  // first, and only so the refusal can name a non-GPON plant's own windows (`namedOltOf` returns
  // null for anything it cannot read, so the order of refusals does not move).
  assertPonWavelength(design, namedOltOf(design, registry));
  const direction = design.direction === 'up' ? 'up' : 'down';
  const wavelength = design.wavelength === undefined || design.wavelength === null
    ? DEFAULT_WAVELENGTH[direction]
    : String(design.wavelength);

  const oltInput = designEnd(design, 'olt', 'the OLT model');
  const ontInput = designEnd(design, 'ont', 'the ONT model');
  const olt = registry.get('olt', oltInput.model);
  const ont = registry.get('ont', ontInput.model);
  assertOpticFigures(olt, 'olt', [['budgetDb', 'class budget', false]]);
  assertOpticFigures(ont, 'ont');
  refuseEndpointLaunch(oltInput, 'design.olt');
  refuseEndpointLaunch(ontInput, 'design.ont');

  // One sentence, two readers: `network.validate` refuses the same pair at the write gate from
  // `parts.ponPairProblem`. Kept there rather than compared here, so a plant the validator accepts
  // cannot be one this budget refuses - the drift gh#335 was filed for, one field over.
  const ponFault = partsModule.ponPairProblem(olt, ont);
  if (ponFault) throw new Error(ponFault);

  const marginDb = isNum(design.marginDb) ? design.marginDb : DEFAULT_MARGIN_DB;
  const allowanceDb = isNum(design.allowanceDb) ? design.allowanceDb : 0;
  const warnings = [];
  const odn = computeOdn(design, wavelength, registry);
  if (!odn.spanCount) warnings.push('no cable spans: this budget describes an OLT patched straight into an ONT');

  // --- transmit power, worst case ------------------------------------------------
  const txPart = direction === 'down' ? olt : ont;
  const txKind = direction === 'down' ? 'olt' : 'ont';
  const txSpec = {
    min: requireFigure(txPart, txKind, 'txPowerDbmMin', 'every headroom figure is computed from its launch'),
    max: requireFigure(txPart, txKind, 'txPowerDbmMax', 'the top of its launch window sizes the pad'),
    who: (direction === 'down' ? 'OLT ' : 'ONT ') + txPart.model
  };
  let txDbm = txSpec.min;
  if (design.txDbm !== undefined) {
    // A value that is not a number was refused by `assertDesignKnobs` above; an out-of-window one is
    // a real design and is answered with a warning, not a refusal.
    if (design.txDbm < txSpec.min || design.txDbm > txSpec.max) {
      warnings.push('requested transmit power ' + design.txDbm + ' dBm is outside the ' + txSpec.who +
        ' range ' + txSpec.min + '..' + txSpec.max + ' dBm');
    }
    txDbm = design.txDbm;
  }

  const odnLossDb = round(odn.fibreDb + odn.spliceLossDb + odn.connectorLossDb + odn.splitterLossDb + odn.thirdPartyLossDb, 3);
  const totalLossDb = round(priceable(odnLossDb + allowanceDb,
    'total loss (ODN ' + odnLossDb + ' dB plus allowance ' + allowanceDb + ' dB)'), 3);
  const rxPowerDbm = round(priceable(txDbm - totalLossDb,
    'receive power (launch ' + txDbm + ' dBm minus total loss ' + totalLossDb + ' dB)'), 2);

  const rxPart = direction === 'down' ? ont : olt;
  const rxKind = direction === 'down' ? 'ont' : 'olt';
  const rxSpec = {
    sensitivity: requireFigure(rxPart, rxKind, 'rxSensitivityDbm', 'the headroom verdict is computed from it'),
    overload: requireFigure(rxPart, rxKind, 'rxOverloadDbm', 'the overload verdict and the pad are computed from it'),
    who: (direction === 'down' ? 'ONT ' : 'OLT ') + rxPart.model
  };

  // The same loss, at the other end of the transmitter's window: what the receiver sees when the
  // optic that lands in the chassis is a hot one. Only the pad uses this - see `attenuatorFor`.
  const txDbmMax = design.txDbm !== undefined ? txDbm : txSpec.max;
  const rxPowerMaxDbm = round(priceable(txDbmMax - totalLossDb,
    'receive power at the top of the launch window (launch ' + txDbmMax + ' dBm minus total loss ' +
    totalLossDb + ' dB)'), 2);
  const headroomDb = round(rxPowerDbm - rxSpec.sensitivity, 2);
  const budgetDb = requireFigure(olt, 'olt', 'budgetDb', 'the class verdict is computed from it');
  const classHeadroomDb = round(budgetDb - odnLossDb, 2);

  const reasons = [];
  // A pad is ODN loss, so the same figures that decide headroom decide how much of it fits.
  const attenuator = attenuatorFor(rxPowerDbm, rxPowerMaxDbm, txDbmMax, rxSpec, headroomDb, marginDb, classHeadroomDb);
  if (attenuator) {
    reasons.push(rxPowerDbm + ' dBm at the ' + rxSpec.who + ' is above its overload point ' + rxSpec.overload + ' dBm - too much power' + attenuatorClause(attenuator, marginDb));
  }
  const launchPad = launchWindowPad(rxPowerDbm, rxPowerMaxDbm, txDbmMax, rxSpec, headroomDb, marginDb, classHeadroomDb);
  const launchWarning = launchWindowWarning(launchPad, rxPowerDbm, txDbm, txSpec, rxSpec, marginDb);
  if (launchWarning) warnings.push(launchWarning);
  if (headroomDb < marginDb) {
    reasons.push('headroom ' + headroomDb + ' dB is below the ' + marginDb + ' dB design margin (sensitivity ' + rxSpec.sensitivity + ' dBm)');
  }
  if (classHeadroomDb < 0) {
    reasons.push('ODN loss ' + odnLossDb + ' dB exceeds the ' + olt.pon + ' ' + olt.class + ' budget of ' + budgetDb + ' dB');
  }
  // The limit is the part's, read through one helper (`parts.splitLimitOf`, the same sentence the
  // capacity report gives). A missing figure used to be `|| 128`, so a 1:128 cascade on a part
  // whose sheet says 1:64 answered `ok` - the part never published 128. SPEC section 8: a missing
  // figure stays missing, and on a limit that means refusing, not widening the plant it allows.
  const splitLimit = partsModule.splitLimitOf(olt);
  if (odn.cascadeRatio > splitLimit) {
    reasons.push('splitter cascade is 1:' + odn.cascadeRatio + ', beyond the OLT limit of 1:' + splitLimit);
  }

  const verdict = verdictFor(headroomDb, marginDb, classHeadroomDb, reasons);
  // A marginal verdict carries the figure it is tight on, so no caller rebuilds the subtraction by
  // hand - see `marginalReasonFor`. `null` for `ok` (nothing to explain) and for `fail` (its `reasons`
  // name the fault and the fix).
  const marginalReason = verdict === 'marginal'
    ? marginalReasonFor({
      headroomDb: headroomDb,
      marginDb: marginDb,
      classHeadroomDb: classHeadroomDb,
      sensitivityDbm: rxSpec.sensitivity,
      budgetLabel: String(olt.pon).toUpperCase() + ' ' + olt.class + ' budget of ' + budgetDb + ' dB'
    })
    : null;

  return {
    ok: verdict !== 'fail',
    verdict: verdict,
    marginalReason: marginalReason,
    technology: 'pon',
    direction: direction,
    wavelength: wavelength,
    pon: olt.pon,
    oltClass: olt.class,
    olt: olt.model,
    ont: ont.model,
    txDbm: round(txDbm, 2),
    rxPowerDbm: rxPowerDbm,
    sensitivityDbm: rxSpec.sensitivity,
    overloadDbm: rxSpec.overload,
    marginDb: marginDb,
    headroomDb: headroomDb,
    budgetDb: budgetDb,
    odnLossDb: odnLossDb,
    totalLossDb: totalLossDb,
    classHeadroomDb: classHeadroomDb,
    attenuator: attenuator,
    launchWindowPad: launchPad,
    cascadeRatio: odn.cascadeRatio,
    fibreLengthM: round(odn.fibreLengthM, 1),
    leasedLengthM: round(odn.thirdPartyLengthM, 1),
    breakdown: odn.breakdown,
    reasons: reasons,
    warnings: warnings
  };
}

/**
 * An active link has no splitter, so a design that carries one is refused by name.
 *
 * The plant path already refuses it - `network.designForOnt` throws for a splitter node on a headend
 * root, and SPEC 8 lists "a splitter in an active plant" among the things the engine refuses to
 * guess. `pointToPoint` reads its design through the shared `computeOdn`, which charges
 * `design.splitters` exactly as the PON path does (both technologies charge the same losses for the
 * same plant), so a caller handing one straight in was answered instead of refused. Measured on main
 * at 009d3ce, two 10G-LR optics 2 km apart:
 *
 *   without splitters    fibre 2 km x 0.35 dB/km = 0.70 dB    ODN 0.70  -> headroom 5.50, "ok"
 *   with a 1:8 splitter  0.70 + 10.50 insertion   = 11.20 dB   ODN 11.20 -> "fail", reasons
 *     "headroom -5 dB is below the 3 dB design margin" and "link loss 11.2 dB exceeds the 6.2 dB this
 *     optic pair can afford"
 *
 * The loss is real and the arithmetic is right; the network is not. A verdict read off it tells a
 * planner the pair is too short for the route, when the route is 2 km and the 10.5 dB belongs to a
 * part that cannot sit between two transceivers - the remedy (a longer-reach optic) buys the wrong
 * thing. A budget is a purchase order, so the contradiction is refused rather than priced, and the
 * refusal points at the budget that may carry a splitter.
 *
 * An absent key, or an empty list, is not a splitter: a form that always sends `splitters: []` is not
 * wrong, and refusing it would refuse the caller who has none.
 */
function refuseActiveSplitters(design) {
  const value = design.splitters;
  // `null` is not a splitter and not this refusal's cause either: a list the budget cannot read is
  // refused by its shape in `listField`, with the sentence that says a dropped list would delete the
  // loss it names. Taking it here would answer a caller who meant "none" with a topology lecture.
  if (value === undefined || value === null) return;
  const isList = Array.isArray(value);
  if (isList && !value.length) return;
  const models = [];
  if (isList) {
    value.forEach(function (s) {
      if (s && typeof s === 'object' && !Array.isArray(s) && typeof s.model === 'string' &&
          s.model && models.indexOf(s.model) === -1) models.push(s.model);
    });
  }
  const what = !isList
    ? 'a value that is not a list of splitters (' + showValue(value) + ')'
    : (value.length === 1 ? '1 splitter' : value.length + ' splitters') +
      (models.length ? ' (' + models.join(', ') + ')' : '');
  throw new TypeError('the active budget does not read "splitters": an active link is two optics and ' +
    'fibre, and a splitter is a PON element, so this design puts ' + what + ' on a network that cannot ' +
    'be built. A budget is a purchase order, so the design is refused rather than priced - the ' +
    'insertion loss it names would be charged to a link nobody can pull, and the verdict that came ' +
    'out of that would blame the route for a part the route does not have. Remove the splitters, or ' +
    'budget the PON they belong to with opticalBudget.');
}

/**
 * Run an active (point-to-point) budget between two optics.
 *
 * `design`:
 *   headEnd   { model }                the optic at the aggregation end
 *   cpe       { model }                the optic at the customer end
 *   direction 'down' | 'up'            (default 'down')
 *   wavelength                         (default: the launch window of the optic transmitting in
 *                                       `direction` - one window for a duplex pair, and the launch
 *                                       window upstream for a single-fibre one)
 *   spans, splices, connectors, allowanceDb, marginDb, txDbm   — as for the PON budget
 *   splitters                          refused: an active link has no splitter, so a design that
 *                                      carries one is a contradiction, not a setting
 *
 * The second verdict here is the link's own loss budget, `launch(min) − sensitivity`, rather than a
 * PON class: an active link has no class, it has two datasheets. Reach is checked separately, because
 * a link can be 3 dB inside its budget and still be 60 km down a 10 km optic.
 */
function pointToPoint(design, registry) {
  assertDesignObject(design, 'the active budget',
    '{ "headEnd": { "model": ... }, "cpe": { "model": ... }, "spans": [ ... ] }');
  if (!registry) throw new TypeError('pointToPoint needs a parts registry');
  designFields.assertKnownFields(design, ACTIVE_DESIGN_FIELDS, 'the active budget');
  assertDesignKnobs(design, 'the active budget');
  assertRunIsOnASpan(design, 'the active budget');
  assertCountsAreOnTheDesign(design, ACTIVE_DESIGN_FIELDS, 'the active budget');
  const headEndInput = designEnd(design, 'headEnd', 'the optic at the aggregation end', ' (the optic at the aggregation end)');
  const cpeInput = designEnd(design, 'cpe', 'the optic at the customer end', ' (the optic at the customer end)');

  const headEnd = registry.get('transceiver', headEndInput.model);
  const cpe = registry.get('transceiver', cpeInput.model);
  assertOpticFigures(headEnd, 'transceiver', [['reachM', 'reach', true]]);
  assertOpticFigures(cpe, 'transceiver', [['reachM', 'reach', true]]);
  refuseEndpointLaunch(headEndInput, 'design.headEnd');
  refuseEndpointLaunch(cpeInput, 'design.cpe');
  // Before the rate and wavelength checks, because the topology is the larger contradiction: two LR
  // optics on different wavelengths cannot meet, but neither can meet a splitter that is not there.
  refuseActiveSplitters(design);

  // The pair's two faults - the rate and the window - from one function (`engine/optic-pair.ts`),
  // which `network.validate` also asks at the write gate (gh#1014): the gate refusing a pair this
  // budget prices is the drift gh#335 was filed for. The window half stays `engine/optic-window.ts`'s
  // and is cross-handed: a duplex pair passes on one window both ways, a single-fibre (BiDi) pair
  // only when each end hears the other's launch. The test used to be `headEnd.wavelengthNm ===
  // cpe.wavelengthNm`, which refused a working 1310/1490 pair with a sentence that was false for it
  // (gh#1006).
  const pairRefusal = opticPair.linkProblem(headEnd, cpe);
  if (pairRefusal) throw new Error(pairRefusal);

  const direction = design.direction === 'up' ? 'up' : 'down';
  const launching = direction === 'down' ? headEnd : cpe;
  // The attenuation window is the one the launch travels on, so a single-fibre circuit is priced at
  // 1310 nm downstream and 1490 nm upstream on the same strand. Reading the head-end optic in both
  // directions charged the reverse pass the other window's loss - the defect gh#1001 fixed for the
  // launch, one field over.
  const launchNm = opticWindow.of(launching).tx;
  const wavelength = activeWavelength(design, launchNm);
  if (String(launchNm) !== wavelength) {
    throw new Error('a ' + launchNm + ' nm optic cannot be budgeted at ' + wavelength +
      ' nm - a link is budgeted at the wavelength it transmits on');
  }
  const marginDb = isNum(design.marginDb) ? design.marginDb : DEFAULT_MARGIN_DB;
  const allowanceDb = isNum(design.allowanceDb) ? design.allowanceDb : 0;
  const warnings = [];
  const odn = computeOdn(design, wavelength, registry);
  if (!odn.spanCount) warnings.push('no cable spans: this budget describes two optics patched back to back');

  const txPart = direction === 'down' ? headEnd : cpe;
  const txSpec = {
    min: requireFigure(txPart, 'transceiver', 'txPowerDbmMin', 'every headroom figure is computed from its launch'),
    max: requireFigure(txPart, 'transceiver', 'txPowerDbmMax', 'the top of its launch window sizes the pad'),
    who: (direction === 'down' ? 'head-end optic ' : 'customer optic ') + txPart.model
  };
  let txDbm = txSpec.min;
  if (design.txDbm !== undefined) {
    // A value that is not a number was refused by `assertDesignKnobs` above; an out-of-window one is
    // a real design and is answered with a warning, not a refusal.
    if (design.txDbm < txSpec.min || design.txDbm > txSpec.max) {
      warnings.push('requested transmit power ' + design.txDbm + ' dBm is outside the ' + txSpec.who +
        ' range ' + txSpec.min + '..' + txSpec.max + ' dBm');
    }
    txDbm = design.txDbm;
  }

  const rxPart = direction === 'down' ? cpe : headEnd;
  const rxSpec = {
    sensitivity: requireFigure(rxPart, 'transceiver', 'rxSensitivityDbm', 'the headroom verdict is computed from it'),
    overload: requireFigure(rxPart, 'transceiver', 'rxOverloadDbm', 'the overload verdict and the pad are computed from it'),
    who: (direction === 'down' ? 'customer optic ' : 'head-end optic ') + rxPart.model
  };

  const odnLossDb = round(odn.fibreDb + odn.spliceLossDb + odn.connectorLossDb + odn.splitterLossDb + odn.thirdPartyLossDb, 3);
  const totalLossDb = round(priceable(odnLossDb + allowanceDb,
    'total loss (ODN ' + odnLossDb + ' dB plus allowance ' + allowanceDb + ' dB)'), 3);
  const rxPowerDbm = round(priceable(txDbm - totalLossDb,
    'receive power (launch ' + txDbm + ' dBm minus total loss ' + totalLossDb + ' dB)'), 2);
  // Which end launches depends on the direction, so the pair's own budget does too: upstream it is the
  // customer optic's worst-case launch into the head-end receiver. Reading the head-end launch in both
  // directions reported the downstream budget as the upstream figure - a link budgeted inside 9.8 dB
  // while B was actually launching 11.4 dB of headroom, or the reverse for a weak customer laser.
  const budgetDb = direction === 'down'
    ? round(headEnd.txPowerDbmMin - cpe.rxSensitivityDbm, 2)
    : round(cpe.txPowerDbmMin - headEnd.rxSensitivityDbm, 2);
  // What the customer (or head-end) receiver sees when the launching optic is at the top of its
  // window - the power the pad has to cover. Only the pad uses it; see `attenuatorFor`.
  const txDbmMax = design.txDbm !== undefined ? txDbm : txSpec.max;
  const rxPowerMaxDbm = round(priceable(txDbmMax - totalLossDb,
    'receive power at the top of the launch window (launch ' + txDbmMax + ' dBm minus total loss ' +
    totalLossDb + ' dB)'), 2);
  const headroomDb = round(rxPowerDbm - rxSpec.sensitivity, 2);
  const classHeadroomDb = round(budgetDb - odnLossDb, 2);
  // Both optics state a reach; the link is held to the shorter one. `Math.min(undefined, 10000)` is
  // `NaN` and `length > NaN` is false, so an unstated reach used to pass every route.
  const reachM = Math.min(
    requireFigure(headEnd, 'transceiver', 'reachM', 'the reach verdict is computed from it'),
    requireFigure(cpe, 'transceiver', 'reachM', 'the reach verdict is computed from it'));

  // A site-to-site circuit has no G.984 class: the pad is bounded by the pair's own loss budget,
  // and the sentence says so in the words the marginal verdict below already uses.
  const reasons = [];
  // A pad is ODN loss, so the same figures that decide headroom decide how much of it fits.
  const attenuator = attenuatorFor(rxPowerDbm, rxPowerMaxDbm, txDbmMax, rxSpec, headroomDb, marginDb, classHeadroomDb);
  if (attenuator) {
    reasons.push(rxPowerDbm + ' dBm at the ' + rxSpec.who + ' is above its overload point ' + rxSpec.overload + ' dBm - too much power' + attenuatorClause(attenuator, marginDb, linkBudgetPhrase(budgetDb)));
  }
  const launchPad = launchWindowPad(rxPowerDbm, rxPowerMaxDbm, txDbmMax, rxSpec, headroomDb, marginDb, classHeadroomDb);
  const launchWarning = launchWindowWarning(launchPad, rxPowerDbm, txDbm, txSpec, rxSpec, marginDb, linkBudgetPhrase(budgetDb));
  if (launchWarning) warnings.push(launchWarning);
  if (headroomDb < marginDb) {
    reasons.push('headroom ' + headroomDb + ' dB is below the ' + marginDb + ' dB design margin (sensitivity ' + rxSpec.sensitivity + ' dBm)');
  }
  if (classHeadroomDb < 0) {
    reasons.push('link loss ' + odnLossDb + ' dB exceeds the ' + budgetDb + ' dB this optic pair can afford');
  }
  // Each half passed `priceable` on its own, but their sum need not: a 1e308 m span beside a 1e308 m
  // lease is two legal figures and an `Infinity m` route sentence, with `pathLengthM` null on the
  // wire. The path total is a figure the answer prints, so it is refused by name like every other.
  const pathLengthM = round(priceable(odn.fibreLengthM + odn.thirdPartyLengthM,
    'the path length of this link'), 2);
  if (pathLengthM > reachM) {
    reasons.push('the route is ' + Math.round(pathLengthM) + ' m but the shorter optic reaches ' + reachM + ' m');
  }

  const verdict = verdictFor(headroomDb, marginDb, classHeadroomDb, reasons);
  // Same sentence as the PON path, with the link's own loss budget named instead of a PON class.
  const marginalReason = verdict === 'marginal'
    ? marginalReasonFor({
      headroomDb: headroomDb,
      marginDb: marginDb,
      classHeadroomDb: classHeadroomDb,
      sensitivityDbm: rxSpec.sensitivity,
      budgetLabel: budgetDb + ' dB this optic pair can afford'
    })
    : null;

  return {
    ok: verdict !== 'fail',
    verdict: verdict,
    marginalReason: marginalReason,
    technology: 'p2p',
    direction: direction,
    wavelength: wavelength,
    headEnd: headEnd.model,
    cpe: cpe.model,
    speedMbps: headEnd.speedMbps,
    txDbm: round(txDbm, 2),
    rxPowerDbm: rxPowerDbm,
    sensitivityDbm: rxSpec.sensitivity,
    overloadDbm: rxSpec.overload,
    marginDb: marginDb,
    headroomDb: headroomDb,
    budgetDb: budgetDb,
    odnLossDb: odnLossDb,
    totalLossDb: totalLossDb,
    classHeadroomDb: classHeadroomDb,
    attenuator: attenuator,
    launchWindowPad: launchPad,
    cascadeRatio: 1,
    fibreLengthM: round(odn.fibreLengthM, 1),
    leasedLengthM: round(odn.thirdPartyLengthM, 1),
    pathLengthM: round(pathLengthM, 1),
    thirdPartyLossDb: odn.thirdPartyLossDb,
    reachM: reachM,
    breakdown: odn.breakdown,
    reasons: reasons,
    warnings: warnings
  };
}

module.exports = {
  assertDesignKnobs: assertDesignKnobs,
  assertWavelengthValue: assertWavelengthValue,
  assertPonWavelength: assertPonWavelength,
  assertProjectBudgetFields: assertProjectBudgetFields,
  assertDesignEnvelope: assertDesignEnvelope,
  DEFAULT_MARGIN_DB: DEFAULT_MARGIN_DB,
  DEFAULT_SPLICE_MODEL: DEFAULT_SPLICE_MODEL,
  DEFAULT_CONNECTOR_MODEL: DEFAULT_CONNECTOR_MODEL,
  cableAttenuation: cableAttenuation,
  attenuationProblem: attenuationProblem,
  PON_PLANT_WINDOWS: PON_PLANT_WINDOWS,
  splitterLoss: splitterLoss,
  launchWindowNote: launchWindowNote,
  upstreamNote: upstreamNote,
  opticalBudget: opticalBudget,
  pointToPoint: pointToPoint,
  // The pair-budget phrase, so a caller outside this module (auto-design's marginal note, gh#653)
  // names a link's bound in the same words `pointToPoint` prints rather than re-typing them.
  linkBudgetPhrase: linkBudgetPhrase,
  computeOdn: computeOdn
};
