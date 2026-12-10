/**
 * The budget design object is read through a fixed set of fields, and a near-miss is refused.
 *
 * `computeOdn` reads `spans`, `splices`, `connectors`, `splitters` and `thirdParty`; the budget
 * entry points read a handful more. A field the engine does not read is not a setting - it is a
 * typo, and it is the worst kind, because it removes loss without removing a number from the plan.
 *
 * Measured on this engine: `splitter: { model: 'plc-1x8-sca' }` (singular) on a 15 km GPON B+ design
 * budgets ODN **4.3 dB** instead of **14.8 dB** - the 10.5 dB splitter is silently gone, the
 * received power is 10.5 dB optimistic, and the verdict is computed on fibre that will not light.
 * `/api/design/budget` hands the caller's body straight to `opticalBudget`, so an API client makes
 * the same mistake and gets a `200`.
 *
 * The refusal is deliberately narrow: it fires on a field that is a *near miss* of one the engine
 * does read - case difference, a word that names the same field (`fibers` for `strands`), singular/
 * plural (`splitters`, and the `-ies` form of a `y` field), a prefix (`margin` for `marginDb`), a
 * one-letter edit or a swapped adjacent pair (`marignDb` for `marginDb`) - and says which field was
 * meant. Unrelated extra keys (`name`, `notes`, a caller's own bookkeeping) are still ignored,
 * because refusing those would make the budget unusable for a caller who is not wrong. This module
 * cannot be sure a word is a typo; it can be sure that `splitter` is one.
 */

/** A field name the engine reads. `readonly` so a caller cannot edit the list it is checked against. */
export type FieldList = readonly string[];

/**
 * Levenshtein distance with adjacent transpositions (optimal string alignment, Damerau), iterative.
 *
 * Plain Levenshtein counts a swapped pair as two edits - a deletion plus an insertion - so the typo a
 * hand on a keyboard makes most often (`marignDb`, `overlenghtPct`, `thridParty`) was not a near miss
 * at all, and the guard silently let the default run. One swap is one keystroke, so it is one edit
 * here. Three rows are kept because the transposition step reads the row two back.
 */
function distance(a: string, b: string): number {
  if (a === b) return 0;
  const m = b.length;
  let twoBack: number[] = new Array(m + 1).fill(0);
  let prev: number[] = new Array(m + 1);
  let cur: number[] = new Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    const ai = a.charAt(i - 1);
    for (let j = 1; j <= m; j++) {
      const cost = ai === b.charAt(j - 1) ? 0 : 1;
      const del = (prev[j] as number) + 1;
      const ins = (cur[j - 1] as number) + 1;
      const sub = (prev[j - 1] as number) + cost;
      let best = Math.min(del, ins, sub);
      // `ab` -> `ba` is one transposition, not a deletion plus an insertion.
      if (i > 1 && j > 1 && ai === b.charAt(j - 2) && a.charAt(i - 2) === b.charAt(j - 1)) {
        const swap = (twoBack[j - 2] as number) + 1;
        if (swap < best) best = swap;
      }
      cur[j] = best;
    }
    const recycled = twoBack;
    twoBack = prev;
    prev = cur;
    cur = recycled;
  }
  return prev[m] as number;
}

/**
 * Is `other` the `-ies` plural of `word`? Only after a consonant: `technology` -> `technologies`, but
 * `key` -> `keys`, which the `+s` rule already catches. One helper rather than an inline suffix check
 * because the guard reads it twice, once in each direction.
 */
function pluralIes(word: string, other: string): boolean {
  if (!/[^aeiou]y$/.test(word)) return false;
  return other === word.slice(0, -1) + 'ies';
}

/**
 * Fields a caller names with another word for the same thing, keyed by the spelling they type and
 * answered with the field the model reads.
 *
 * This is the one hole the orthographic rule cannot see, and the catalogue itself widens it: every
 * cable publishes `fiberCount` and `fibersPerTube`, so `fibers` is the spelling a caller has in front
 * of them when a span needs its strand list - and `fibers: [1, 2]` is not a one-letter slip of
 * `strands`, so the guard left it alone. Measured over the real server on a two-node plant:
 * `PUT /api/projects/:id` with a span carrying `fibers` answered `200` and stored the key, which no
 * reader reads (the strand ledger and the splice sheet count `strands`, so the cable read "0 of 4
 * used" with two strands assigned); the same key on `POST /api/projects/:id/ops` was a `400` - `add-span
 * stores the fields of a span and nothing else, and "fibers" is not one of them` - so the two write
 * doors described one plant two ways, the defect gh#667 closed for near misses.
 *
 * The list is deliberately short and its boundary is the noun, not the family: only the **plural**
 * spellings that name the strand *list* are here. Singular `fiber`/`fibre` is left alone because on a
 * span it is as likely a count or a glass grade as a strand list, and a caller's own key that names
 * something else still has to pass (the rule `suggestField`'s header states). `cableModel` is the
 * other one: every other part field in the model is called `model`, so a span's cable slug under that
 * name is the same kind of silence - `PUT` stored it and `/bom` priced no cable for it.
 *
 * An entry only fires when the field it names is in the list being checked, so `fibres` on a budget
 * design - whose field list has no `strands` - is still ignored, exactly as before.
 */
const SYNONYM_FIELDS: Readonly<Record<string, string | undefined>> = {
  fibers: 'strands',
  fibres: 'strands',
  cablemodel: 'cable'
};

