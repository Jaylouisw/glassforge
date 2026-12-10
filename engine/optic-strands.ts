/**
 * How many strands one active circuit crosses: **one** for a single-fibre (BiDi) pair, **two** for a
 * duplex pair - the fibre count both the link planner and the auto-designer buy cable on.
 *
 * A duplex optic launches and hears on one window (`wavelengthNm`), so a circuit is a strand each way
 * and the cable carries two. A single-fibre optic launches on one window and hears on the other, and
 * both directions ride the same strand (`engine/optic-window.ts`), so the circuit is one fibre and a
 * two-fibre purchase is a cable the crew cannot justify. `engine/link.js` learned this in gh#1020 -
 * a 1G BiDi circuit was billed two splices a joint and two-fibre drop cable - and `engine/design.js`
 * did not: an active design over a BX10-U/-D pair bought `g657a2-drop-2`, listed two strands on every
 * home-run span and counted two fibre-metres per metre in the objective that ranks the candidates.
 *
 * The rule reads the pair's own windows rather than a table of models, because the catalogue is where
 * optics are added and a model list drifts the day a vendor is onboarded. Both ends must be
 * single-fibre: a mixed pair cannot light at all (`optic-pair.ts` refuses it), and answering "one
 * strand" for a pair the budget is about to refuse would hide the fault behind a cheap BOM.
 *
 * An unreadable or unknown row answers **two**, the duplex default, for the reason `link.js` has
 * always given: the budget reports an unknown optic with its own sentence naming the models that
 * exist, and a fibre count is the wrong place to surface it. A pair of duplex optics is also two, so
 * every design that worked before this module existed is unchanged.
 */

import { of } from './optic-window';

/**
 * The part of a parts registry this rule reads. Declared locally because the callers are unmigrated
 * JavaScript (`engine/design.js`, `engine/link.js`), exactly as `engine/optic-window.ts` reaches its
 * specs - `require()` plus a local interface, never `any`.
 */
export interface TransceiverRegistry {
  has(kind: string, model: unknown): boolean;
  get(kind: string, model: unknown): unknown;
}

/** Two, the duplex answer, for a pair this rule cannot read. */
const DUPLEX_STRANDS = 2;

/**
 * The strands a circuit crosses, and whether that is a fact about the pair or the duplex fallback.
 *
 * `stated` is what a caller with its own fibre count needs: the floor below which a circuit cannot
 * be bought. `strands` is 2 for every pair this reader cannot read - an unknown model, a row with no
 * window, a mixed duplex/single-fibre pair - because those are the budget's refusals to raise with
 * their own sentences ("unknown transceiver model …", "the optics cannot hear each other: …"), and a
 * fibre count is the wrong place to report a pair that does not light. A pair that *does* state its
 * shape states it once: 1 for a single-fibre pair, 2 for a duplex one.
 *
 * `engine/link.js` reads this rather than `strandsFor` where the answer decides a refusal, because
 * the fallback and the fact must not be the same number there: `{"fibres": 1}` on two duplex optics
 * answered `ok: true`, billing one splice at a joint that crosses two strands and buying one-fibre
 * drop cable for two-way traffic (gh#1038). On a BiDi pair, or a pair the budget is about to refuse,
 * the floor is `stated: false` and the caller's count is left alone.
 */
export interface StrandReading {
  /** The strands the pair crosses: 1 for a single-fibre pair, 2 for a duplex one or a fallback. */
  strands: 1 | 2;
  /** True only when both rows are readable and of one shape - 1 or 2 is then this pair's own. */
  stated: boolean;
}

/** The pair's strands, and whether the figure is stated or the duplex fallback. */
export function readStrands(headEndModel: unknown, cpeModel: unknown, registry: TransceiverRegistry): StrandReading {
  try {
    if (!registry.has('transceiver', headEndModel) || !registry.has('transceiver', cpeModel)) {
      return { strands: DUPLEX_STRANDS, stated: false };
    }
    const headEnd = of(registry.get('transceiver', headEndModel));
    const cpe = of(registry.get('transceiver', cpeModel));
    const headEndSingle = headEnd.tx !== headEnd.rx;
    const cpeSingle = cpe.tx !== cpe.rx;
    // A mixed pair cannot light at all (`optic-window.ts` refuses it), so it states no count: the
    // budget's sentence about the two windows is the one the caller needs, not "two strands".
    if (headEndSingle !== cpeSingle) return { strands: DUPLEX_STRANDS, stated: false };
    return headEndSingle ? { strands: 1, stated: true } : { strands: DUPLEX_STRANDS, stated: true };
  } catch {
    // An optic with no readable window is `optic-pair`'s refusal to raise, not this reader's.
    return { strands: DUPLEX_STRANDS, stated: false };
  }
}

/**
 * The strands a circuit between these two optic models crosses: 1 when both ends are single-fibre,
 * 2 otherwise - the duplex answer for a pair this reader cannot read, as before (gh#1020).
 */
export function strandsFor(headEndModel: unknown, cpeModel: unknown, registry: TransceiverRegistry): 1 | 2 {
  return readStrands(headEndModel, cpeModel, registry).strands;
}
