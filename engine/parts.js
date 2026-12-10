'use strict';
/**
 * The parts registry: cables, splitters, OLTs, ONTs, closures, connectors, splices.
 *
 * Adding a part is dropping a JSON file in `parts/<kind>/<model>.json`. No code change, for the
 * same reason PacketForge takes a device as a JSON file: the catalogue is the thing that grows, and
 * it must grow without touching the engine.
 *
 * Two rules the validator enforces because they are the difference between a planner and a
 * drawing tool:
 *
 * 1. **A missing figure stays missing.** A cable that does not publish attenuation at 1490 nm
 *    fails validation rather than defaulting to zero, because a zero-loss fibre produces a
 *    budget that says "OK" for a network that will not light.
 * 2. **A number taken from a datasheet says where it came from.** Cable, splitter, OLT and ONT
 *    specs carry `sourceUrl`; a figure with no provenance is a figure nobody can re-check.
 */

const fs = require('fs');
const path = require('path');
const opticWindow = require('./optic-window');

const ROOT = path.join(__dirname, '..');
const DEFAULT_PARTS_DIR = path.join(ROOT, 'parts');

const KINDS = ['cable', 'splitter', 'olt', 'ont', 'transceiver', 'closure', 'connector', 'splice'];
/**
 * The attenuation windows a cable may publish, and the windows a budget may be asked for.
 *
 * The PON carriers are a narrower set (1310 upstream, 1490 or 1550 downstream) and that rule lives
 * in `engine/budget.js`; this list is about what the fibre itself can be asked to carry. 1270 and
 * 1330 are the O-band pair a single-fibre (BiDi) circuit runs on - one end launches 1270 and the
 * other 1330, so a link needs both - and until gh#1041 the catalogue could not even hold them, which
 * is why a 1270 nm optic validated and then threw on the whitelist before any cable was consulted.
 * Both stay ordinary windows: a cable that publishes no figure at the one asked for is still
 * refused by name, never defaulted (SPEC section 8).
 */
const WAVELENGTHS = ['1270', '1310', '1330', '1490', '1550'];
const PON_TYPES = ['gpon', 'xg-pon', 'xgs-pon'];
const POLISHES = ['pc', 'upc', 'apc'];
const CABLE_USES = ['feeder', 'distribution', 'drop', 'indoor'];
const CONSTRUCTIONS = ['loose-tube', 'ribbon', 'tight-buffer'];
const CLOSURE_TYPES = ['nap', 'mufa', 'inline', 'handhole', 'cabinet', 'splitter-box'];
const TERMINATIONS = ['spliced', 'connectorised'];
const MODEL_RE = /^[a-z0-9][a-z0-9._-]*$/;

/**
 * Published optical budget per PON class, in dB (ITU-T G.984.2 for GPON, G.9807.1 for XGS-PON).
 * The OLT spec carries its own `budgetDb`; this table is what a spec is checked against, so a
 * typo in a part file cannot invent a class that does not exist.
 */
const CLASS_BUDGET_DB = {
  'gpon-b+': 28,
  'gpon-c+': 32,
  'gpon-c++': 35,
  'xg-pon-n1': 29,
  'xg-pon-n2': 31,
  'xg-pon-e1': 33,
  'xg-pon-e2': 35,
  'xgs-pon-n1': 29,
  'xgs-pon-n2': 31,
  'xgs-pon-e1': 33,
  'xgs-pon-e2': 35
};

function classBudgetDb(pon, cls) {
  const key = String(pon || '').toLowerCase() + '-' + String(cls || '').toLowerCase();
  const hit = CLASS_BUDGET_DB[key];
  return typeof hit === 'number' ? hit : null;
}

/**
 * The split limit an OLT row publishes, or a refusal naming the figure and the file.
 *
 * `maxSplitRatio` is the deepest splitter cascade a plant on this chassis may carry, and a limit
 * is the one figure where a default is most dangerous: `budget.opticalBudget` read a missing one
 * as `|| 128`, so a 1:128 cascade on a part whose sheet says 1:64 answered `ok` - the part never
 * published 128. `network.capacity` read the same missing field as no limit at all (a comparison
 * against `undefined` is false and `ports * undefined` is null), so the two readers disagreed
 * about one plant. A part file is user work - adding one is dropping `parts/olt/<model>.json`, and
 * `createRegistry` loads a spec that failed validation - so every reader refuses the absent limit
 * with this sentence rather than inventing one (SPEC section 8: a missing figure stays missing).
 *
 * The published bounds are not repeated here: whether 2..128 is a legal catalogue figure is
 * `validatePon`'s question. This reader answers only whether there is a usable number at all.
 */