/**
 * The field the caller probably meant, or null when the key is not a near miss of any known field.
 *
 * Order of certainty: an exact case-insensitive match first (so the message can name the real
 * casing, `headEnd`), then a word that names the same field (`fibers` for `strands`, `SYNONYM_FIELDS`
 * above), then singular/plural (both `+s` and `-ies`), then a prefix, then a trailing
 * character, then one edit
 * (a swap is one edit), then one edit of a plural field's singular - the doubled letter a hand
 * drops, `spliter` for `splitters`, which is two edits from the plural itself. The shortest
 * candidate wins a tie, and ids break the remaining tie, so the suggestion is deterministic.
 *
 * The trailing-character rule exists because every other rule starts from a four-character floor, and
 * the fields under four characters are exactly the ones that select a whole search. Measured on a
 * 24-house 6 x 4 grid at `technology: "pon"`: `pon: { maxDropM: 50 }` is `ok: false` - 24 properties,
 * no splitter site within 50 m - while `pont: { maxDropM: 50 }` answered `ok: true` on the 500 m
 * default, PON 1:8, 4 sites, 4437.8 m of route. `pon: { ratios: [16] }` designs 1:16 in two sites
 * (4023.1 m); `pont: { ratios: [16] }` designs 1:8 in four (4437.8 m). A block nothing reads is not a
 * setting, and on this key it is a verdict reversed. A two-letter truncation (`po`) or a substitution
 * (`pom`) of a three-letter field stays out of reach: it cannot be told from a caller's own short key,
 * and refusing one of those would break the rule that unrelated keys pass. (gh#623)
 */
