/**
 * Which window an optic launches on, and which it hears on - the rule a pair is tested against.
 *
 * A duplex optic publishes one window, `wavelengthNm`, and uses it both ways: a 10GBASE-LR SFP+
 * launches at 1310 nm and hears at 1310 nm, and the same number is the cable-attenuation key the
 * budget looks the span up under. Every row in `parts/transceiver/` is that shape, which is why one
 * field was enough.
 *
 * A single-fibre (BiDi) optic cannot state it once. 1000BASE-BX10-U launches at 1310 nm and hears at
 * 1490 nm; its partner at the far end is the mirror image, and both ride one strand. Such a row
 * publishes `txWavelengthNm` and `rxWavelengthNm` *instead of* `wavelengthNm`, and the pairing rule
 * becomes cross-handed: the head-end launch must land on the customer's receive window and the
 * customer's launch on the head-end's. `pointToPoint` refused that working pair with "the optics are
 * on different wavelengths (1310 and 1490 nm) - they cannot hear each other", a sentence that is
 * false for the one pair it names, and the one link topology the planner had no answer for (gh#1006).
 *
 * **Two shapes, never both.** A row carrying `wavelengthNm` beside the pair would answer "which
 * window is this optic's" twice, and the two answers can disagree - the drift gh#157 warns about,
 * living in the catalogue instead of the code. `wavelengthIssues` is the validator's half of that
 * rule and `of` is the reader's, so a row that breaks it is refused by the same sentence on both
 * sides rather than accepted by one and mispriced by the other.
 *
 * Nothing here does arithmetic. Which optic launches depends on the budget's `direction`, and
 * `pointToPoint` asks this module for the launch window of the optic that is actually transmitting.
 */

/** The usable window of single-mode fibre, nm - the bounds `engine/parts.js` validates against. */
const WINDOW_MIN_NM = 1260;
const WINDOW_MAX_NM = 1675;

export interface OpticWindows {
  /** The window this optic launches on - the one its cable's attenuation is priced at. */
  tx: number;
  /** The window it hears on: its own for a duplex optic, its partner's for a single-fibre one. */
  rx: number;
}

/** A validator issue, in the shape `engine/parts.js` pushes onto its issue list. */
export interface OpticWindowIssue {
  level: 'error';
  field: string;
  message: string;
}

/** The fields read here. `unknown` because the callers are parsed JSON and unmigrated JavaScript. */
interface WindowFields {
  model?: unknown;
  wavelengthNm?: unknown;
  txWavelengthNm?: unknown;
  rxWavelengthNm?: unknown;
}

function fieldsOf(spec: unknown): WindowFields {
  return typeof spec === 'object' && spec !== null ? (spec as WindowFields) : {};
}

function isWindow(value: unknown): value is number {
  return typeof value === 'number' && isFinite(value) && value >= WINDOW_MIN_NM && value <= WINDOW_MAX_NM;
}

/** The row's model for a sentence; a spec with no readable model is named "unknown", not dropped. */
function modelLabel(spec: unknown): string {
  const model = fieldsOf(spec).model;
  return typeof model === 'string' && model ? model : 'unknown';
}

const WINDOW_RANGE = ' must be a number in [' + WINDOW_MIN_NM + ', ' + WINDOW_MAX_NM +
  '] - the usable window of single-mode fibre';

/**
 * Everything wrong with a row's window fields, as the catalogue validator words it.
 *
 * An **absent** figure is an error, never a default: an optic with no window has no cable
 * attenuation to look up, and a reader that borrowed one would price the span at a window the part
 * never published (SPEC section 8 - a missing figure stays missing).
 */