function splitLimitProblem(olt) {
  const value = olt && olt.maxSplitRatio;
  if (isNum(value) && value >= 2) return null;
  const model = olt && olt.model ? String(olt.model) : 'unknown';
  const shown = value === undefined ? 'missing' : JSON.stringify(value);
  return 'OLT "' + model + '" publishes no maxSplitRatio (it is ' + shown + ') - the deepest '
    + 'splitter cascade a plant may carry is checked against it, and a missing limit is refused '
    + 'rather than read as a deeper one the part never published: add "maxSplitRatio" (a power of '
    + 'two from 2 to 128) to parts/olt/' + model + '.json (node scripts/audit-parts.js names the '
    + 'parts that do not validate)';
}

/** The published limit, or the refusal sentence as a thrown error - see `splitLimitProblem`. */
function splitLimitOf(olt) {
  const problem = splitLimitProblem(olt);
  if (problem) throw new TypeError(problem);
  return olt.maxSplitRatio;
}

/**
 * Why an OLT and an ONT cannot share a plant's fibre, or `null` when they can.
 *
 * A PON's type (`PON_TYPES`: gpon, xg-pon, xgs-pon) belongs to the plant, not to a module - the
 * OLT's launch window, its class budget and the ONT's receive window are the type's own, and a gpon
 * OLT launches downstream at 1490 nm into an xgs-pon ONT that reads 1577 nm. Two readers refuse the
 * pair: `budget.opticalBudget` throws it one row per ONT, and `network.validate` refuses it at the
 * write gate. This sentence is the one both use, so a plant the validator accepts cannot fail in the
 * budget - the drift gh#335 was filed for, one field over.
 *
 * An exact comparison, deliberately: an `xg-pon` ONT under an `xgs-pon` OLT is refused too, because
 * a class and a window are the row's own and no catalogue row carries two PONs. A part with no `pon`
 * is `validatePon`'s error, not this reader's: two absences are equal here.
 */
function ponPairProblem(olt, ont) {
  const a = olt ? olt.pon : undefined;
  const b = ont ? ont.pon : undefined;
  if (a === b) return null;
  return 'the OLT is ' + a + ' and the ONT is ' + b + ' - they cannot share a PON';
}

function isNum(v) { return typeof v === 'number' && isFinite(v); }
function isPosInt(v) { return Number.isInteger(v) && v > 0; }
function isInt(v) { return Number.isInteger(v); }
function isPowerOfTwo(n) { return isPosInt(n) && (n & (n - 1)) === 0; }
function isNonEmptyString(v) { return typeof v === 'string' && v.trim().length > 0; }

/**
 * A part model that is not a model id, read back as the value that arrived.
 *
 * A model is a string (`MODEL_RE`). Everything else used to be *stringified into the lookup*:
 * `{ model: 'gpon-c-plus-8' }` read `"[object Object]"` - a value nobody typed - and
 * `['gpon-c-plus-8']` read `"gpon-c-plus-8"`, a real model reported as one the catalogue does
 * not have. The create's `olt` field was fixed for exactly this (see
 * `test/api-create-olt-shape.test.js`); the plant validator, the auto-design `pon` block and
 * `Registry.get` itself were not. Returns `null` for a non-empty string, else `{ clause, model }`:
 * `clause` reads the value back (`an object with model "x"`, `a list holding "x"`,
 * `a number (8)`) and `model` is the id it carries when it carries exactly one - the value the
 * caller meant, so a refusal can send it back.
 */
function modelShape(value) {
  if (typeof value === 'string') return value === '' ? { clause: 'an empty string', model: null } : null;
  if (Array.isArray(value)) {
    const ids = value.filter(function (v) { return typeof v === 'string' && v !== ''; });
    return {
      clause: 'a list' + (ids.length === 1 ? ' holding ' + JSON.stringify(ids[0]) :
        ids.length > 1 ? ' of ' + ids.length + ' strings' : ''),
      model: ids.length === 1 ? ids[0] : null
    };
  }
  if (value !== null && typeof value === 'object') {
    const carried = typeof value.model === 'string' && value.model !== '' ? value.model : null;
    return { clause: 'an object' + (carried ? ' with model ' + JSON.stringify(carried) : ''), model: carried };
  }
  if (value === null) return { clause: 'null', model: null };
  if (value === undefined) return { clause: 'undefined', model: null };
  if (typeof value === 'number' && !isFinite(value)) return { clause: String(value), model: null };
  return { clause: 'a ' + typeof value + ' (' + JSON.stringify(value) + ')', model: null };
}