export function suggestField(field: string, known: FieldList): string | null {
  const lower = field.toLowerCase();
  for (const candidate of known) {
    if (candidate.toLowerCase() === lower) return candidate;
  }
  const alias = SYNONYM_FIELDS[lower];
  if (alias !== undefined) {
    for (const candidate of known) {
      if (candidate.toLowerCase() === alias) return candidate;
    }
  }

  const hits: string[] = [];
  for (const candidate of known) {
    const cl = candidate.toLowerCase();
    // A plural is not always `+s`: a word ending in a consonant + `y` takes `-ies`, and that is the
    // one singular/plural pair the guard could not see. `technologies` for `technology` answered the
    // default search (9 candidates, the active home-run won) where `technology: "pon"` designs three
    // PON candidates, and `thirdParties` dropped 2.5 dB of leased loss from a budget (gh#640). Both
    // directions are checked, like the `+s` rule beside them, so a field name that is already plural
    // is suggested for its singular slip rather than the other way round.
    const plural = cl === lower + 's' || lower === cl + 's' ||
      pluralIes(cl, lower) || pluralIes(lower, cl);
    // 4 is the floor where a prefix means something: `tx` is a fragment, `margin` is a word.
    const prefix = lower.length >= 4 && cl.length >= 4 && cl.indexOf(lower) === 0;
    const near = lower.length >= 4 && cl.length >= 4 && distance(lower, cl) <= 1;
    // One character on the end of a field (`pont`, `ponn`) - the prefix rule read backwards, and the
    // only shape of one-letter slip a three-character field can be caught in. Exactly one, so
    // `networkNotes` stays a caller's own key rather than a typo of `network`.
    const trailing = lower.length === cl.length + 1 && lower.indexOf(cl) === 0;
    // A slip of the *singular* of a plural field: one keystroke from a name the engine reads, and two
    // from the plural `near` compares with, because the second edit is the doubled letter the hand
    // dropped (`spliter` for `splitters`, `conector` for `connectors`). Measured on this engine, a
    // 76 km GPON C+ design read `spliter: [{ model: 'plc-1x8-sca' }]` as ODN **17.22 dB, cascade 1,
    // ok** where `splitters` prices **27.72 dB, 1:8** - 10.5 dB of splitter in neither the loss nor
    // the plan, the exact shape the guard exists for. Five is the floor here, not the four `near`
    // uses: `site` and `span` are four characters and one edit from a word a caller may keep on
    // purpose (`size`), so only the long field names are reached through their singular.
    const singular = cl.length >= 5 && cl.charAt(cl.length - 1) === 's' ? cl.slice(0, -1) : null;
    const singularNear = singular !== null && lower.length >= 5 && distance(lower, singular) <= 1;
    if (plural || prefix || near || trailing || singularNear) hits.push(candidate);
  }
  if (!hits.length) return null;
  hits.sort(function (a, b) {
    if (a.length !== b.length) return a.length - b.length;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return hits[0] as string;
}

/** How a refusal says what it refused, for a caller whose terms are not the budget's. */
export interface NearMissWording {
  /** What the guard calls the refused key. The budget's default is `design field`. */
  noun?: string;
  /** The sentence after the question: why a near miss is refused instead of skipped. */
  consequence?: string;
}

/** The budget's wording - the default, because four refusals already read exactly this way. */
const DEFAULT_NEAR_MISS_NOUN = 'design field';
const DEFAULT_NEAR_MISS_CONSEQUENCE =
  'A field the engine ignores loses the loss it names without saying so, so a ' +
  'near miss is refused rather than skipped.';

/**
 * Refuse a design whose key is a near miss of a field the budget reads.
 *
 * `design` is `unknown` because it arrives as API JSON. A non-object is not this guard's business -
 * the entry point names the missing `olt.model`/`headEnd.model` itself.
 *
 * `wording` exists because the same rule is now applied to a module whose terms are not losses.
 * `engine/length.js` reads nine options and answers with a purchase order, so its refusal has to say
 * that the check is about **metres** - a sentence about a lost loss is the wrong cause for a caller
 * who typed `drumm` and bought a cable. Both halves default to the budget's own words, so every
 * existing refusal reads byte for byte as before.
 */
export function assertKnownFields(design: unknown, known: FieldList, what: string, wording?: NearMissWording): void {
  if (typeof design !== 'object' || design === null || Array.isArray(design)) return;
  const noun = wording !== undefined && wording.noun !== undefined ? wording.noun : DEFAULT_NEAR_MISS_NOUN;
  const consequence = wording !== undefined && wording.consequence !== undefined
    ? wording.consequence
    : DEFAULT_NEAR_MISS_CONSEQUENCE;
  const keys = Object.keys(design as Record<string, unknown>);
  for (const key of keys) {
    if (known.indexOf(key) !== -1) continue;
    const suggestion = suggestField(key, known);
    if (suggestion === null) continue;
    throw new TypeError(what + ' does not read the ' + noun + ' "' + key + '" - did you mean "' +
      suggestion + '"? ' + consequence + ' Fields it reads: ' + known.join(', '));
  }
}

/**
 * The words a caller writes on one entry to mean "this thing, twice".
 *
 * Every other list the budget reads is walked once along one ODN path, so a count on an entry is not
 * a near miss to suggest against and not a key any reader honours: it was dropped without a word.
 * `count` is the spelling the same document already uses on `design.connectors` (`{ count, model }`),
 * so a caller who writes it on a span, a splice, a splitter or a lease is using the model's own
 * vocabulary to say "two of these". Measured on this engine, GPON C+ at 1490 nm over 20 km of
 * G.652.D with 10 splices: `splitters: [{ model: 'plc-1x64-sca', count: 2 }]` answered ODN
 * **25.90 dB, cascade 1:64, marginal**, where two entries answer **46.40 dB, 1:4096, fail** - the
 * second 20.50 dB splitter and its second x64 were in neither the loss nor the plan, and the verdict
 * signed off a link that cannot close. The same shape on a span (0.11 dB for two 500 m runs' 0.22),
 * on a splice (0.41 dB for two 0.30 dB joints' 0.71) and on a lease (3.00 dB for two segments' 6.00).
 * gh#943.
 *
 * The rule is the one an agreeing `ratio` on a splitter entry already keeps: a value that states what
 * the entry already is (`count: 1` - one element of the path) is accepted, and any other value is
 * refused by entry, key and value. Only these three spellings are read; a caller's own
 * `reference`/`cost`, and the `bundles`/`strands` a copied plant span carries, say nothing about how
 * many elements the path has and are still ignored.
 */
const ENTRY_COUNT_KEYS: readonly string[] = ['count', 'qty', 'quantity'];

/** How a refusal names the entry, for a caller whose list is not the budget's. */
export interface SingleEntryWording {
  /** What the entry is: `a budget list entry` by default, `a leased segment` on a link. */
  subject?: string;
}

/**
 * Refuse a count on a list entry, unless it is the one the entry already is.
 *
 * `entry` is `unknown` because it arrives as API JSON; a non-object is the entry point's own refusal
 * (`design.spans[0] must be a span object ...`), not this guard's.
 */
export function assertSingleEntry(entry: unknown, what: string, wording?: SingleEntryWording): void {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return;
  const rec = entry as Record<string, unknown>;
  const subject = wording !== undefined && wording.subject !== undefined
    ? wording.subject
    : 'a budget list entry';
  for (const key of Object.keys(rec)) {
    if (ENTRY_COUNT_KEYS.indexOf(key.toLowerCase()) === -1) continue;
    const value = rec[key];
    if (value === 1) continue;
    throw new TypeError(what + ' carries "' + key + '": ' + showValue(value) +
      ' - ' + subject + ' is one element of the ODN path and is read once, so a count on it is not ' +
      'read: write the entry once per element (two runs, joints, splitters or leases are two ' +
      'entries), or "count": 1 for the single entry this is. The loss a dropped count names leaves ' +
      'the path without appearing in any figure.');
  }
}

/**
 * The decimal places a coordinate key is written to - refused by name when the caller named a count
 * `toFixed` cannot write.
 *
 * A point's identity, in `demand.dedupe` and in `kml.classify`, is its coordinate written with
 * `toFixed(precision)` (longitude measured the short way round the antimeridian). `precision`
 * reached `toFixed` exactly as the caller wrote it in both readers. Measured on this engine:
 *
 *   dedupe(points, -1)                     RangeError: toFixed() digits argument must be between 0 and 100
 *   dedupe(points, 1.5)                    coerced to one place - a dedupe radius nobody asked for
 *   classify(parsed, { precision: NaN })   coerced to zero places: two houses 400 m apart answered
 *                                          one point and `duplicates: 1` - one ONT, one drop
 *
 * The second reader is why the rule lives here rather than inside `demand.ts`. gh#827 fixed the
 * demand importer and the KML importer went on coercing, and throwing, the same language sentence:
 * one option, two readings, and only one of them a refusal. `precision` is a count of decimal
 * places - a whole number from none to a hundred, which is `toFixed`'s own range - and one
 * definition is what keeps the two importers from drifting back apart. The KML half is gh#1133.
 *
 * `value` is `unknown` because it arrives as API JSON and from JS callers. An absent option is the
 * reader's default (6 places, about 0.11 m) and is not this guard's business.
 */
export function assertCoordinatePrecision(value: unknown): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) {
    throw new TypeError('precision must be a whole number of decimal places between 0 and 100 - a ' +
      'point\'s identity is its coordinate written with toFixed(precision), so a precision the key ' +
      'cannot be written at is refused rather than run - got ' + showValue(value));
  }
}

