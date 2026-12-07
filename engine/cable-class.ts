'use strict';
/**
 * The class rule a cable belongs to: what makes a cable a drop, and how long a drop leg may be.
 *
 * Drop cable is the last leg - one cable, at or below `DROP_CABLE_MAX_M` (SPEC section 5) - and the
 * catalogue marks it with `use: ["drop"]` rather than with a fibre count, because the family carries
 * one to twelve fibres (`parts/cable/g657a2-drop-*.json`, the ResiLink ADF sheet).
 *
 * The rule has two readers and must have one definition. `engine/design.js` applies it when it
 * *chooses* a cable (`cableForSpan` sends a span over the limit to the ladder's 12-fibre floor) and
 * when it refuses a candidate (`dropClassRefusals`); `engine/network.js` warns when a *saved* plant
 * breaks it, because a cable picked by hand never passes through the chooser (gh#456: a 1 km span of
 * `g657a2-drop-1` validated clean and `/bom` bought 1,600 m of flat drop). A second copy of the
 * number in the validator is the shape gh#157 warns about - two implementations of one figure that
 * drift on the next change - so both read this module.
 */

/** Above this, a span is a cable run, not a drop - and drop cable is the wrong product for it. */
export const DROP_CABLE_MAX_M: number = 300;

/** The part of a cable spec this rule reads: the catalogue's `use` list. */
interface CableUseSpec {
  readonly use?: readonly string[] | undefined;
}

/**
 * Is this cable a drop? The catalogue says so, on the one field a drop is bought for.
 *
 * Takes `unknown` because the registry hands back parsed JSON, which is not typed: a string, a
 * number or an object without `use` is "not a drop", not a crash. A model check would do for the
 * two drop models in the catalogue today and break silently at the third.
 */
export function isDropCable(cable: unknown): boolean {
  if (cable === null || typeof cable !== 'object') return false;
  const spec = cable as CableUseSpec;
  return Array.isArray(spec.use) && spec.use.indexOf('drop') !== -1;
}