/** The remedy a shape refusal ends with: the model the value carries, when it carries one. */
function modelShapeRemedy(shape) {
  return shape.model ? 'send ' + JSON.stringify(shape.model) : 'send the part id from the catalogue';
}

function pushIssue(list, level, field, message) {
  list.push({ level: level, field: field, message: message });
}

function validateCommon(spec, issues) {
  if (!isNonEmptyString(spec.kind)) pushIssue(issues, 'error', 'kind', 'kind is required');
  else if (KINDS.indexOf(spec.kind) === -1) {
    pushIssue(issues, 'error', 'kind', 'unknown kind "' + spec.kind + '" - expected one of ' + KINDS.join(', '));
  }
  if (!isNonEmptyString(spec.model)) pushIssue(issues, 'error', 'model', 'model is required');
  else if (!MODEL_RE.test(spec.model)) {
    pushIssue(issues, 'error', 'model', 'model "' + spec.model + '" must be a lowercase slug (a-z, 0-9, dot, dash, underscore)');
  }
  if (!isNonEmptyString(spec.label)) pushIssue(issues, 'error', 'label', 'label is required (what a user picks from a list)');
  if (spec.tags !== undefined && !Array.isArray(spec.tags)) pushIssue(issues, 'error', 'tags', 'tags must be an array of strings');
}

function validateCable(spec, issues) {
  if (!isPosInt(spec.fiberCount) || spec.fiberCount > 3456) {
    pushIssue(issues, 'error', 'fiberCount', 'fiberCount must be an integer 1..3456');
  }
  const perTube = spec.fibersPerTube === undefined ? 12 : spec.fibersPerTube;
  if (!isInt(perTube) || perTube < 1 || perTube > 24) {
    pushIssue(issues, 'error', 'fibersPerTube', 'fibersPerTube must be an integer 1..24');
  }
  if (spec.construction !== undefined && CONSTRUCTIONS.indexOf(spec.construction) === -1) {
    pushIssue(issues, 'error', 'construction', 'construction must be one of ' + CONSTRUCTIONS.join(', '));
  }
  const att = spec.attenuationDbPerKm;
  if (!att || typeof att !== 'object') {
    pushIssue(issues, 'error', 'attenuationDbPerKm', 'attenuationDbPerKm is required, e.g. {"1310":0.35,"1490":0.22,"1550":0.20}');
  } else {
    let seen = 0;
    for (const key of Object.keys(att)) {
      if (WAVELENGTHS.indexOf(key) === -1) {
        pushIssue(issues, 'error', 'attenuationDbPerKm.' + key, 'unknown wavelength window "' + key + '" - expected one of ' + WAVELENGTHS.join(', '));
        continue;
      }
      if (!isNum(att[key]) || att[key] <= 0 || att[key] > 2) {
        pushIssue(issues, 'error', 'attenuationDbPerKm.' + key, 'attenuation must be a number in (0, 2] dB/km');
      } else {
        seen++;
      }
    }
    if (!seen) pushIssue(issues, 'error', 'attenuationDbPerKm', 'at least one wavelength window with a published figure is required');
  }
  if (spec.use !== undefined) {
    if (!Array.isArray(spec.use) || !spec.use.length) pushIssue(issues, 'error', 'use', 'use must be a non-empty array');
    else spec.use.forEach(function (u) {
      if (CABLE_USES.indexOf(u) === -1) pushIssue(issues, 'error', 'use', 'unknown use "' + u + '" - expected ' + CABLE_USES.join(', '));
    });
  }
  if (spec.drumM !== undefined && (!isPosInt(spec.drumM) || spec.drumM > 10000)) {
    pushIssue(issues, 'error', 'drumM', 'drumM must be an integer 1..10000 metres');
  }
  if (!isNonEmptyString(spec.sourceUrl)) {
    pushIssue(issues, 'error', 'sourceUrl', 'sourceUrl is required: an attenuation figure without provenance cannot be re-checked');
  }
}