/**
 * A block a caller can name options in - `pon`, `active` - and the fields that block reads.
 *
 * `fields` is what the caller's own defaults object holds (`Object.keys(DEFAULTS.pon)`), so a field
 * added to a block is covered here the day it is added, and this module keeps no second list of what
 * `pon` means.
 */
export interface OptionBlock {
  /** The block's key in the options object - `pon`, `active`. */
  readonly name: string;
  /** The fields that block reads, typically `Object.keys` of its defaults. */
  readonly fields: FieldList;
}

/**
 * A knob that belongs to a block, sent at the top level - where nothing reads it.
 *
 * The near-miss guard beside this one refuses a key one edit from a field the entry point reads. A
 * key that is *spelled exactly right* and sits one level too high is the mistake it cannot see: not
 * a typo, so no distance to measure, and not a key at all at the level it arrived on. So the design
 * merged the block into its defaults, ran the default, and answered a complete-looking plan built
 * from a value the caller never named. Measured on this engine, 24 houses on a 6 x 4 grid at
 * 100 m spacing, head end at 51.4995,-0.1005:
 *
 *   { pon: { ratios: [8], maxDropM: 50 } }   ok: false - 24 sites, "the plant needs 24 PON
 *                                            port(s) ... but gpon-c-plus-8 has 8": the caller's
 *                                            own limit is what tells them that OLT cannot serve it
 *   { ratios: [8], maxDropM: 50 }            ok: true, PON 1:8, 3 sites, settings.maxDropM 500
 *
 *   { pon: { ratios: [16] } }                one candidate, PON 1:16 with 2 sites
 *   { ratios: [16] }                         three candidates - 1:8, 1:16 and 1:32 all searched
 *
 * A tightened drop limit turned the caller's own refusal into a feasible, costed design, and a
 * narrowed ratio list was widened back to the default search whose winner can be a ratio the caller
 * excluded. Both answered `200` with nothing in the body to say so. The suite beside this guard's
 * first version was not hypothetical: `test/design-unresolved-name.test.js` passed `ratios: [8]` at
 * the top level, got the default search, and passed because the 1:8 candidate happens to list first.
 *
 * `known` is the entry point's own field list, so a key that *is* a top-level setting is never
 * refused here even if some block spells it the same way. Only an exact (case-insensitive) match
 * fires: a misspelt block field stays the near-miss guard's business, and a caller's own unrelated
 * key still passes - this rule can be sure `maxDropM` was meant for `pon`, and cannot be sure
 * `maxDrp` was.
 */
export function assertFieldsInTheirBlock(input: unknown, known: FieldList,
  blocks: readonly OptionBlock[], what: string): void {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return;
  const record = input as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    // A real top-level setting wins: the entry point reads it, so it is not in the wrong place.
    if (known.indexOf(key) !== -1) continue;
    const lower = key.toLowerCase();
    for (const block of blocks) {
      for (const field of block.fields) {
        if (field.toLowerCase() !== lower) continue;
        // The same casing is the common case, so it is said without quoting the key back a second
        // time; a case slip (`MaxDropM`) is quoted, because the casing is the other half of the fix.
        const carried = key === field
          ? 'the same key at the top level'
          : '"' + key + '" at the top level';
        throw new TypeError(what + ' reads "' + field + '" inside its "' + block.name + '" block, and ' +
          'this body carries ' + carried + ' (' + showValue(record[key]) + '), where the ' +
          'design reads nothing: send "' + block.name + '": { "' + field + '": ... } beside the other ' +
          'top-level options. A correctly spelled option one level high is not a setting - the default ' +
          'runs, the answer looks complete, and nothing in it says the value the caller sent was ' +
          'dropped - so it is refused rather than skipped. The "' + block.name + '" block reads ' +
          block.fields.join(', ') + '.');
      }
    }
  }
}

/**
 * A **design field carried inside a span** - the mirror of `assertFieldsInTheirBlock`.
 *
 * `assertRunIsOnASpan` in `engine/budget.js` refuses the other direction: a span's `cable` and
 * `lengthM` sent beside `olt`/`ont`, where nothing reads them. A key that is spelled exactly right
 * and sits one level too *deep* is the mistake neither that guard nor `assertKnownFields` can see:
 * it is not a near miss, so there is no distance to measure, and the span reader walks a fixed
 * `cable`/`lengthM`, so the field is simply not there.
 *
 * The span shape is the reason this is an everyday mistake rather than a contrived one. A **plant**
 * span carries `splices` and `closures` per run (SPEC §5: the bill of materials reserves cable for
 * them), and a **design** span is `{ cable, lengthM }` with the counts once for the whole path - so
 * a caller who lifts a span off a saved plant into `{ spans: [...] }` writes a shape that parses,
 * budgets and reads complete. Measured on this engine:
 *
 *   9 km between two 10G-LR optics, `"splices": 8, "connectors": 2` on the span
 *     -> ODN 3.15 dB, headroom 3.05 dB, verdict `marginal`
 *   the same two counts beside the design, the same 9 km
 *     -> ODN 4.55 dB, headroom 1.65 dB, verdict `fail`
 *
 * One glass, two verdicts, and the span-level one signs the link off. On the PON path the same
 * shape is 2.2 dB of ODN loss that never reaches a verdict (a B+ design of 20 km with 10 splices
 * and 4 connectors: 6.6 dB with the counts at the design level, 4.4 dB with them on the span).
 *
 * Only an exact (case-insensitive) match of a design field fires for the block case, the same narrow
 * rule `assertFieldsInTheirBlock` keeps: this guard can be sure `splices` was meant for the design
 * and cannot be sure a caller's own `spliceCount` was. A near miss of a **span** field (`lenghtM`)
 * is refused by name, and a near miss of a design field here (`splice` for `splices`) says where the
 * field belongs. Everything else a span may legitimately carry - `id`, `from`, `to`, `purpose`,
 * `strands`, `bundles` from a copied plant span - is still ignored, because `closures` and the rest
 * are not figures this budget reads at either level and refusing them would refuse a caller who is
 * not wrong about the loss.
 */
