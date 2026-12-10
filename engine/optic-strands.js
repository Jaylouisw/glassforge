"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.strandsOf = strandsOf;
exports.strandsFor = strandsFor;
const optic_window_1 = require("./optic-window");
/** Two, the duplex answer, for a pair this rule cannot read. */
const DUPLEX_STRANDS = 2;
/**
 * The strands a circuit between these two optic models crosses, and the shape it read them as.
 */
function strandsOf(headEndModel, cpeModel, registry) {
    try {
        if (!registry.has('transceiver', headEndModel) || !registry.has('transceiver', cpeModel)) {
            return { strands: DUPLEX_STRANDS, shape: 'unknown' };
        }
        const headEnd = (0, optic_window_1.of)(registry.get('transceiver', headEndModel));
        const cpe = (0, optic_window_1.of)(registry.get('transceiver', cpeModel));
        const headEndSingle = headEnd.tx !== headEnd.rx;
        const cpeSingle = cpe.tx !== cpe.rx;
        if (headEndSingle && cpeSingle)
            return { strands: 1, shape: 'single-fibre' };
        if (!headEndSingle && !cpeSingle)
            return { strands: DUPLEX_STRANDS, shape: 'duplex' };
        // One window pair and one single window: the budget refuses the pair by naming both ends, so the
        // strand answer is not the fault to report.
        return { strands: DUPLEX_STRANDS, shape: 'mixed' };
    }
    catch {
        // An optic with no readable window is `optic-pair`'s refusal to raise, not this reader's.
        return { strands: DUPLEX_STRANDS, shape: 'unknown' };
    }
}
/**
 * The strands a circuit between these two optic models crosses: 1 when both ends are single-fibre,
 * 2 otherwise.
 */
function strandsFor(headEndModel, cpeModel, registry) {
    return strandsOf(headEndModel, cpeModel, registry).strands;
}
