/**
 * The Signal tab's view of a budget: one ODN, two directions.
 *
 * A PON is two links over the same glass - the OLT launching into the ONT at 1490 nm, and the ONT
 * launching into the OLT at 1310 nm - and the two disagree exactly where it costs money: a C+ card
 * behind 11.53 dB of ODN is `ok` downstream (with the launch-window warning and a 4 dB pad) and
 * `fail` upstream, -11.22 dBm onto a receiver whose overload is -12 dBm (#185). The tab asked for the
 * default direction alone, so the surface that exists to answer "is this plant audible" answered half
 * the question.
 *
 * The join and the row wording live here rather than inside the builder for the reason `dom.js`
 * exists: a rule buried in a render function can only be asserted by grepping the render function.
 * This one is a value in and a value out, and the test drives it with the payloads the server really
 * answers.
 *
 * `footnotes` is the "why this verdict" list: the `marginalReason` sentence the engine builds so no
 * caller rebuilds the subtraction by hand, plus the `warnings` list. The card rendered `warnings`
 * alone, so a marginal budget - `reasons: []` by definition, and usually no warning either - read as
 * `MARGINAL` with nothing said about which figure was tight (gh#790).
 *
 * Works in the browser (`GFSignal`) and in Node (`module.exports`), like `auto.ts` and `scene.js`.
 */
interface SignalRoot { [key: string]: unknown }

/** The fields of a budget result this view reads; `pointToPoint` and `opticalBudget` both carry them. */
interface BudgetResult {
  verdict: string;
  direction: string;
  wavelength: string | number;
  rxPowerDbm: number;
  sensitivityDbm: number;
  overloadDbm: number;
  headroomDb: number;
  marginDb: number;
  odnLossDb: number;
  budgetDb: number;
  /** Absent on an active pair: its budget is the optic pair's, not an ODN class. */
  pon?: string;
  oltClass?: string;
  classHeadroomDb: number;
  cascadeRatio: number;
  /** The sentence naming the figure a `marginal` verdict is tight on, or null. */
  marginalReason?: string | null;
  warnings?: readonly string[];
}

/** One budget row as `/budget` answers it: the ONT id, its label, or the reason it could not run. */
interface BudgetRow {
  ont: string;
  name?: string | null;
  error?: string;
  result?: BudgetResult | null;
}

/** One note under a direction card: what kind it is, and the engine's words. */
interface Footnote {
  /** `marginal` for the band verdict's reason, `warning` for a launch-window / overload line. */
  kind: string;
  text: string;
}

/** A plotted direction card: the downstream rows, joined to the upstream pass on the ONT id. */
interface SignalCard {
  ont: string;
  name: string | null;
  error: string | null;
  down: BudgetResult | null;
  up: BudgetResult | null;
  upError: string | null;
}

(function (root: SignalRoot | undefined, factory: () => unknown): void {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else if (root) root.GFSignal = api;
})(typeof self !== 'undefined' ? (self as unknown as SignalRoot) : undefined, function () {
  'use strict';

  /** The heading of one direction: the engine's own words for it, never a constant of ours. */
  function title(result: BudgetResult): string {
    return (result.direction === 'up' ? 'Upstream' : 'Downstream') + ' · ' + result.wavelength + ' nm';
  }

  /**
   * The figures one direction's verdict was made from, as `[label, value]` pairs.
   *
   * The class row is a PON row. An active pair is budgeted by `budget.pointToPoint`, which carries no
   * `pon` and no `oltClass` - its budget is the optic pair's, not an ODN class - and asking it for
   * one printed `ODN loss 0.35 dB of 9.8 dB undefined undefined` on every head-end plant.
   */
  function rows(result: BudgetResult): string[][] {
    const out: string[][] = [
      ['Rx power', result.rxPowerDbm + ' dBm'],
      ['Sensitivity', result.sensitivityDbm + ' dBm (overload ' + result.overloadDbm + ')'],
      ['Headroom', result.headroomDb + ' dB (margin ' + result.marginDb + ')']
    ];
    out.push(['ODN loss', result.pon
      ? result.odnLossDb + ' dB of ' + result.budgetDb + ' dB ' + result.pon + ' ' + result.oltClass
      : result.odnLossDb + ' dB of ' + result.budgetDb + ' dB']);
    out.push(['Class headroom', result.classHeadroomDb + ' dB']);
    out.push(['Cascade', '1:' + result.cascadeRatio]);
    return out;
  }

  /**
   * The notes under one direction card: why a `marginal` verdict is marginal, and every warning.
   *
   * `reasons` is deliberately not read here: it is the `fail` list and the card already prints it.
   * A `marginal` verdict carries `reasons: []` by definition, so before this the band verdict had a
   * sentence in the payload and none on screen - the engine's `marginalReason` never reached the
   * page (gh#790). A null or absent sentence stays absent: the card does not invent one.
   */
  function footnotes(result: BudgetResult): Footnote[] {
    const out: Footnote[] = [];
    if (result.verdict === 'marginal' &&
        typeof result.marginalReason === 'string' && result.marginalReason) {
      out.push({ kind: 'marginal', text: result.marginalReason });
    }
    for (const warning of result.warnings || []) out.push({ kind: 'warning', text: warning });
    return out;
  }

  /**
   * Join the two passes onto the downstream rows.
   *
   * The downstream pass is the row list: it is the set of ONTs, in the plant's order. An upstream
   * row is matched by ONT id and rides on its card.
   *
   * - An ONT that cannot be budgeted at all carries `error` downstream, and that is a fault in the
   *   path, not in one direction: the upstream pass fails on the same path. `up` and `upError` stay
   *   null so the card says it once.
   * - An upstream pass that returned nothing (`upRows` null, or a shorter list) leaves `up` null on
   *   the cards it did not answer, rather than inventing a verdict for them.
   */
  function merge(downRows: readonly BudgetRow[] | null | undefined,
    upRows: readonly BudgetRow[] | null | undefined): SignalCard[] {
    const upstream = new Map<string, BudgetRow>();
    for (const row of upRows || []) upstream.set(String(row.ont), row);
    return (downRows || []).map(function (row: BudgetRow): SignalCard {
      const other = upstream.get(String(row.ont)) || null;
      const broken = !!row.error;
      return {
        ont: row.ont,
        name: row.name === undefined ? null : row.name,
        error: row.error || null,
        down: broken ? null : (row.result || null),
        up: broken || !other || !other.result ? null : other.result,
        upError: broken || !other || !other.error ? null : other.error
      };
    });
  }

  return { title: title, rows: rows, footnotes: footnotes, merge: merge };
});