export function assertDesignFieldsNotOnSpans(spans: unknown, known: FieldList, what: string): void {
  if (!Array.isArray(spans)) return;
  const spanFields: FieldList = ['cable', 'lengthM'];
  spans.forEach(function (entry: unknown, index: number): void {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return;
    const record = entry as Record<string, unknown>;
    const where = 'design.spans[' + index + ']';
    for (const key of Object.keys(record)) {
      // The two fields a design span really reads; anything else is checked below.
      if (spanFields.indexOf(key) !== -1) continue;
      const lower = key.toLowerCase();
      const asSetting = known.find(function (field: string): boolean {
        return field.toLowerCase() === lower && field !== 'spans';
      });
      if (asSetting !== undefined) {
        throw new TypeError(what + ' reads "' + key + '" at the design level, not on a span (' + where +
          ' carries it as ' + showValue(record[key]) + ') - a design\'s fibre is {"cable", "lengthM"} and ' +
          'its splice, connector, splitter and leased counts are charged once for the whole path, so a ' +
          'copy on the span is not read and the loss it names leaves the verdict without leaving the ' +
          'plan: measured on this engine, 9 km between two 10G-LR optics with "splices": 8 and ' +
          '"connectors": 2 on the span ' +
          'answers ODN 3.15 dB and `marginal`, where the same counts beside the design answer 4.55 dB ' +
          'and `fail`. Send it with the other design fields: {"spans": [{"cable": ..., "lengthM": ...}], "' +
          key + '": ...}.');
      }
      const spanNear = suggestField(key, spanFields);
      if (spanNear !== null) {
        throw new TypeError(what + ' does not read the span field "' + key + '" on ' + where +
          ' - did you mean "' + spanNear + '"? A design span is {"cable", "lengthM"}, and a misspelt ' +
          'length is the worst kind of key: the default is not a distance, so the span it names is ' +
          'either refused as missing or budgeted as something the caller did not write.');
      }
      const settingNear = suggestField(key, known);
      if (settingNear !== null) {
        throw new TypeError(what + ' does not read the design field "' + key + '" on ' + where +
          ' - did you mean "' + settingNear + '", which belongs beside the other design fields rather ' +
          'than on a span? A field the engine ignores loses the loss it names without saying so, so a ' +
          'near miss is refused rather than skipped.');
      }
    }
  });
}

/**
 * A value said back the way the caller sent it.
 *
 * JSON.stringify is the only rendering that keeps a string a string: `String("2")` prints `2`, which
 * reads as the number the caller meant, so a refusal built on `String` tells somebody their `2` is
 * wrong when what was wrong is the quotes around it. A number prints as itself; anything JSON cannot
 * express is named by kind, because there is no useful text for it.
 */
function showValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'object') return 'an object';
  return typeof value;
}

/**
 * `a string`, `a number`, `an object` - so the refusal names the cause and not only the field.
 *
 * The article is the shape's, not a fixed `'a ' + typeof`: an object was named `a object` beside the
 * `an object` `showValue` renders in the same sentence (`got an object (a object)`), and a reader who
 * is told their value is two different things stops trusting the paragraph. `undefined` never reaches
 * here (every caller tests for it first), so the fallback still covers the shapes that do.
 */
function kindOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'object') return 'an object';
  return 'a ' + typeof value;
}

/**
 * Refuse a design field the budget reads *as a number* when the value is not one, or is below `min`.
 *
 * The sibling of `assertKnownFields`, and it exists for the same measured reason. A field the engine
 * cannot read is not a setting - but neither is one it reads and cannot use, and this one is worse,
 * because the key is right and nothing complains. Measured on this engine, on a GPON B+ design of
 * 20 km at 1:64 (ODN 27.70 dB, -26.20 dBm into a -27 dBm receiver, 0.80 dB of headroom against a 3 dB
 * margin, verdict `fail`):
 *
 *   marginDb: -5      read straight into `headroomDb < marginDb`, so 0.80 < -5 is false - `marginal`
 *   allowanceDb: -3   subtracted from ODN loss instead of added: 24.70 dB, -23.20 dBm, `marginal`
 *   marginDb: '3'     `isNum('3')` is false, so it fell back to the default 3 - right by luck
 *   allowanceDb: '2'  fell back to 0: the caller's 2 dB of allowance vanished from the plan
 *
 * Every one of those moves the verdict in the optimistic direction, and `/api/design/budget` hands the
 * caller's body straight in, so an API client makes the mistake and gets a `200` with a verdict.
 *
 * `design` is `unknown` because it arrives as API JSON; a non-object is the entry point's business.
 * A field that is absent is absent - the budget's own default applies and is reported in the result.
 */