export function wavelengthIssues(spec: unknown): OpticWindowIssue[] {
  const fields = fieldsOf(spec);
  const issues: OpticWindowIssue[] = [];
  const duplex = fields.wavelengthNm !== undefined;
  const tx = fields.txWavelengthNm !== undefined;
  const rx = fields.rxWavelengthNm !== undefined;

  if (!duplex && !tx && !rx) {
    issues.push({ level: 'error', field: 'wavelengthNm', message: 'wavelengthNm is required (or txWavelengthNm and rxWavelengthNm for a single-fibre optic) - a link is budgeted at the window it launches on' });
    return issues;
  }
  if (duplex && (tx || rx)) {
    issues.push({ level: 'error', field: 'wavelengthNm', message: 'wavelengthNm and txWavelengthNm/rxWavelengthNm are two shapes for one fact - publish wavelengthNm for a duplex optic, or the pair for a single-fibre one, never both' });
    return issues;
  }
  if (tx && !rx) {
    issues.push({ level: 'error', field: 'rxWavelengthNm', message: 'rxWavelengthNm is required beside txWavelengthNm - a single-fibre optic hears on the window its partner launches at' });
  }
  if (rx && !tx) {
    issues.push({ level: 'error', field: 'txWavelengthNm', message: 'txWavelengthNm is required beside rxWavelengthNm - the launch window picks the cable attenuation and is half the pairing test' });
  }
  if (fields.wavelengthNm !== undefined && !isWindow(fields.wavelengthNm)) {
    issues.push({ level: 'error', field: 'wavelengthNm', message: 'wavelengthNm' + WINDOW_RANGE });
  }
  if (tx && !isWindow(fields.txWavelengthNm)) {
    issues.push({ level: 'error', field: 'txWavelengthNm', message: 'txWavelengthNm' + WINDOW_RANGE });
  }
  if (rx && !isWindow(fields.rxWavelengthNm)) {
    issues.push({ level: 'error', field: 'rxWavelengthNm', message: 'rxWavelengthNm' + WINDOW_RANGE });
  }
  // One window in both directions is a duplex optic written the long way, and it is also a strand
  // that would have to carry both launches at once: two ends on 1310 nm cannot be a single-fibre
  // pair, so the row is refused with the shape that is actually meant.
  if (isWindow(fields.txWavelengthNm) && isWindow(fields.rxWavelengthNm) &&
      fields.txWavelengthNm === fields.rxWavelengthNm) {
    issues.push({ level: 'error', field: 'txWavelengthNm', message: 'txWavelengthNm and rxWavelengthNm are the same ' + fields.txWavelengthNm + ' nm window - that is a duplex optic, so publish wavelengthNm instead' });
  }
  return issues;
}

/**
 * The two windows of a row, or a refusal naming what it publishes.
 *
 * The refusal is the validator's own sentence, because `pointToPoint` must not price a row the
 * catalogue would reject: a hand-built `Registry` (every test fixture, and any caller that skips
 * `loadSpecs`) can hand it a row with no window at all, and `String(undefined)` used to be accepted
 * here as a wavelength.
 */
export function of(spec: unknown): OpticWindows {
  const issues = wavelengthIssues(spec);
  if (issues.length) {
    throw new TypeError('transceiver "' + modelLabel(spec) + '" cannot form a link: ' + issues[0].message);
  }
  const fields = fieldsOf(spec);
  if (isWindow(fields.txWavelengthNm) && isWindow(fields.rxWavelengthNm)) {
    return { tx: fields.txWavelengthNm, rx: fields.rxWavelengthNm };
  }
  if (isWindow(fields.wavelengthNm)) {
    return { tx: fields.wavelengthNm, rx: fields.wavelengthNm };
  }
  // Unreachable while `wavelengthIssues` and this reader share one definition of a window; kept so
  // the return type is a fact rather than a cast.
  throw new TypeError('transceiver "' + modelLabel(spec) + '" publishes no window a link can be budgeted at');
}

/**
 * Why these two optics cannot hear each other, or `null` when they can.
 *
 * The test is cross-handed in both directions: `headEnd.tx === cpe.rx` and `cpe.tx === headEnd.rx`.
 * For a duplex pair that is the old `headEnd.wavelengthNm === cpe.wavelengthNm` test twice over, so
 * nothing about it changes; for a BiDi pair it is the only test that is true.
 *
 * Two duplex optics on different windows keep the sentence the catalogue has always printed, because
 * it is right for them ("different wavelengths" names the two figures the caller wrote). A pair where
 * either end publishes a receive window gets a sentence that states both ends, since "they are on
 * different wavelengths" would be false for two -U optics: identical rows, crossed the wrong way.
 */
export function pairProblem(headEnd: unknown, cpe: unknown): string | null {
  const a = of(headEnd);
  const b = of(cpe);
  if (a.tx === b.rx && b.tx === a.rx) return null;
  const aDuplex = a.tx === a.rx;
  const bDuplex = b.tx === b.rx;
  if (aDuplex && bDuplex) {
    return 'the optics are on different wavelengths (' + a.tx + ' and ' + b.tx + ' nm) - they cannot hear each other';
  }
  return 'the optics cannot hear each other: the head-end optic "' + modelLabel(headEnd) + '" transmits at ' +
    a.tx + ' nm and hears at ' + a.rx + ' nm, the customer optic "' + modelLabel(cpe) + '" transmits at ' +
    b.tx + ' nm and hears at ' + b.rx + ' nm - a link needs each receiver on the other end\'s transmit window';
}
