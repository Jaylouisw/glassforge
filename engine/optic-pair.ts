/**
 * Why two optics cannot form a link, or `null` when they can - the rule both the budget and the
 * write gate ask.
 *
 * An active plant is one optic pair at each customer, and the pair has two independent ways to fail:
 *
 *   rate    the two ends must run at the same bit rate - a 1000 Mb/s optic cannot read a 10 000 Mb/s
 *           one, whatever the window;
 *   window  each receiver must sit on the other end's launch window. `engine/optic-window.ts` owns
 *           that half, because a duplex optic publishes one window and a single-fibre (BiDi) one
 *           publishes a transmit/receive pair, and the test is cross-handed for the second shape.
 *
 * This module adds nothing to either rule; it is the place the pair is *composed*, so
 * `budget.pointToPoint` and `network.validate` cannot disagree about which plants can light. gh#1014
 * is the drift that composition prevents: the budget refused a rate or window mismatch per ONT while
 * the gate answered `errors: []`, the plant saved, and the printed plan and cable BOM described a
 * circuit that could not light.
 *
 * Rate first, then window - the order `pointToPoint` has always raised them in, and the order its
 * sentences are pinned in. A pair wrong both ways answers the rate fault, which is the larger one.
 */

import { pairProblem as windowProblem } from './optic-window';

/** The one field read here. `unknown` because callers are parsed JSON and unmigrated JavaScript. */
interface RateFields {
  speedMbps?: unknown;
}

function fieldsOf(spec: unknown): RateFields {
  return typeof spec === 'object' && spec !== null ? (spec as RateFields) : {};
}

/**
 * The pair's refusal for these two ends, or `null`.
 *
 * An absent `speedMbps` on both ends compares equal, exactly as it does in `pointToPoint`: a part
 * with no rate is the catalogue validator's error (`parts.validateSpec`), not this reader's, and two
 * absences are not a mismatch.
 */
export function linkProblem(headEnd: unknown, cpe: unknown): string | null {
  const a = fieldsOf(headEnd).speedMbps;
  const b = fieldsOf(cpe).speedMbps;
  if (a !== b) {
    return 'the optics run at different rates (' + String(a) + ' and ' + String(b) +
      ' Mb/s) - they cannot form a link';
  }
  return windowProblem(headEnd, cpe);
}