/**
 * How a number field's refusal reads, when the field is not a budget reserve.
 *
 * The budget's knobs are all dB, so their wording is the default. A route factor is metres of route
 * per metre of straight line and an overlength percentage is a fraction of the design length; both
 * were normalised with the same `isNum(x) ? x : default` fallback and both move a length, so both
 * need a refusal whose second sentence is about a length rather than about a verdict.
 */
export interface NumberFieldWording {
  /** What the field counts, after the field's own name: "a number of dB", "a percentage". */
  measure?: string;
  /** Why a value that is not a number is refused instead of falling back to the default. */
  unusable?: string;
  /** Why a value below `min` is not simply a smaller version of the same thing. */
  belowMin?: string;
}

/** The budget knobs' wording - the default, so the refusals #147 pinned read exactly as they did. */
const RESERVE_WORDING: Required<NumberFieldWording> = {
  measure: 'a number of dB',
  unusable: 'A value it cannot use is refused rather than skipped: a reserve that is ignored leaves a ' +
    'verdict computed without the loss the caller asked for.',
  belowMin: 'A design reserve is loss the route is allowed to spend, so a negative one is not a small ' +
    'reserve - it passes links that are short of the reserve it names.'
};

export function assertNumberField(design: unknown, field: string, min: number, what: string,
  wording?: NumberFieldWording): void {
  if (typeof design !== 'object' || design === null || Array.isArray(design)) return;
  const value = (design as Record<string, unknown>)[field];
  if (value === undefined) return;
  const text = Object.assign({}, RESERVE_WORDING, wording || {});
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(what + ' reads "' + field + '" as ' + text.measure + ' and got ' + showValue(value) +
      ' (' + kindOf(value) + '). ' + text.unusable);
  }
  if (value < min) {
    throw new TypeError(what + ' reads "' + field + '" as ' + text.measure + ' at or above ' + min +
      ' and got ' + showValue(value) + '. ' + text.belowMin);
  }
}

/**
 * Refuse a design field that picks one of a fixed set when its value is not in that set.
 *
 * `design.direction === 'up' ? 'up' : 'down'` answered a downstream budget to a caller who asked for
 * something else. The two are different networks, not two spellings of one: downstream is the ONT's
 * receiver at 1490 nm, upstream the OLT's at 1310 nm, so the wrong branch is a wrong receiver at a
 * wrong wavelength. The result does echo `direction`, but a typo a caller has to spot in the answer
 * is a typo that reaches the plan. Nothing is refused for *being absent*: the default still applies.
 */
/** How a choice field's refusal ends, when the choice is not a budget direction. */
export interface ChoiceFieldWording {
  /** Why a value outside the set is refused instead of being read as the default. */
  wrong?: string;
}

export function assertChoiceField(design: unknown, field: string, allowed: readonly string[], what: string,
  wording?: ChoiceFieldWording): void {
  if (typeof design !== 'object' || design === null || Array.isArray(design)) return;
  const value = (design as Record<string, unknown>)[field];
  if (value === undefined) return;
  if (typeof value === 'string' && allowed.indexOf(value) !== -1) return;
  const quoted = allowed.map(function (v) { return '"' + v + '"'; });
  const why = (wording && wording.wrong) || ('A direction it cannot place is refused rather than ' +
    'read as "' + String(allowed[allowed.length - 1]) + '": the two directions are different receivers ' +
    'at different wavelengths.');
  throw new TypeError(what + ' reads "' + field + '" as one of ' + quoted.join(', ') + ' and got ' +
    showValue(value) + ' (' + kindOf(value) + '). ' + why);
}

/** How a boolean flag's refusal reads: what the flag turns on, and why a wrong type is refused. */
export interface BooleanFieldWording {
  /** What the flag turns on, after the field's own name. */
  meaning?: string;
  /** Why a value of another type is refused instead of read by truthiness. */
  consequence?: string;
}

/**
 * Refuse a flag whose value is not a boolean.
 *
 * The design envelope has exactly one true/false option - `includeAllPlants` - and it was the last
 * one still read by truthiness (`!!o.includeAllPlants`). `!!` says every non-empty string is true, so
 * a caller who wrote "false" (a form-encoded body, a shell-quoted `curl -d`, a template that
 * stringifies its config) was answered the opposite setting: measured on six houses south of one head
 * end, `"includeAllPlants": "false"` answered a plant on 9 of 9 candidates - 53,295 bytes of
 * `candidates`, the answer for `true` - where `false` answered one (27,684). Nothing in that response
 * said the flag had been read the other way, while every other knob on the envelope already refuses a
 * value of the wrong type (`assertNumberField`, `assertChoiceField`, `assertCableLadder`) because a
 * silent fallback answers a plan the caller did not ask for.
 *
 * Absent and `null` are "unset" and take the default, exactly as `network: null` does; a boolean is
 * the setting. A number, a string or an object is not - reading it by coercion is what made the
 * setting the caller wrote unknowable.
 */