function validateSplitter(spec, issues) {
  if (!isPowerOfTwo(spec.ratio) || spec.ratio < 2 || spec.ratio > 128) {
    pushIssue(issues, 'error', 'ratio', 'ratio must be a power of two from 2 to 128');
  }
  const derived = isPowerOfTwo(spec.ratio) ? Math.round(10 * Math.log10(spec.ratio) * 100) / 100 : null;
  if (spec.splitLossDb !== undefined) {
    if (!isNum(spec.splitLossDb) || spec.splitLossDb < 0 || spec.splitLossDb > 30) {
      pushIssue(issues, 'error', 'splitLossDb', 'splitLossDb must be a number in [0, 30]');
    } else if (derived !== null && Math.abs(spec.splitLossDb - derived) > 0.15) {
      pushIssue(issues, 'warn', 'splitLossDb',
        'splitLossDb ' + spec.splitLossDb + ' differs from 10*log10(' + spec.ratio + ') = ' + derived + ' by more than 0.15 dB');
    }
  }
  if (!isNum(spec.excessLossDb) || spec.excessLossDb < 0 || spec.excessLossDb > 3) {
    pushIssue(issues, 'error', 'excessLossDb', 'excessLossDb is required, a number in [0, 3] (PLC 1x8 is typically 0.4-0.8)');
  }
  if (spec.uniformityDb !== undefined && (!isNum(spec.uniformityDb) || spec.uniformityDb < 0 || spec.uniformityDb > 4)) {
    pushIssue(issues, 'error', 'uniformityDb', 'uniformityDb must be a number in [0, 4]');
  }
  if (spec.termination !== undefined && TERMINATIONS.indexOf(spec.termination) === -1) {
    pushIssue(issues, 'error', 'termination', 'termination must be one of ' + TERMINATIONS.join(', '));
  }
  if (!isNonEmptyString(spec.sourceUrl)) {
    pushIssue(issues, 'error', 'sourceUrl', 'sourceUrl is required: INSERTION_LOSS comes from the datasheet, not from arithmetic alone');
  }
}

function validatePon(spec, issues, isOlt) {
  if (PON_TYPES.indexOf(String(spec.pon)) === -1) {
    pushIssue(issues, 'error', 'pon', 'pon must be one of ' + PON_TYPES.join(', '));
  }
  if (isOlt) {
    if (!isNonEmptyString(spec.class)) pushIssue(issues, 'error', 'class', 'class is required (B+, C+, C++, N1, N2, E1, E2)');
    const tableDb = classBudgetDb(spec.pon, spec.class);
    if (spec.class && tableDb === null) {
      pushIssue(issues, 'error', 'class', 'no published budget for ' + spec.pon + ' class "' + spec.class + '"');
    }
    if (!isNum(spec.budgetDb)) {
      pushIssue(issues, 'error', 'budgetDb', 'budgetDb is required' + (tableDb !== null ? ' (the published figure for ' + spec.pon + ' ' + spec.class + ' is ' + tableDb + ' dB)' : ''));
    } else if (tableDb !== null && Math.abs(spec.budgetDb - tableDb) > 0.5) {
      pushIssue(issues, 'warn', 'budgetDb', 'budgetDb ' + spec.budgetDb + ' differs from the published ' + tableDb + ' dB for ' + spec.pon + ' ' + spec.class);
    }
    if (!isPosInt(spec.ports)) pushIssue(issues, 'error', 'ports', 'ports must be a positive integer (PON ports on the OLT)');
    if (!isPowerOfTwo(spec.maxSplitRatio) || spec.maxSplitRatio < 2 || spec.maxSplitRatio > 128) {
      pushIssue(issues, 'error', 'maxSplitRatio', 'maxSplitRatio must be a power of two from 2 to 128');
    }
  }
  if (!isNum(spec.txPowerDbmMin) || !isNum(spec.txPowerDbmMax)) {
    pushIssue(issues, 'error', 'txPowerDbmMin/txPowerDbmMax', 'both transmit power bounds are required');
  } else if (spec.txPowerDbmMin > spec.txPowerDbmMax) {
    pushIssue(issues, 'error', 'txPowerDbmMin', 'txPowerDbmMin must not exceed txPowerDbmMax');
  }
  if (!isNum(spec.rxSensitivityDbm)) pushIssue(issues, 'error', 'rxSensitivityDbm', 'rxSensitivityDbm is required');
  if (!isNum(spec.rxOverloadDbm)) pushIssue(issues, 'error', 'rxOverloadDbm', 'rxOverloadDbm is required');
  if (isNum(spec.rxSensitivityDbm) && isNum(spec.rxOverloadDbm) && spec.rxSensitivityDbm >= spec.rxOverloadDbm) {
    pushIssue(issues, 'error', 'rxSensitivityDbm', 'sensitivity must be below overload (a receiver cannot be deaf and blind at once)');
  }
  if (!isNonEmptyString(spec.sourceUrl)) {
    pushIssue(issues, 'error', 'sourceUrl', 'sourceUrl is required: sensitivity and class budget are datasheet figures');
  }
}