export function assertBooleanField(design: unknown, field: string, what: string,
  wording?: BooleanFieldWording): void {
  if (typeof design !== 'object' || design === null || Array.isArray(design)) return;
  const value = (design as Record<string, unknown>)[field];
  if (value === undefined || value === null || typeof value === 'boolean') return;
  const meaning = wording !== undefined && wording.meaning !== undefined
    ? wording.meaning
    : 'a true/false flag';
  const consequence = wording !== undefined && wording.consequence !== undefined
    ? wording.consequence
    : 'A flag is not read by truthiness: every non-empty string is true, so a value of another type ' +
      'answers the setting the caller did not write, and the response looks complete.';
  throw new TypeError(what + ' reads "' + field + '" as ' + meaning + ' and got ' + showValue(value) +
    ' (' + kindOf(value) + '). ' + consequence);
}

/**
 * A cable ladder the design cannot use is refused, not read as the default ladder.
 *
 * `ladder` is the last knob still normalised with `Array.isArray(o.ladder) && o.ladder.length ? … :
 * DEFAULTS.ladder`, and it is the one that decides **what is bought**: every span goes through
 * `cableForSpan(cableFor)`, so the list is the BOM. Measured on this engine, an 8-house PON estate:
 *
 *   ladder: 'g652d-loose-48'        read as DEFAULT_LADDER - same 686.7 m of cable, but 5,890.2
 *                                   fibre-metres on five 12-fibre trunk spans instead of 22,569 on
 *                                   48-fibre. The objective ranks on fibre-metres, and the order is
 *                                   placed against the model.
 *   ladder: ['g652d-nope', …]       threw only when a span asked for it, from a sentence that named no
 *                                   field: "the cable ladder names no cable this catalogue has: …". An
 *                                   unused bad entry in a ladder that still fits was never noticed.
 *
 * An absent ladder, or an empty one, is not a mistake: it takes the design's default and the design
 * says which ladder that was in `notes`. Everything else - a bare model name, a list with a number in
 * it, a model the cable catalogue does not have - is caller input the design would otherwise read as
 * the default, so it is refused by name at its position, and an unknown model names the catalogue.
 *
 * `isCable` and `catalogue` keep this module free of the registry: the caller knows the cables it has.
 */
export function assertCableLadder(value: unknown, isCable: (model: string) => boolean,
                                  catalogue: FieldList, what: string): void {
  if (value === undefined) return;
  const known = catalogue.join(', ');
  if (!Array.isArray(value)) {
    throw new TypeError(what + ' reads "ladder" as a list of cable model names and got ' + showValue(value) +
      ' (' + kindOf(value) + '). A ladder of another shape is refused rather than read as the default ' +
      'ladder, because every span would then be bought from a cable the caller left out. Pass a list, ' +
      'or omit it (or pass []) for the default. Cable models: ' + known + '.');
  }
  for (let i = 0; i < value.length; i++) {
    const model = value[i];
    if (typeof model !== 'string' || model === '') {
      throw new TypeError(what + ' reads "ladder" as cable model names and got ' + showValue(model) +
        ' (' + kindOf(model) + ') at position ' + i + '. Cable models: ' + known + '.');
    }
    if (!isCable(model)) {
      throw new TypeError(what + ' reads "ladder" as cable model names and "' + model + '" is not in the ' +
        'cable catalogue (position ' + i + '). Cable models: ' + known + '.');
    }
  }
}

/**
 * Read the `network` option: absent means "no network supplied", present-but-unreadable is refused.
 *
 * Both design entry points normalised it with `network: o.network || null`, so every falsy value that
 * was *present* - `""`, `0`, `false` - was answered as "no network supplied" and the plan fell back to
 * straight-line x `routeFactor`, the one fallback the model reserves for a caller who sent no graph.
 * Measured on the T-street fixture with six houses up the side street (gh#803): 2474 fibre-metres as
 * `straight-line x1.2` where the same graph routed 2798.2 - 12% of the plant missing, and nothing in
 * the answer said the graph had been dropped. The refusal was already inconsistent (`"   "` reached the
 * KML parser, `[]` was refused as "no edges"); only the exactly-empty falsy values were silent.
 *
 * `undefined` and `null` are "no network supplied" and take the documented straight-line fallback. A
 * non-empty string, an array or an object goes to `street.buildGraph`, which names the shape it cannot
 * read and the edge that is not a coordinate. Everything else - a number, a boolean, an empty or
 * blank string - is refused here, with the field, the value and the shapes that are accepted, because
 * there is no reading of it that means "use the graph I sent".
 */
export function readNetworkOption(value: unknown, what: string): unknown {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && value.trim() !== '') return value;
  if (typeof value === 'object') return value;
  throw new TypeError(what + ' reads "network" as KML text, an array of polylines, or { edges: [...] } ' +
    'and got ' + showValue(value) + ' (' + kindOf(value) + '). A present network that cannot be read as ' +
    'geometry is refused rather than answered as "no network supplied": omitting the field (or passing ' +
    'null) is the straight-line estimate, so reading ' + showValue(value) + ' as no network would quote ' +
    'every length in the plan on a route the caller did not ask for.');
}


/**
 * A longitude under another name, refused while the value is still in hand.
 *
 * `lng` is the key every map library but GeoJSON writes, and `engine/demand` already reads it as a
 * **CSV header** alias (`LON_NAMES`). A JSON object is the documented `{ lat, lon }` shape, and a row,
 * a head-end or a link site that carried `lng` was read as a point with **no longitude at all**: a
 * demand row was rejected as `latitude or longitude is empty`, a head-end answered
 * `opts.headEnd { lat, lon } is required` and a link site `sites.a.lat and .lon must be numbers`. Each
 * sentence blames a coordinate that is right there, one key from where the engine looks.
 *
 * This cannot ride on `assertKnownFields`: its one-edit rule needs four characters and `lng` has
 * three, so the guard that names `margindb` and `cabel` cannot see it. The edit guard already refuses
 * the same key on a node (`engine/project.js`, `node.lng is not a field this model reads`), with the
 * value still visible rather than dropped.
 *
 * `x` is deliberately not in the list although a CSV header may call the longitude column `x`: a JSON
 * row may carry an `x` of its own (a screen axis, a bookkeeping field), and refusing that would make
 * the importer unusable for a caller who is not wrong.
 */
const LONGITUDE_ALIASES = ['lng', 'long', 'longitude', 'longitud'];

export function longitudeAliasProblem(holder: unknown, what: string): string | null {
  if (typeof holder !== 'object' || holder === null || Array.isArray(holder)) return null;
  const rec = holder as Record<string, unknown>;
  for (const key of LONGITUDE_ALIASES) {
    if (rec[key] === undefined) continue;
    return what + '.' + key + ' is not a field this model reads - did you mean "lon"? ' +
      'A coordinate is placed at lat and lon: a longitude under another name is not a placement, ' +
      'so it is refused while the value is still visible rather than read as a point with no longitude.';
  }
  return null;
}


/**
 * A latitude under another name, refused while the value is still in hand.
 *
 * `latitude` (and the Spanish `latitud`) are the names a CSV header uses - `engine/demand` reads both
 * as header aliases (`LAT_NAMES`) - so a caller who moves a demand row's columns into a head-end
 * object keeps the header's word. The head-end reader looks for `lat`, so the key was dropped and the
 * design answered `opts.headEnd { lat, lon } is required` for a latitude the body carries, one key
 * from where the engine looks. `lng` is why the longitude guard beside this one exists; `latitude` is
 * long enough for `assertKnownFields`'s one-edit rule, but a head-end is a bare `{ lat, lon }` object
 * with no field list to check it against, so the alias is named here instead.
 */
const LATITUDE_ALIASES = ['latitude', 'latitud'];

export function latitudeAliasProblem(holder: unknown, what: string): string | null {
  if (typeof holder !== 'object' || holder === null || Array.isArray(holder)) return null;
  const rec = holder as Record<string, unknown>;
  for (const key of LATITUDE_ALIASES) {
    if (rec[key] === undefined) continue;
    return what + '.' + key + ' is not a field this model reads - did you mean "lat"? ' +
      'A coordinate is placed at lat and lon: a latitude under another name is not a placement, ' +
      'so it is refused while the value is still visible rather than read as a point with no latitude.';
  }
  return null;
}

const LAT_LIMIT = 90;
const LON_LIMIT = 180;

/**
 * One axis of a required point: the figure that arrived, or the sentence naming it.
 *
 * Deliberately the node's own wording (`node.lat must be a number between -90 and 90, got "51.5"`),
 * because a head-end is the same coordinate - the one every route in a design is measured from.
 */
function axisProblem(label: string, value: unknown, limit: number): string | null {
  if (typeof value === 'number' && isFinite(value) && Math.abs(value) <= limit) return null;
  return label + ' must be a number between -' + limit + ' and ' + limit + ', got ' +
    showValue(value) + ' (' + kindOf(value) + ') - a design measures every route from this point, ' +
    'so a coordinate it cannot read is refused rather than read as a placement';
}

/**
 * A required `{ lat, lon }` point, refused by the figure that arrived.
 *
 * `null` when the point is absent, null, or not an object at all - the caller's own
 * `... { lat, lon } is required` sentence owns "there is no point here" - and when both axes are
 * readable numbers in range. Everything else is a point the body *does* carry, so it is named:
 *
 *   { lat: "51.5", lon: -0.1 }   a form field arrives as text; the whole point is not missing
 *   { latitude: 51.5, lon: -0.1 } a key one word from the one the engine reads
 *   { lat: 51.5 }                half a pair: the longitude is the axis that is missing
 *   { lat: 95, lon: 0 }          an axis outside the earth, quoted with the limit
 *
 * The last three all used to answer `opts.headEnd { lat, lon } is required` (and the fourth
 * `opts.headEnd is not a valid coordinate`), sentences that name neither the cause nor the value and
 * send a caller who sent a coordinate to send one again. `lng` and `latitude` are checked before the
 * axes for the reason their own docstrings give: a coordinate one key away is not an absent one.
 */
export function requiredPointProblem(holder: unknown, what: string): string | null {
  if (typeof holder !== 'object' || holder === null || Array.isArray(holder)) return null;
  const rec = holder as Record<string, unknown>;
  const latitudeAlias = latitudeAliasProblem(holder, what);
  if (latitudeAlias) return latitudeAlias;
  const longitudeAlias = longitudeAliasProblem(holder, what);
  if (longitudeAlias) return longitudeAlias;
  const hasLat = rec.lat !== undefined && rec.lat !== null;
  const hasLon = rec.lon !== undefined && rec.lon !== null;
  if (hasLat && !hasLon) {
    return what + '.lon is required - a design needs somewhere to start from, and this point carries ' +
      'a latitude and no longitude';
  }
  if (!hasLat && hasLon) {
    return what + '.lat is required - a design needs somewhere to start from, and this point carries ' +
      'a longitude and no latitude';
  }
  if (!hasLat) return null;
  return axisProblem(what + '.lat', rec.lat, LAT_LIMIT) ||
    axisProblem(what + '.lon', rec.lon, LON_LIMIT);
}