/** An optic: the two ends of an active (point-to-point) link, and the figures its budget needs. */
function validateTransceiver(spec, issues) {
  if (!isPosInt(spec.speedMbps) || spec.speedMbps > 1600000) {
    pushIssue(issues, 'error', 'speedMbps', 'speedMbps must be a positive integer (1000, 10000, 25000, 100000, ...)');
  }
  // A duplex optic publishes one window; a single-fibre (BiDi) one publishes the launch and the
  // receive window as a pair, because each end of such a circuit hears the other end's launch
  // (gh#1006). The rule and its sentences live in `engine/optic-window.ts`, which the budget reads
  // through the same definition - a validator and a reader with two ideas of "this optic's window"
  // is how a row gets accepted here and mispriced there.
  opticWindow.wavelengthIssues(spec).forEach(function (issue) {
    pushIssue(issues, issue.level, issue.field, issue.message);
  });
  if (!isPosInt(spec.reachM) || spec.reachM > 200000) {
    pushIssue(issues, 'error', 'reachM', 'reachM must be a positive integer no more than 200 km');
  }
  if (!isNum(spec.txPowerDbmMin) || !isNum(spec.txPowerDbmMax)) {
    pushIssue(issues, 'error', 'txPowerDbmMin/txPowerDbmMax', 'both launch power bounds are required');
  } else if (spec.txPowerDbmMin > spec.txPowerDbmMax) {
    pushIssue(issues, 'error', 'txPowerDbmMin', 'txPowerDbmMin must not exceed txPowerDbmMax');
  }
  if (!isNum(spec.rxSensitivityDbm)) pushIssue(issues, 'error', 'rxSensitivityDbm', 'rxSensitivityDbm is required');
  if (!isNum(spec.rxOverloadDbm)) pushIssue(issues, 'error', 'rxOverloadDbm', 'rxOverloadDbm is required');
  if (isNum(spec.rxSensitivityDbm) && isNum(spec.rxOverloadDbm) && spec.rxSensitivityDbm >= spec.rxOverloadDbm) {
    pushIssue(issues, 'error', 'rxSensitivityDbm', 'sensitivity must be below overload');
  }
  if (spec.polish !== undefined && POLISHES.indexOf(spec.polish) === -1) {
    pushIssue(issues, 'error', 'polish', 'polish must be one of ' + POLISHES.join(', '));
  }
  if (!isNonEmptyString(spec.sourceUrl)) {
    pushIssue(issues, 'error', 'sourceUrl', 'sourceUrl is required: launch power and sensitivity are datasheet figures');
  }
}

function validateClosure(spec, issues) {
  if (!isPosInt(spec.ports)) pushIssue(issues, 'error', 'ports', 'ports must be a positive integer');
  if (!isInt(spec.spliceCapacity) || spec.spliceCapacity < 0) pushIssue(issues, 'error', 'spliceCapacity', 'spliceCapacity must be a non-negative integer');
  if (spec.type !== undefined && CLOSURE_TYPES.indexOf(spec.type) === -1) {
    pushIssue(issues, 'error', 'type', 'type must be one of ' + CLOSURE_TYPES.join(', '));
  }
}

function validateLossPart(spec, issues, kind) {
  if (!isNum(spec.lossDb) || spec.lossDb < 0 || spec.lossDb > 1) {
    pushIssue(issues, 'error', 'lossDb', 'lossDb is required, a number in [0, 1] dB');
  }
  if (spec.maxLossDb !== undefined && (!isNum(spec.maxLossDb) || spec.maxLossDb < (spec.lossDb || 0))) {
    pushIssue(issues, 'error', 'maxLossDb', 'maxLossDb must be a number at or above lossDb');
  }
  if (kind === 'connector' && spec.polish !== undefined && POLISHES.indexOf(spec.polish) === -1) {
    pushIssue(issues, 'error', 'polish', 'polish must be one of ' + POLISHES.join(', '));
  }
}

/** Validate one spec on its own terms. Returns `{ ok, errors, warnings, issues }`. */
function validateSpec(spec) {
  const issues = [];
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { ok: false, errors: ['spec is not an object'], warnings: [], issues: [{ level: 'error', field: '', message: 'spec is not an object' }] };
  }
  validateCommon(spec, issues);
  switch (spec.kind) {
    case 'cable': validateCable(spec, issues); break;
    case 'splitter': validateSplitter(spec, issues); break;
    case 'olt': validatePon(spec, issues, true); break;
    case 'ont': validatePon(spec, issues, false); break;
    case 'closure': validateClosure(spec, issues); break;
    case 'transceiver': validateTransceiver(spec, issues); break;
    case 'connector':
    case 'splice': validateLossPart(spec, issues, spec.kind); break;
    default: break;
  }
  const errors = issues.filter(function (i) { return i.level === 'error'; }).map(function (i) { return i.field + ': ' + i.message; });
  const warnings = issues.filter(function (i) { return i.level === 'warn'; }).map(function (i) { return i.field + ': ' + i.message; });
  return { ok: errors.length === 0, errors: errors, warnings: warnings, issues: issues };
}

/**
 * The words a search box query is made of, lowercased.
 *
 * Splitting is the whole of the grammar: a word is a run of non-whitespace, so a trailing space, a
 * double space or a tab between words leaves no empty word behind (`'  '` is no words, which is the
 * whole catalogue) and a model with a hyphen in it stays one word. A comma is not a separator on
 * purpose - `1x8, sca` is a query with a comma in it, and punctuation is not grammar this box reads.
 */
function searchWords(term) {
  return String(term || '').toLowerCase().split(/\s+/).filter(function (word) { return word !== ''; });
}

function searchKey(spec) {
  // Cached on the spec object rather than on a name->key map: the key is a property of the part,
  // and recomputing it per keystroke over the whole catalogue is the difference between a search
  // that keeps up with typing and one that does not.
  if (!spec._search) {
    spec._search = [spec.model, spec.label, spec.vendor, (spec.tags || []).join(' ')]
      .filter(Boolean).join(' ').toLowerCase();
  }
  return spec._search;
}

/**
 * "a cable", "an olt" - the article a sentence needs before a kind name.
 *
 * The eight kinds are two vowel-initial (`olt`, `ont`) and six consonant-initial, so a single "a"
 * reads "a olt" in two of the eight cases this sentence is written for.
 */
function kindArticle(kind) {
  return (/^[aeiou]/i.test(kind) ? 'an ' : 'a ') + kind;
}

/** "an ont", "a cable or a splice", "a, b or c" - one list, in the register these sentences use. */
function articleList(kinds) {
  if (kinds.length === 1) return kindArticle(kinds[0]);
  if (kinds.length === 2) return kindArticle(kinds[0]) + ' or ' + kindArticle(kinds[1]);
  return kinds.slice(0, -1).map(kindArticle).join(', ') + ' or ' + kindArticle(kinds[kinds.length - 1]);
}

class Registry {
  constructor(specs) {
    this.byKind = {};
    for (const kind of KINDS) this.byKind[kind] = new Map();
    this.problems = [];
    for (const spec of specs || []) {
      const check = validateSpec(spec);
      if (!check.ok) {
        this.problems.push({ model: spec && spec.model, kind: spec && spec.kind, errors: check.errors, warnings: check.warnings });
      }
      if (spec && KINDS.indexOf(spec.kind) !== -1 && spec.model) {
        this.byKind[spec.kind].set(spec.model, spec);
      }
    }
  }

  has(kind, model) { return this.byKind[kind] ? this.byKind[kind].has(model) : false; }

  /**
   * Every kind whose catalogue holds `model`, in `KINDS` order.
   *
   * The catalogue is eight directories keyed by kind, and an id is unique only within one: nothing in
   * the engine stops one string existing as both a cable and a splice. A refusal that names "the kind"
   * therefore names a list, not an assumption, and a model that is not a string holds no kind at all.
   */
  kindsOf(model) {
    if (typeof model !== 'string') return [];
    const held = [];
    for (const kind of KINDS) {
      if (this.byKind[kind].has(model)) held.push(kind);
    }
    return held;
  }

  /**
   * The clause that turns "no such part" into "that part is the wrong kind", or `''`.
   *
   * A lookup names a model *and* a kind, and a caller who swaps the kind was answered as if the model
   * did not exist: `get('olt', 'gpon-ont-1ge')` said `unknown olt model ...` and spent its remedy on
   * the OLT catalogue, while the part the caller typed is one directory across. The spelling is not
   * the fault, so the sentence says which kind holds it. `asked` is one kind or the several kinds a
   * node type accepts; a kind the model is held under is never part of the "not" list,
   * because a model that is also one of the asked kinds is returned by `get`, not refused.
   */
  wrongKindClause(model, asked) {
    const askedKinds = Array.isArray(asked) ? asked : [asked];
    const held = this.kindsOf(model).filter(function (kind) { return askedKinds.indexOf(kind) === -1; });
    if (!held.length) return '';
    return ' - that model is ' + articleList(held) + ', not ' + articleList(askedKinds) +
      ': the part exists under another kind, so the kind is what is wrong here, not the model';
  }

  /**
   * The " - known models: ..." tail of an unknown-model refusal (SPEC §8), for one kind or for the
   * several kinds one node type accepts.
   *
   * One definition on purpose. It lived inside `get()` only, so every other refusal for the same fact
   * - the plant validator's `span "s1" uses unknown cable model ...`, which is the sentence `/ops`,
   * `PUT` and the printed plan show, and the BOM's copy of it - named no models at all, and a planner
   * with a mistyped model had no remedy in the answer. SPEC §8: "naming the models that do exist, up
   * to eight of them in plain string order ... then `, ...` when the catalogue holds more". Plain
   * string order is `sort()`, so `g652d-loose-144` comes before `g652d-loose-24`.
   */
  knownModelsTail(kinds) {
    const list = Array.isArray(kinds) ? kinds : [kinds];
    const seen = new Set();
    for (const kind of list) {
      const table = this.byKind[kind];
      if (!table) throw new Error('unknown part kind "' + kind + '" - expected one of ' + KINDS.join(', '));
      for (const model of table.keys()) seen.add(model);
    }
    const known = Array.from(seen).sort();
    if (!known.length) return ' - the ' + list.join('/') + ' catalogue is empty';
    return ' - known models: ' + known.slice(0, 8).join(', ') + (known.length > 8 ? ', ...' : '');
  }

  get(kind, model) {
    const table = this.byKind[kind];
    if (!table) throw new Error('unknown part kind "' + kind + '" - expected one of ' + KINDS.join(', '));
    // A model is a string. A lookup with anything else stringified it into a key: `[object Object]`
    // for an object, and the model itself for a list - the same defect the plant validator and the
    // design's `pon` block are refused for, so the one sentence that names the fact lives here too.
    const shape = modelShape(model);
    if (shape) {
      throw new Error('the ' + kind + ' model is the part id itself, a string, and this is ' + shape.clause +
        ' - ' + modelShapeRemedy(shape) + this.knownModelsTail(kind));
    }
    const spec = table.get(model);
    if (!spec) throw new Error('unknown ' + kind + ' model "' + model + '"' +
        this.wrongKindClause(model, kind) + this.knownModelsTail(kind));
    return spec;
  }

  all(kind) {
    const table = this.byKind[kind];
    if (!table) throw new Error('unknown part kind "' + kind + '"');
    return Array.from(table.values()).sort(function (a, b) { return a.label < b.label ? -1 : a.label > b.label ? 1 : 0; });
  }

  /**
   * Every part whose key holds every word of the query, in any order and at any distance.
   *
   * The query used to be one substring of the key, so two words were found only when they happened
   * to sit next to each other in the key's own order: `nokia fx` answered nothing while `fx nokia`
   * answered nine parts, `huawei 16` nothing while the same two words in the key's order matched
   * three, and `1x8 sca` nothing while `sca 1x8` matched one (gh#870). A planner types the words
   * they are thinking of - a vendor then a port count, a ratio then a polish - and was told the
   * catalogue held no such part on a query whose every word is in it.
   *
   * The words are ANDed, never ORed: widening to "either word" would answer a query with parts that
   * match one of them, which reads as an answer to a question nobody asked. They need not be
   * adjacent, because a part is found by its key and not by a phrase - `alpha labs` finds a part
   * whose vendor is that and whose model mentions neither word side by side. One word, an empty
   * query and a whitespace-only one answer exactly what they did.
   */
  search(term, kind) {
    const words = searchWords(term);
    const kinds = kind ? [kind] : KINDS;
    const out = [];
    for (const k of kinds) {
      for (const spec of this.byKind[k].values()) {
        if (!words.length) { out.push(spec); continue; }
        const key = searchKey(spec);
        let all = true;
        for (const word of words) {
          if (key.indexOf(word) === -1) { all = false; break; }
        }
        if (all) out.push(spec);
      }
    }
    return out;
  }

  counts() {
    const byKind = {};
    let total = 0;
    for (const kind of KINDS) {
      byKind[kind] = this.byKind[kind].size;
      total += byKind[kind];
    }
    return { total: total, byKind: byKind };
  }

  /** Registry-level problems: unreadable files, duplicate models across files, invalid specs. */
  validate() {
    return { ok: this.problems.length === 0, problems: this.problems };
  }
}

function readJson(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error('invalid JSON in ' + file + ': ' + err.message);
  }
}

/**
 * Load every `parts/<kind>/*.json`. `kind` on the spec must agree with the directory: a splitter
 * filed under `parts/cable/` would otherwise appear in the cable picker and be cabled as fibre.
 */
function loadSpecs(dir) {
  const specDir = dir || DEFAULT_PARTS_DIR;
  const specs = [];
  const problems = [];
  if (!fs.existsSync(specDir)) return { specs: specs, problems: [{ model: null, errors: ['parts directory not found: ' + specDir] }] };

  for (const entry of fs.readdirSync(specDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (KINDS.indexOf(entry.name) === -1) {
      problems.push({ model: null, errors: ['parts/' + entry.name + ' is not a known kind - expected one of ' + KINDS.join(', ')] });
      continue;
    }
    const kindDir = path.join(specDir, entry.name);
    for (const file of fs.readdirSync(kindDir).sort()) {
      if (!file.endsWith('.json')) continue;
      const full = path.join(kindDir, file);
      let spec;
      try {
        spec = readJson(full);
      } catch (err) {
        problems.push({ model: file, errors: [err.message] });
        continue;
      }
      if (spec.kind !== entry.name) {
        problems.push({ model: spec.model || file, errors: ['parts/' + entry.name + '/' + file + ': kind "' + spec.kind + '" does not match its directory'] });
        continue;
      }
      const expectedModel = file.replace(/\.json$/, '');
      if (spec.model && spec.model !== expectedModel) {
        problems.push({ model: spec.model, errors: ['parts/' + entry.name + '/' + file + ': model "' + spec.model + '" does not match the filename'] });
      }
      specs.push(spec);
    }
  }

  const seen = new Map();
  for (const spec of specs) {
    const key = spec.kind + '/' + spec.model;
    if (seen.has(key)) problems.push({ model: spec.model, kind: spec.kind, errors: ['duplicate model ' + key + ' (also in ' + seen.get(key) + ')'] });
    else seen.set(key, spec.kind + '/' + spec.model);
  }
  return { specs: specs, problems: problems };
}

function createRegistry(dir) {
  const loaded = loadSpecs(dir);
  const registry = new Registry(loaded.specs);
  registry.problems = loaded.problems.concat(registry.problems);
  registry.validate = function () { return { ok: this.problems.length === 0, problems: this.problems }; };
  return registry;
}

module.exports = {
  KINDS: KINDS,
  WAVELENGTHS: WAVELENGTHS,
  PON_TYPES: PON_TYPES,
  CLASS_BUDGET_DB: CLASS_BUDGET_DB,
  DEFAULT_PARTS_DIR: DEFAULT_PARTS_DIR,
  classBudgetDb: classBudgetDb,
  ponPairProblem: ponPairProblem,
  splitLimitOf: splitLimitOf,
  splitLimitProblem: splitLimitProblem,
  modelShape: modelShape,
  modelShapeRemedy: modelShapeRemedy,
  validateSpec: validateSpec,
  Registry: Registry,
  createRegistry: createRegistry,
  loadSpecs: loadSpecs
};
