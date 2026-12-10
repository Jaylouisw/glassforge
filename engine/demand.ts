/**
 * Demand: the list of addresses a network has to reach.
 *
 * This is the input side of auto-design, and the place where the project's no-outbound-requests rule
 * bites. An address is not a coordinate: turning "12 Calle 3" into lat/lon needs a geocoder, and a
 * geocoder is a network call. `SECURITY.md` says this server makes none, so **coordinates are
 * required** and a row without them is refused with a message that says what to do about it, rather
 * than being dropped (a design silently missing twelve houses is worse than a refusal).
 *
 * Accepted input:
 *   - a JSON array of `{ label?, address?, lat, lon }`
 *   - CSV text with a header naming lat/lon (aliases below), plus optional label/address
 *   - KML points, via `kml.parseKml` + `kml.classify`, converted by the caller
 */

import { bbox, centroid, isCoordinate, lonDelta, wrapLon, type BBox, type Coordinate } from './geo';
import { latitudeAliasProblem, longitudeAliasProblem, suggestField } from './design-fields';
import { decimalLiteral } from './decimal';

/** Column names a header may use for each coordinate, in the order a match is preferred. */
export const LAT_NAMES: readonly string[] = ['lat', 'latitude', 'latitud', 'y'];
export const LON_NAMES: readonly string[] = ['lon', 'lng', 'long', 'longitude', 'longitud', 'x'];
const LABEL_NAMES: readonly string[] = ['label', 'name', 'id', 'ref', 'house', 'premise'];
const ADDRESS_NAMES: readonly string[] = ['address', 'addr', 'street', 'direccion', 'endereco', 'direction'];

/** One address the importer read: the row shape both input paths answer with. */
export interface DemandPoint {
  label: string | null;
  address: string | null;
  lat: number;
  lon: number;
  /**
   * The input row this point came from: the 1-based line of the CSV (header included) or the 1-based
   * position in the array. `RejectedRow.row` already speaks this language, and a duplicate that is
   * dropped has to be findable in the file the planner sent - a label alone cannot be searched for in
   * a four-hundred-line export. Optional because `dedupe` is exported and a caller may hand it bare
   * points; the parsers in this module always set it.
   */
  row?: number;
}

/** One point as `prepare` labels it, with the id the design's node ids are built from. */
export interface PreparedPoint extends Coordinate {
  id: string;
  label: string;
  address: string | null;
}

/**
 * A row the importer could not read, named by the line it sits on.
 *
 * `row` is the 1-based line of the input (header included) on the CSV path, and the 1-based position
 * in the array on the JSON path. `text` is the row as a person reads it, so the figure sends the
 * planner to the line that is wrong.
 */
export interface RejectedRow {
  row: number;
  reason: string;
  text?: string;
}

/**
 * A point the importer dropped because another point sits at the same coordinate - named, not counted.
 *
 * `duplicates` has been a bare count since the first import, and a count is not a name: a geocoder
 * that returns one building centroid for every flat in a block answers "1 duplicate(s) dropped" and
 * the customer it dropped - "2 High St" - is on no page, in no answer and in no design. The KML
 * importer learned this for its unsupported placemarks (`UnsupportedPlacemark`: "a count is not a
 * name"); this is the same list for the demand list, and it is the evidence a planner needs to fix
 * the geocode or delete the row.
 *
 * `row`/`keptRow` are the input rows of the dropped and the kept point (CSV line, header included;
 * array position), and `label`/`keptLabel` are what each is called in the design - the address when
 * the row carries no label, because that is the name the ONT would have had.
 */
export interface DroppedDuplicate {
  row: number;
  label: string;
  address: string | null;
  lat: number;
  lon: number;
  keptRow: number;
  keptLabel: string;
}

/** What the parser read about the file itself, rather than about a row of it. */
export interface DemandMeta {
  delimiter: string | null;
  header: string[] | null;
  assumedHeader: boolean;
}

export interface ParsedDemand {
  points: DemandPoint[];
  rejected: RejectedRow[];
  meta: DemandMeta;
}

/** The row-shaped answer `parseArray` gives, without the file metadata it never had. */
export interface ParsedRows {
  points: DemandPoint[];
  rejected: RejectedRow[];
}

/** Everything the design needs from a demand import, including the map it covers. */
export interface PreparedDemand {
  points: PreparedPoint[];
  rejected: RejectedRow[];
  duplicates: number;
  /** One entry per dropped point, so the count has names beside it. Empty when none was dropped. */
  droppedDuplicates: DroppedDuplicate[];
  meta: DemandMeta;
  geocodingNeeded: number;
  bbox: BBox | null;
  centre: Coordinate | null;
}

/** The importer's own knobs: the delimiter for a CSV whose header is ambiguous, and dedupe precision. */
export interface PrepareOptions {
  delimiter?: string;
  precision?: number;
}

function isNum(v: unknown): v is number {
  return typeof v === 'number' && isFinite(v);
}

/**
 * A coordinate written with a decimal comma, as the number it spells, or null.
 *
 * This importer reads the *header* of a Spanish or Portuguese export on purpose (`direccion`,
 * `endereco`, `latitud`, `longitud` - see `headerKey` and `test/demand-header-locale.test.js`), and
 * the spreadsheet that writes those words writes its coordinates with a decimal comma: `38,7223`.
 * `Number('38,7223')` is NaN, so that file answered `latitude/longitude are not numbers` - the
 * importer refused the numbers of a file it had gone out of its way to understand, and blamed the
 * caller's figures for a format the file chose (gh#462).
 *
 * The rule is deliberately narrow, because reading a comma is only safe where a comma cannot be a
 * delimiter: a cell holds one only when the row quoted it (RFC 4180) or the delimiter is `;`/tab -
 * `splitRow` has already cut an unquoted `51,5` into two cells, and that row is refused by shape, not
 * reinterpreted here. So exactly one comma, digits on both sides, an optional sign, nothing else.
 * Coordinates are never written with thousands separators (a latitude has at most three integer
 * digits), and `51,500` read either way is 51.5 or an out-of-range 51500 - the range check after this
 * one has the final word. A cell that is genuinely not a number (`1,2,3`, `51,5,5`, `north`) still
 * answers null and is still refused by name.
 */
function decimalComma(text: string): number | null {
  const m = /^([+-]?\d+),(\d+)$/.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1] + '.' + m[2]);
  return isFinite(n) ? n : null;
}

/**
 * A JSON value or cell as a finite number, or null when it is not one.
 *
 * `Number('')` is 0 - and so are `Number(null)` and `Number(' ')` - and 0,0 passes every range check.
 * Converting before testing the raw value put a blank array cell in the Gulf of Guinea, where it
 * deduped against the other blank cells into one phantom point and never reached `rejected`. The CSV
 * path already tests the raw cell; this is the same test for the other input path.
 *
 * One reader for both paths, including the decimal comma (gh#462): a JSON row a client converted from
 * a pt-PT/es spreadsheet carries `'38,7223'` exactly as the CSV cell does, and the two paths reading
 * one coordinate two ways is how a file imports and the same rows posted to the API do not.
 *
 * `Number()` is not a decimal reader, so a string has to be a decimal literal before it is one:
 * `Number('0x33')` is 51 and `Number('0o17')` is 15, which turned a cell that is not a coordinate
 * into a plausible latitude the range check cannot refuse (gh#759). The grammar is
 * `decimal.ts`'s - sign, digits, optional fraction, optional exponent, the shapes a spreadsheet
 * writes - not `Number`'s leniency, and holding every reader to one copy is what keeps the KML
 * tuple (gh#848) and the split ratio (gh#840) from drifting back.
 */
function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number') return isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const text = value.trim();
    // A decimal literal, or not a figure at all: `Number()` also reads `0x33` (51), `0o17` (15) and
    // `0b110011` (51), so a cell that is not a coordinate landed on a plausible latitude - 0x33 is a
    // Dutch latitude, inside every range check - and the row was never reported as rejected (gh#759).
    // This is the same rule as `Number('')` being 0: the raw text has to be the figure, and the
    // grammar is `decimalLiteral`'s so the KML tuple and the split ratio are held to the same one
    // (gh#848, gh#840) rather than to three copies that drift. `1e400` overflows a double and is
    // still not a coordinate.
    const literal = decimalLiteral(text);
    if (literal !== null) return literal;
    return decimalComma(text);
  }
  return null;
}

/** True when the value says nothing at all: absent, null, or an empty/whitespace string. */
function isMissing(value: unknown): boolean {
  return value === undefined || value === null ||
    (typeof value === 'string' && value.trim() === '');
}

/**
 * A header cell as the alias tables compare it: trimmed, lower case, unquoted, and with its
 * diacritics folded.
 *
 * The address aliases have always been Spanish and Portuguese words - `direccion`, `endereco` - and
 * a real export spells them with their accents. `Endereço;Latitude;Longitude` matched its
 * coordinates (English spellings) and then missed `endereco`, so the address column was dropped with
 * `address: null` and no rejection: the plan named its ONTs "point 1" instead of the street the crew
 * drives to. Folding the combining marks (`ç` -> `c`, `ó` -> `o`) is what makes the alias the table
 * carries the word the file writes. Only the *copy used for matching* is folded: `meta.header` still
 * reports the columns as the caller's file spells them.
 *
 * `String.prototype.normalize` is ES2015 and in the Node 18 floor; no dependency is added.
 */
function normaliseHeader(cell: unknown): string {
  return String(cell || '')
    .trim()
    .toLowerCase()
    .replace(/^["']|["']$/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * RFC-4180-ish field split: quoted fields, doubled quotes, the delimiter inside quotes, and a quoted
 * field that spans lines.
 *
 * A quote opens a field only where a field starts - the delimiter just before it, or the start of the
 * row - which is the rule RFC 4180 actually states. Treating every quote as the start of a quoted
 * section made an inch mark (`12" duct`) swallow the rest of the row, and the record splitter above,
 * applying the same wrong rule, then treated the following row's quoted address as still open.
 */
function splitRow(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      // A line break inside a quoted field is part of the value (RFC 4180). It is folded to a
      // space rather than kept: a field becomes a node name and a line of the printed plan, and
      // neither was ever meant to carry a newline into the table it is printed in.
      else field += ch === '\n' ? ' ' : ch;
    } else if (ch === '"' && field.trim() === '') quoted = true;
    else if (ch === delimiter) { out.push(field); field = ''; }
    else field += ch;
  }
  out.push(field);
  return out.map(function (f) { return f.trim(); });
}

/**
 * Split CSV text into records, honouring quoted fields.
 *
 * A quoted field may carry the delimiter (that is `splitRow`'s job) and, per RFC 4180, a line
 * break: `"Unit 4\n12 High Street"` is one address. Splitting the text on a newline first meant
 * that address was cut at the break and its tail parsed as a row with no latitude, so a real address
 * list came back as a truncated address plus a phantom `rejected` point nobody could find in the
 * file. The field splitter already promised quoted fields; this is the record splitter keeping the
 * same promise.
 *
 * An unterminated quote is not RFC 4180 and this importer cannot tell where that field ended, so it
 * returns `null` and the caller falls back to the plain line split - malformed input keeps the answer
 * it has always had instead of swallowing every row after the stray quote into one record.
 *
 * The separator is an argument, not the three characters `,`, `;` and a tab. Those three were a
 * hard-coded guess at "the separators a file may use" while the field splitter honoured whatever one
 * character the caller sent (`assertDelimiter`: "Any one character works (`|`, a tab, even `x`)"),
 * and the guess is wrong for every other one. On a `|`-delimited file - a `sep=|` directive is
 * supported and this importer's own refusals suggest it - `Unit 4|"12 High St\nFlat 2"|51.5|-0.1`
 * only opened its quote if it sat in the first field, because a quote after `|` was text: the record
 * was cut at the address's line break and one house came back as two `rejected` rows, with the row
 * after it still parsed. Passing the same delimiter `splitRow` uses is the fix.
 */
function splitRecords(text: string, delimiter: string): string[] | null {
  const records: string[] = [];
  let current = '';
  let quoted = false;
  // A quote opens a field only where a field starts - at the start of a record or right after a
  // delimiter (spaces between the two are allowed) - exactly the rule `splitRow` applies. Anything
  // else is text: an inch mark in `12" duct` used to open a quoted section that ran to the next
  // quote in the file, so the record splitter stopped splitting on the newline and an unrelated
  // row's multi-line address was cut in half.
  let atFieldStart = true;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { current += '""'; i++; continue; }
      if (ch === '"') { quoted = false; atFieldStart = false; }
      current += ch;
      continue;
    }
    if (ch === '"' && atFieldStart) { quoted = true; current += ch; continue; }
    if (ch === '\n') { records.push(current); current = ''; atFieldStart = true; continue; }
    current += ch;
    atFieldStart = ch === delimiter || (atFieldStart && (ch === ' ' || ch === '\r'));
  }
  if (quoted) return null;
  records.push(current);
  return records;
}

/**
 * The delimiter the header is written in - counted outside quoted cells only.
 *
 * `headerLine.split(d)` counted every separator on the line, including the ones inside a quoted
 * cell. A semicolon survey whose label column is a real, comma-bearing address - the shape a
 * spreadsheet writes for `"Calle, número, piso";Latitud;Longitud` - therefore looked comma-heavy,
 * was split on the comma, and became one mangled cell. `Latitud` and `Longitud` were no longer
 * columns, so `parseCsv` refused a file that names both with "the CSV needs a header naming a
 * latitude and a longitude column ... found: Calle, número, piso;Latitud" - a sentence that prints
 * the column it says is missing. A quoted cell is one field whatever it holds (RFC 4180), so the
 * delimiter that separates fields is the one that appears between quote-off spans, under the same
 * `atFieldStart` rule `splitRow` and `splitRecords` already keep: a quote opens a field only at the
 * start of the line or right after a separator (spaces between the two allowed), so an inch mark in
 * `12" duct` is still text and does not hide the separator after it. A doubled quote inside a
 * quoted cell is an escaped quote, not the end of the cell.
 *
 * The tie rule is unchanged - candidates in order, so an ordinary comma header wins a tie and a line
 * with none of them keeps the comma default - and the count is only a count: a file whose header
 * genuinely names no axis is still refused, because skipping quoted cells never invents a column.
 *
 * `|` is a candidate, last so a tie still goes to the comma. It is a separator this importer names as
 * legal (`assertDelimiter` suggests it; `sep=|` is a directive it reads), yet a pipe survey that
 * arrived without the directive was refused for a header that named both axes - the sniffer did not
 * know the character its own refusal suggested.
 */
function sniffDelimiter(headerLine: string): string {
  const candidates = [',', ';', '\t', '|'];
  const counts = new Map<string, number>();
  for (const d of candidates) counts.set(d, 0);
  let quoted = false;
  let atFieldStart = true;
  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine.charAt(i);
    if (quoted) {
      if (ch === '"' && headerLine.charAt(i + 1) === '"') { i++; continue; }
      if (ch === '"') { quoted = false; atFieldStart = false; }
      continue;
    }
    if (ch === '"' && atFieldStart) { quoted = true; continue; }
    const seen = counts.get(ch);
    if (seen !== undefined) {
      counts.set(ch, seen + 1);
      atFieldStart = true;
      continue;
    }
    atFieldStart = atFieldStart && (ch === ' ' || ch === '\r');
  }
  let best = ',';
  let bestCount = -1;
  for (const d of candidates) {
    const count = counts.get(d) || 0;
    if (count > bestCount) { bestCount = count; best = d; }
  }
  return best;
}

function indexOfAny(header: readonly string[], names: readonly string[]): number {
  for (let i = 0; i < header.length; i++) {
    if (names.indexOf(normaliseHeader(header[i])) !== -1) return i;
  }
  return -1;
}

/**
 * Every header index whose cell folds to one of `names`.
 *
 * `indexOfAny` answers with the first, which is right when a header names one column per axis and
 * wrong when it names two - see `refuseSecondAxisColumn` below.
 */
function aliasIndexes(header: readonly string[], names: readonly string[]): number[] {
  const found: number[] = [];
  for (let i = 0; i < header.length; i++) {
    if (names.indexOf(normaliseHeader(header[i])) !== -1) found.push(i);
  }
  return found;
}

/**
 * A header that names two latitude (or two longitude) columns, refused by name.
 *
 * `indexOfAny` reads the FIRST match, so `lat,latitude,lon` placed every point at the `lat`
 * column and dropped `latitude`: no `rejected` row, no note, nothing in the answer that said a
 * column had been ignored. Measured on main at 09cbe25, a row naming 51.5 and 51.9 answered 51.5 -
 * 44 km from what the same row also said. That is the "silently mis-parsed address list" `parseCsv`
 * already refuses a missing header for (`assumedHeader`), one column deeper.
 *
 * A row carries one latitude, so the header has to name one column for it. The sentence names every
 * candidate and its 1-based column, because "keep one" is only actionable when the file says which
 * two words are fighting. `label` and `address` are not checked: neither places the point, so a
 * file with both is not ambiguous.
 */
function refuseSecondAxisColumn(header: readonly string[], names: readonly string[], noun: string): void {
  const found = aliasIndexes(header, names);
  if (found.length < 2) return;
  const named = found.map(function (i) {
    return '"' + normaliseHeader(header[i]) + '" (column ' + (i + 1) + ')';
  });
  throw new Error('the CSV header names ' + found.length + ' ' + noun + ' columns - ' + named.join(', ') +
    ' - and a row carries one ' + noun + ', so it does not say which column places the point. ' +
    'Keeping both reads ' + named[0] + ' and drops the rest without a sentence saying so: name one ' +
    noun + ' column.');
}

/**
 * A header that misspells the label or the address column, refused by name.
 *
 * The header is read through the same alias lists a demand row's keys are, and a column off them is
 * not a setting the importer rejected: it is not a column at all, the value is dropped, and the
 * answer looked complete. Measured on this engine at `0e356ae`, `lable,lat,lon` answered one point
 * with `label: null` and `rejected: []`, and the design that drew it named the ONT "point 1" - the
 * file's label on no node, in no plan and on no splice sheet. gh#967 refused the misspelt key of an
 * array row with exactly that sentence (`a misspelt label leaves every house named "point 1"`); the
 * CSV header is the same slip one door over, and the same harm, so it gets the same rule.
 *
 * It is the row-key rule, not a whitelist: only a column close enough to be a slip of one the
 * importer reads is refused, and only when the field it suggests is **absent** from the header - a
 * file carrying `address` and `address2` is not missing `address`, and every export that splits the
 * flat off has one of those - while a column that is no near miss at all (`note`, `postcode`) is
 * still the caller's own.
 */
function refuseMisspeltTextColumn(header: readonly string[]): void {
  const names: readonly string[] = (LABEL_NAMES as readonly string[]).concat(ADDRESS_NAMES);
  const named = function (group: readonly string[]): boolean { return indexOfAny(header, group) !== -1; };
  for (const cell of header) {
    const key = normaliseHeader(cell);
    if ((LABEL_NAMES as readonly string[]).indexOf(key) !== -1) continue;
    if ((ADDRESS_NAMES as readonly string[]).indexOf(key) !== -1) continue;
    const suggestion = suggestField(key, names);
    if (suggestion === null) continue;
    // The field is already named: this is the caller's own column beside the one the file reads.
    const group = (LABEL_NAMES as readonly string[]).indexOf(suggestion) !== -1 ? LABEL_NAMES : ADDRESS_NAMES;
    if (named(group)) continue;
    throw new Error('the CSV header names the column "' + key + '", which this importer does not ' +
      'read - did you mean "' + suggestion + '"? A column it skips is a value no plan prints: a ' +
      'misspelt label leaves every house in the file named "point 1", and a misspelt address leaves ' +
      'the sheet without the string the crew navigates by, so the column is refused rather than ' +
      'dropped. Fields it reads: ' + names.join(', ') + '.');
  }
}

/**
 * Is this record a comment, or a row?
 *
 * A record is a row when it carries fields - a delimiter-separated cell - and a comment only when it
 * is one bare `# ...` sentence. The filter used to drop every record whose first character was `#`,
 * and the label column is the first column: an address written the way a street writes it,
 * `#12 Calle 3,51.5,-0.1`, disappeared without a `rejected` entry. Measured on this importer, that
 * file of two houses parsed to `points: 1, rejected: 0` - one house short, with no sentence saying so,
 * which is the silence `demand.ts` exists to refuse. The cost of the rule is the other side of the
 * same promise: a note that contains a comma is a row with no coordinates, and it is *rejected by
 * name* rather than swallowed.
 *
 * The field is the delimiter `parseCsv` resolved for the file, not the three characters `,`, `;` and
 * a tab. A `#12 Calle 3|51.5|-0.1` in a `|`-delimited file carried no comma and was dropped as a
 * comment: the same silent one-house-short answer `#12 Calle 3,51.5,-0.1` gave before the rule was
 * written down, one separator over.
 */
function isCommentLine(line: string, delimiter: string): boolean {
  if (line.charAt(0) !== '#') return false;
  return line.indexOf(delimiter) === -1;
}

/**
 * Every record with the 1-based line of the input it starts on.
 *
 * The filter below drops comments and blank records, and a *row number* is not the position among the
 * records that survived: `docs/API.md` promises `row` is the 1-based line of the input, header
 * included, because the figure exists to send a planner to the line that is wrong. Counting the kept
 * records instead put a bad row on line 4 of a commented survey at "row 3" - one line off the file,
 * and one further off for every `# note` or blank line above it.
 *
 * A record carries its own line breaks: a quoted address may hold one (`splitRecords` keeps it), so
 * the line count advances by the newlines *inside* the record plus the one that ended it - which is
 * exactly `split('\n').length`. The final record has no terminator, and nothing follows it.
 */
function recordLines(records: readonly string[]): { line: number; text: string }[] {
  let line = 1;
  return records.map(function (text) {
    const entry = { line: line, text: text };
    line += String(text).split('\n').length;
    return entry;
  });
}

/**
 * The separator an Excel `sep=<char>` directive line declares, or `null` when the first line is not one.
 *
 * Excel writes this line above the header when a file's list separator is not the reader's default -
 * the `sep=;` a semicolon survey from a European locale arrives with - and it is metadata for the
 * *reader*: it names the separator, never a column. Read as the header it made `parseCsv` refuse a
 * file whose second line names both axes, and the refusal printed the directive as the row it insisted
 * on (`found: sep= | `), sending the planner after a fault the file does not have.
 *
 * Only the four separators a spreadsheet writes are directives. A line that merely begins like one
 * (`sep=;extra`) is not the convention, so it is left as the header it appears to be and refused by
 * what it says - a directive is one line, one character and nothing else.
 */
function sepDirective(line: string): string | null {
  // Read from the untrimmed record: a tab separator is whitespace, and the row filter trims the line,
  // so `sep=<tab>` would arrive as `sep=` and no tab-delimited export could declare itself. The
  // trailing run is whitespace a spreadsheet may leave on the line; the separator it names is not.
  const match = /^sep=(.)\s*$/i.exec(String(line).replace(/^\s+/, ''));
  if (!match) return null;
  const declared = match[1];
  return declared === ',' || declared === ';' || declared === '|' || declared === '	' ? declared : null;
}

/**
 * The separator this file is written in, decided from its head before anything is split.
 *
 * `splitRecords` cannot cut a record without it - a record boundary is a newline outside a quoted
 * field, and a quote opens a field only after the separator (or at the start of a record) - so the
 * delimiter has to be known first. The order is the one `parseCsv` always applied to `rows[0]`, one
 * step earlier: the caller's explicit option is an instruction; the file's `sep=` directive is used
 * when the caller gave none (an empty-string option reads as absent, as it always has); otherwise
 * the first non-blank, non-comment line states it. That line is the header, or the first data row of
 * a headerless list - a row whose label starts with `#` is skipped here by the comma reading, and the
 * row after it names the same separator.
 *
 * The comma reading is a guess made before the separator is known, so it can only be a filter, never
 * the verdict. When *every* non-blank line is a `#` sentence under it, there is no later line to
 * state the separator, and the old fall-through to `','` was not a default - it was a decision that
 * then made the row filter drop the whole file as comments: a headerless pipe or semicolon list whose
 * labels start with `#` (`#12 Calle 3|51.5|-0.1`, the shape `test/demand-hash-label.test.js` exists
 * for) answered `the demand list is empty`, and a `#id|Lat|Lon` header took the file with it. A row
 * is placed or refused, never swallowed, so the file's own lines are read for the separator they are
 * written in rather than assumed not to have one.
 */
function resolveDelimiter(raw: string, opt?: string): string {
  if (opt) return opt;
  let skippedComment: string | null = null;
  for (const line of raw.split('\n')) {
    const text = line.trim();
    if (text === '') continue;
    if (isCommentLine(text, ',')) {
      // Kept, not discarded: when no line after this one states a separator, this is the only
      // evidence there is, and a `#` row still names the pipe or semicolon it is written with.
      if (skippedComment === null) skippedComment = line;
      continue;
    }
    const directive = sepDirective(line);
    if (directive) return directive;
    return sniffDelimiter(line);
  }
  if (skippedComment === null) return ',';
  const directive = sepDirective(skippedComment);
  return directive || sniffDelimiter(skippedComment);
}

/**
 * Parse CSV text.
 *
 * A header is read when it names a latitude and a longitude column. Without one, the first row is
 * treated as data and the columns are assumed to be `label, lat, lon` - and `assumedHeader` says so,
 * because a silently mis-parsed address list produces a network in the wrong place.
 */
export function parseCsv(text: string, opts?: { delimiter?: string }): ParsedDemand {
  const o = opts || {};
  assertDelimiter(o.delimiter);
  const raw = String(text || '').replace(/\r\n?/g, '\n');
  // The separator first: the record splitter has to know where a field starts before it can tell a
  // quoted field's line break from a record boundary, and a record it cuts in the wrong place is a
  // separator the rest of this function never gets to question.
  const delimiter = resolveDelimiter(raw, o.delimiter);
  // Records before lines: a quoted field may carry a line break, so the record splitter has to see
  // the quote before the newline means anything. `null` means the quotes never balanced.
  const records = splitRecords(raw, delimiter) || raw.split('\n');
  // Rows are refused by the line they sit on, not by their rank among the rows that parsed
  // (see `recordLines`).
  // The trimmed record decides whether a line is blank or a comment; the **untrimmed** one is what
  // the row is split on. A tab is a delimiter and whitespace at once, so trimming the record first
  // deleted an empty first or last cell in a tab-delimited sheet: `	51.5	-0.1` became
  // `51.5	-0.1`, the row's cells moved one column left, and the house was refused as
  // "latitude or longitude is empty" - a sentence about a coordinate that is in the file. A sheet
  // with one named address and one blank name parsed to `points: 1, rejected: 1` on main, because
  // the blank-named house was dropped. Cells are trimmed after the split (`splitRow`), so trimming
  // the record first removed nothing from a cell and everything from a leading or trailing tab.
  const lines = recordLines(records)
    .map(function (entry) { return { line: entry.line, text: entry.text.trim(), raw: entry.text }; })
    .filter(function (entry) { return entry.text !== '' && !isCommentLine(entry.text, delimiter); });

  // A `sep=` directive is read before the header, and then it is not a row: the delimiter it names is
  // the one the file is written in, and the line below it is the header. The line numbers the answer
  // reports are the file's own (`recordLines`), so the directive stays line 1 and a row keeps the line
  // a planner scrolls to - dropping the line must not renumber the survey.
  const directive = lines.length ? sepDirective(lines[0].raw) : null;
  const rows = directive ? lines.slice(1) : lines;
  if (!rows.length) {
    if (directive) {
      throw new Error('the CSV carries a `sep=' + (directive === '	' ? '\t' : directive) +
        '` directive but no header or rows below it - the directive names the separator, not the columns');
    }
    throw new Error('the demand list is empty');
  }

  const firstRow = splitRow(rows[0].raw, delimiter);
  let header: string[] = firstRow;
  let latIdx = indexOfAny(header, LAT_NAMES);
  let lonIdx = indexOfAny(header, LON_NAMES);
  let assumedHeader = false;
  let bodyStart = 1;

  if (latIdx === -1 || lonIdx === -1) {
    // No named columns: is the first row data? (a numeric 2nd and 3rd cell)
    const looksLikeData = firstRow.length >= 3 && isNum(Number(firstRow[1])) && isNum(Number(firstRow[2]));
    if (!looksLikeData) {
      // The vocabulary is read off the tables, so a spelling added to one is named by this refusal
      // the day it lands: a sentence that listed only the English words sent a Spanish file
      // (`Latitud`/`Longitud`) looking for columns it already had.
      throw new Error('the CSV needs a header naming a latitude and a longitude column (' +
        LAT_NAMES.join('/') + ', ' + LON_NAMES.join('/') + ') - found: ' + firstRow.join(' | '));
    }
    header = ['label', 'lat', 'lon'];
    latIdx = 1;
    lonIdx = 2;
    assumedHeader = true;
    bodyStart = 0;
  }

  if (!assumedHeader) {
    // A second column for either axis is ambiguous whichever spelling it uses; the assumed header
    // above is the synthetic `label,lat,lon` and has exactly one of each.
    refuseSecondAxisColumn(header, LAT_NAMES, 'latitude');
    refuseSecondAxisColumn(header, LON_NAMES, 'longitude');
    // The label and the address are the two text fields a plan prints, and the two the axis guard
    // above does not reach. gh#967's rule, one door over (the CSV header instead of the row keys).
    refuseMisspeltTextColumn(header);
  }

  const labelIdx = indexOfAny(header, LABEL_NAMES);
  const addressIdx = indexOfAny(header, ADDRESS_NAMES);
  const points: DemandPoint[] = [];
  const rejected: RejectedRow[] = [];

  for (let i = bodyStart; i < rows.length; i++) {
    const row = splitRow(rows[i].raw, delimiter);
    const rowNumber = rows[i].line;
    // A non-blank line is never skipped, even when every cell parses empty.
    //
    // `rows` holds only the lines the file wrote: a blank line's trimmed record is `''` and was
    // dropped above (a `#` comment with it), so reaching here means there is something on this
    // line - a stray quote, one separator, two quoted empty cells. Skipping an all-empty cell
    // list answered `points: 1, rejected: []` for a three-line file whose third line is a lone
    // quote (gh#934): a row neither placed nor named, which is the one answer this module's
    // header promises it never gives ('a design silently missing twelve houses is worse than a
    // refusal') and the one `parseArray` already refuses for every row it cannot read. The line
    // falls through to the coordinate check below and is named there, exactly as a one-cell row
    // is.
    // A row with more cells than the header states is not read from the first N.
    //
    // Dropping a spare cell off the end is harmless; dropping the cell that *shifted* the row is
    // not. An address list whose label carries an unquoted comma (`Calle 3, 12`) writes its
    // coordinates one column right, and the first three cells read as `label, lat, lon` answer a
    // point: on main, `label,lat,lon` + `Calle 3, 12,51.5,-0.1` was one house at 12, 51.5 - 51.5 deg
    // of longitude from the street it names, in range, so every check downstream passed. The header
    // is the file stating its own column count, so a row that disagrees with it is refused by its
    // line and told to quote the field (RFC 4180), rather than priced into a design in the wrong
    // country. A trailing empty cell is the comma a spreadsheet leaves and carries nothing, so it
    // is tolerated; a list with no header has stated no shape at all (`assumedHeader`), so the
    // guard is the header's and a fourth cell there is still read past.
    if (!assumedHeader) {
      let last = row.length - 1;
      while (last >= header.length && String(row[last]).trim() === '') last--;
      if (last + 1 > header.length) {
        rejected.push({ row: rowNumber, reason: 'the row has ' + (last + 1) + ' cells but the header names ' +
          header.length + ' columns - a field that contains the delimiter has to be quoted, or every ' +
          'figure after it is read from the wrong column', text: rows[i].text.replace(/\n/g, ' ').slice(0, 120) });
        continue;
      }
    }
    // An empty cell is not zero: `Number('')` is 0, which would put a house in the Gulf of Guinea
    // and pass every range check.
    const rawLat: string | undefined = row[latIdx];
    const rawLon: string | undefined = row[lonIdx];
    if (rawLat === '' || rawLon === '' || rawLat === undefined || rawLon === undefined) {
      rejected.push({ row: rowNumber, reason: 'latitude or longitude is empty', text: rows[i].text.replace(/\n/g, ' ').slice(0, 120) });
      continue;
    }
    const lat = numberOrNull(rawLat);
    const lon = numberOrNull(rawLon);
    if (lat === null || lon === null) {
      rejected.push({ row: rowNumber, reason: 'latitude/longitude are not numbers', text: rows[i].text.replace(/\n/g, ' ').slice(0, 120) });
      continue;
    }
    const point = { lat: lat, lon: lon };
    if (!isCoordinate(point)) {
      rejected.push({ row: rowNumber, reason: 'latitude/longitude out of range', text: rows[i].text.replace(/\n/g, ' ').slice(0, 120) });
      continue;
    }
    const label = labelIdx !== -1 && row[labelIdx] ? row[labelIdx] : null;
    const address = addressIdx !== -1 && row[addressIdx] ? row[addressIdx] : null;
    points.push({ label: label, address: address, lat: lat, lon: lon, row: rowNumber });
  }

  return {
    points: points,
    rejected: rejected,
    meta: { delimiter: delimiter === '\t' ? 'tab' : delimiter, header: header, assumedHeader: assumedHeader }
  };
}

/**
 * A demand row's text fields - `label` and `address` - as the text they will be printed as.
 *
 * A CSV cell is text by construction, so the CSV path could never get this wrong; a JSON row is
 * whatever the caller sent. `label` was already stringified for this reason (`{ label: 5 }` named the
 * ONT node `5`), but `address` was copied through as-is, and `prepare` falls back to it when the row
 * has no label. Measured through the server on main at 74456b7: a three-house demand whose last row
 * carried `{ address: 5 }` answered `ok: false`, `technology: null` and all nine candidates refused
 * for `node "d1-ont-d3" name must be a string, got a number` - one numeric house number, reported as
 * every topology in the catalogue being invalid, with nothing naming the row.
 *
 * The rule is the CSV path's: a string is itself, a finite number is its decimal text (the cell a
 * spreadsheet would have written, "5"), an empty or whitespace-only value is absent, and a value with
 * no text reading returns `undefined`. `String({})` is `[object Object]`, which is not a name that
 * passes `nameProblem` - it passes and prints - so an object is refused by the caller, by row and
 * field, rather than coerced.
 */
function textField(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value.trim() === '' ? null : value;
  if (typeof value === 'number' && isFinite(value)) return String(value);
  return undefined;
}

/** A value as the JSON a refusal can quote, never `[object Object]`. */
function describeJson(value: unknown): string {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? String(value) : text;
  } catch (err) {
    return String(value);
  }
}

/**
 * The row a refusal quotes, as text.
 *
 * A refusal's `text` is text on every other path - the CSV importer slices the raw line - and the
 * documented shape (`docs/API.md`) says so. This path copied the cell it happened to reach, so a
 * row carrying `{ label: 5 }` and no coordinate wrote the number `5`, and one carrying
 * `{ address: { line1: '12 High St' } }` wrote the object into a field a client prints: the payload
 * said text and the answer held `[object Object]`. A string is itself (unchanged, and not sliced -
 * this is the caller's own row, not a line of a file); anything else is rendered as the JSON the
 * refusal can quote, the same reading `textField` gives `label` and `address` one branch below.
 */
function rowText(row: Record<string, unknown>): string {
  // `name` is a label spelling (`parseArray` reads `label ?? name`), so a row placed with it is named
  // by the same string the design would have printed: before this, `{ name: 'Casa 1', lat: 51.5 }`
  // was refused with `text: ""`, and the refusal that names its rows could name it only as `row 1`.
  const value = row.address || row.label || row.name || '';
  return typeof value === 'string' ? value : describeJson(value);
}

/**
 * The keys a demand row is read through - and the rule that a near miss of one is refused by name.
 *
 * A row is read through this list and nothing else, so a key off it is not a setting the importer
 * rejected: it is not a key at all, the value is dropped, and the answer looked complete. Measured on
 * this engine at 545a0a1, `parseArray([{ lable: 'H1', lat: 51.5, lon: -0.1 }])` answered one point
 * with `label: null`, `rejected: []`, and the design that drew it named the ONT "point 1" - the
 * caller's label on no node, in no plan and on no splice sheet. `POST /api/design/synthesise` with
 * the same row answered `200`, `ok: true`.
 *
 * Every other envelope in the engine already refuses the same slip by name: a budget span, a link
 * option, a leased segment, and `add-node { lable: 'House A' }` (`400 ... does not read the field
 * "lable"`). The axes were guarded here too (`latitude`/`longitude`/`lng` are named by the alias
 * check above), so the label and the address were the two fields the rule never reached - and they are
 * the two a plan prints: the node's name and the string a crew navigates by. gh#967.
 *
 * The rule is the caller's-own-key rule, not a whitelist: only a key close enough to be a slip of one
 * of these is refused, only when the field it suggests is **absent** from the row (a row carrying both
 * `address` and `address2` is not missing `address`, and every export that splits the street number
 * off has one of those), and a key that is no near miss at all (`postcode`, `unit`) is still ignored.
 */
const DEMAND_ROW_FIELDS = ['label', 'name', 'address', 'lat', 'lon'] as const;

/** The near-miss refusal for one row's keys, or null when every key is read or is the caller's own. */
function nearMissKeyProblem(row: Record<string, unknown>, rowNumber: number): string | null {
  for (const key of Object.keys(row)) {
    if ((DEMAND_ROW_FIELDS as readonly string[]).indexOf(key) !== -1) continue;
    const suggestion = suggestField(key, DEMAND_ROW_FIELDS);
    if (suggestion === null) continue;
    // The field is already there: a caller's own column beside the one the importer read.
    const present = row[suggestion];
    if (present !== undefined && present !== null) continue;
    return 'demand row ' + rowNumber + ' does not read the field "' + key + '" - did you mean "' +
      suggestion + '"? A key the importer ignores is a value the design never prints: a misspelt label ' +
      'leaves every house named "point 1", and a misspelt address leaves the plan without the string the ' +
      'crew navigates by. A near miss is refused rather than skipped. Fields it reads: ' +
      DEMAND_ROW_FIELDS.join(', ');
  }
  return null;
}

/** The JSON/array path: rows are whatever the caller sent, so every field is read as `unknown`. */
export function parseArray(rows: readonly unknown[]): ParsedRows {
  const points: DemandPoint[] = [];
  const rejected: RejectedRow[] = [];
  rows.forEach(function (row, i) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      rejected.push({ row: i + 1, reason: 'row is not an object' });
      return;
    }
    const rec = row as Record<string, unknown>;
    // A JSON row is the documented `{ lat, lon }` shape. `lng`/`long`/`longitude` is the spelling a
    // map library exports and a CSV *header* may use, so it is named here rather than read as a
    // missing longitude: the row used to be rejected as `latitude or longitude is empty` while the
    // value sat in the body one key away. See `longitudeAliasProblem`.
    //
    // `latitude`/`latitud` is the mirror, and `LAT_NAMES` beside this function already reads both as
    // CSV headers - so a row lifted out of a Spanish export keeps the header's word. Only the
    // longitude half was named, so `{ label, latitude: 51.5, lon: -0.1 }` was answered
    // `latitude or longitude is empty`: the sentence said the axis the row carries is missing.
    // Checked first, in the order `requiredPointProblem` reads them, so the same body is described
    // the same way by the design's head-end and by a demand row.
    const aliasFault = latitudeAliasProblem(rec, 'demand row ' + (i + 1)) ||
      longitudeAliasProblem(rec, 'demand row ' + (i + 1));
    if (aliasFault) {
      rejected.push({ row: i + 1, reason: aliasFault, text: rowText(rec) });
      return;
    }
    // After the alias guard, because that sentence is the specific one for an axis (`latitude`,
    // `lng`) and this rule would otherwise describe the same body as an unnamed key.
    const keyFault = nearMissKeyProblem(rec, i + 1);
    if (keyFault) {
      // The row as JSON, not `rowText`: that reads a label or an address, and the row's label is the
      // very field the caller misspelt - the quote would be empty on the row this refusal is for.
      rejected.push({ row: i + 1, reason: keyFault, text: describeJson(rec).slice(0, 120) });
      return;
    }
    if (isMissing(rec.lat) || isMissing(rec.lon)) {
      rejected.push({ row: i + 1, reason: 'latitude or longitude is empty', text: rowText(rec) });
      return;
    }
    const lat = numberOrNull(rec.lat);
    const lon = numberOrNull(rec.lon);
    if (lat === null || lon === null) {
      rejected.push({ row: i + 1, reason: 'latitude/longitude are not numbers', text: rowText(rec) });
      return;
    }
    if (!isCoordinate({ lat: lat, lon: lon })) {
      rejected.push({ row: i + 1, reason: 'lat/lon out of range', text: rowText(rec) });
      return;
    }
    // A label becomes the node's name in the design and is printed there (`web/scene.js` draws it,
    // the splice page titles itself with it), so it is text - and so is the address, which `prepare`
    // falls back to as the label. `{ label: 5 }` used to name the ONT node `5`, and the plant then
    // carried a number where every reader expects a string; `{ address: 5 }` did the same one field
    // over, and `network.validate` refused every candidate the design built. Both are read by
    // `textField`, and a value it cannot read as text is refused here, by row and field.
    const hasLabel = rec.label !== undefined && rec.label !== null &&
      !(typeof rec.label === 'string' && rec.label.trim() === '');
    const labelValue = hasLabel ? rec.label : rec.name;
    const label = textField(labelValue);
    const address = textField(rec.address);
    if (label === undefined || address === undefined) {
      // One sentence per refusal: a row with a bad address must not read as "address must be text
      // ... got address {...}", naming the field twice.
      const labelBad = label === undefined;
      const addressBad = address === undefined;
      const which = labelBad && addressBad ? 'label and address' : (labelBad ? 'label' : 'address');
      const got = labelBad && addressBad
        ? 'label ' + describeJson(labelValue) + ', address ' + describeJson(rec.address)
        : describeJson(labelBad ? labelValue : rec.address);
      rejected.push({
        row: i + 1,
        reason: which + ' must be text - a label or an address is printed as the node name in the ' +
          'design, and got ' + got,
        text: describeJson(rec).slice(0, 120)
      });
      return;
    }
    points.push({ label: label, address: address, lat: lat, lon: lon, row: i + 1 });
  });
  return { points: points, rejected: rejected };
}

/**
 * The decimal places a coordinate key is written to - refused by name when the caller named one
 * `toFixed` cannot write.
 *
 * A point's identity in `dedupe` is `coordinateKey`, which writes the latitude and the
 * seam-measured longitude with `toFixed(p)`, and `precision` reached `toFixed` exactly as the caller
 * wrote it. Measured on main: `dedupe(points, -1)` and
 * `dedupe(points, 101)` threw `RangeError: toFixed() digits argument must be between 0 and 100` - a
 * refusal that names a language function rather than the option the caller sent - and `1.5` and
 * `"6"` were coerced to 1 and 6, a dedupe radius nobody asked for. The range is `toFixed`'s own,
 * because the key is the only thing `precision` decides: a whole number of decimal places from none
 * to a hundred. The default (6, about 0.11 m) is unchanged.
 */
function assertPrecision(value: unknown): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) {
    throw new TypeError('precision must be a whole number of decimal places between 0 and 100 - a ' +
      'point\'s identity is its coordinate written with toFixed(precision), so a precision the key ' +
      'cannot be written at is refused rather than run - got ' + describeJson(value));
  }
}

/**
 * The separator a CSV row is split on - refused by name when the caller named one that cannot match.
 *
 * `splitRow` compares a single character, so a multi-character `delimiter` matches nothing, the file
 * is read as one column, and the caller hears a sentence about their header instead of their option:
 * measured on main, `parseCsv('lat;lon\n51.5;-0.1\n', { delimiter: 'xx' })` answered "the CSV needs a
 * header naming a latitude and a longitude column (...) - found: lat;lon", printing the very row it
 * claimed named neither axis. Any one character works (`|`, a tab, even `x`), so the rule is exactly
 * "one character" - not "one of the four the sniffer knows". An absent, `null` or empty option is
 * "no option", the reading `parseCsv` has always given it (`o.delimiter ||` below), so it is
 * sniffed from the header and the `sep=` directive rather than refused here.
 */
function assertDelimiter(value: unknown): void {
  if (value === undefined || value === null || value === '') return;
  if (typeof value !== 'string' || value.length !== 1) {
    throw new TypeError('delimiter must be a single character - a row is split on one separator, so ' +
      describeJson(value) + ' matches none and the file is read as one column, which then reaches ' +
      'the caller as a header that names no latitude column - got ' + describeJson(value) +
      '. Send the one separator the export uses, e.g. ";" or "|".');
  }
}

/**
 * The identity of one point, as a key: its latitude and its longitude measured from a reference.
 *
 * Longitude 180 and longitude -180 are one meridian (`geo.wrapLon`), so keying a point on the raw
 * figure made one property written either side of the antimeridian two demand points - two ONTs,
 * two drops and two cables for one house. Measured on `288cce2`, a two-row list at (-16.5, 180) and
 * (-16.5, -180) designed two home-runs of 127.9 m to a place `geo.distanceM` puts 1.5e-9 m apart.
 * `geo.lonDelta` measures the short way round from the first point read, so the seam sits inside the
 * arithmetic rather than at its edge: the two spellings answer 0, a pair 2 cm either side of the
 * line is inside the 0.11 m a 6-place key resolves and answers 0 too, and two houses 0.02 deg apart
 * answer 0.02 because that gap is real and 2.1 km wide.
 *
 * The reference is the first point's longitude, wrapped, so a list that *starts* at 180 folds the
 * same way as one that starts at -180. `Number(...) + 0` folds `-0` into `0`: a coordinate a hair
 * west of the reference is written `-0.000000`, the same figure as `0.000000`, and must not be a
 * second key.
 */
function coordinateKey(point: DemandPoint, refLon: number, precision: number): string {
  const lat = Number(point.lat.toFixed(precision)) + 0;
  const lon = Number(lonDelta(refLon, point.lon).toFixed(precision)) + 0;
  return lat + ',' + lon;
}

/**
 * Fold the points that sit at one coordinate onto the first of them, naming every drop.
 *
 * `precision` is the number of decimal places the key is written to (6 by default, about 0.11 m), so
 * two points closer than that are one place and one ONT. It is refused by `assertPrecision` when the
 * caller names a count `toFixed` cannot write, rather than allowed to throw a `RangeError` about
 * `toFixed`. The coordinate itself is compared the short way round the antimeridian - see
 * `coordinateKey` - because 180 and -180 are one meridian and one property is one ONT.
 */
export function dedupe(points: readonly DemandPoint[], precision?: number): { points: DemandPoint[]; duplicates: number; dropped: DroppedDuplicate[] } {
  assertPrecision(precision);
  const p = precision === undefined ? 6 : precision;
  const seen = new Map<string, DemandPoint>();
  const out: DemandPoint[] = [];
  const dropped: DroppedDuplicate[] = [];
  // One reference for the whole list, not one per point: a key measured from its own point would
  // answer 0 for every row and fold the entire demand onto the first address.
  const refLon = points.length ? wrapLon(points[0].lon) : 0;
  points.forEach(function (point, index) {
    const key = coordinateKey(point, refLon, p);
    const kept = seen.get(key);
    if (kept) {
      // The row the parser recorded, or the position in a caller's own list - a name a planner can
      // find, never `undefined`. A bare kept point falls back to "point n" like any other, because a
      // report that says `point ?` is a figure that refused to name itself.
      const keptIndex = points.indexOf(kept) + 1;
      dropped.push({
        row: point.row === undefined ? index + 1 : point.row,
        label: nameOf(point, index + 1),
        address: point.address || null,
        lat: point.lat,
        lon: point.lon,
        keptRow: kept.row === undefined ? keptIndex : kept.row,
        keptLabel: nameOf(kept, keptIndex)
      });
      return;
    }
    seen.set(key, point);
    out.push(point);
  });
  return { points: out, duplicates: points.length - out.length, dropped: dropped };
}

/**
 * What a demand point is called in a report: its label, then its address, then "point n" - the same
 * fallback `prepare` gives a node name, so the dropped row is quoted the way it would have been drawn.
 */
function nameOf(point: DemandPoint, index: number): string {
  if (point.label) return point.label;
  if (point.address) return point.address;
  return 'point ' + (index > 0 ? index : '?');
}

/**
 * How many refused rows a refusal names before it counts the rest.
 *
 * Three, where the plan's own note (`rejectedRowsNote` in `engine/design.js`) names five: a note is
 * read beside the design it explains, a 400 body is read on its own. The count is not the fault -
 * a row nobody can find is - so the tail stays counted and the head stays named.
 */
const REJECTION_ROWS_NAMED = 3;

/** How much of a row's sent text a refusal quotes: a CSV row can be a whole spreadsheet line. */
const REJECTION_TEXT_MAX = 60;

/**
 * One refused row as the refusal names it: `row 2 ("H1,51.5,")`, plus its own reason when that is
 * not the one already stated in the parentheses.
 *
 * A count is not a name - the same lesson `droppedDuplicates` and the KML importer learned - and a
 * many-line export fails for different reasons on different rows, so quoting only the first reason
 * describes the list by one of its causes. The text is the row as the caller sent it (a CSV line, or
 * the row's own JSON when it carried no label), truncated so the sentence stays a sentence.
 */
function rejectedRowPhrase(row: RejectedRow, statedReason: string): string {
  const text = typeof row.text === 'string' ? row.text.trim() : '';
  const quoted = text
    ? ' (' + JSON.stringify(text.length > REJECTION_TEXT_MAX
      ? text.slice(0, REJECTION_TEXT_MAX) + '...'
      : text) + ')'
    : '';
  const reason = row.reason && row.reason !== statedReason ? ' - ' + row.reason : '';
  return 'row ' + row.row + quoted + reason;
}

/**
 * Parse and prepare demand for design.
 *
 * Returns `{ points, rejected, duplicates, meta, bbox, geocodingNeeded }`. A point without
 * coordinates is impossible by construction here, so `geocodingNeeded` is always 0 - it exists so a
 * future geocoder has a place to report what it had to look up, and so the field cannot be
 * forgotten when one is added.
 */
export function prepare(input: unknown, opts?: PrepareOptions): PreparedDemand {
  const o = opts || {};
  let parsed: ParsedDemand;
  if (Array.isArray(input)) {
    const rows = parseArray(input);
    parsed = {
      points: rows.points,
      rejected: rows.rejected,
      meta: { delimiter: null, header: null, assumedHeader: false }
    };
  } else if (typeof input === 'string') {
    parsed = parseCsv(input, o);
  } else {
    throw new TypeError('demand must be a CSV string or an array of { lat, lon } rows');
  }

  if (!parsed.points.length) {
    // The head of this sentence is what `docs/API.md` quotes, and the named rows are appended to it
    // rather than replacing it, so the documented sentence stays true (gh#1117). The first row's
    // reason is the one in the parentheses; a row that failed for another reason carries its own.
    throw new Error('no usable demand points: ' + (parsed.rejected.length
      ? parsed.rejected.length + ' row(s) rejected (' + parsed.rejected[0].reason + ') - ' +
        parsed.rejected.slice(0, REJECTION_ROWS_NAMED).map(function (row) {
          return rejectedRowPhrase(row, parsed.rejected[0].reason);
        }).join('; ') +
        (parsed.rejected.length > REJECTION_ROWS_NAMED
          ? '; and ' + (parsed.rejected.length - REJECTION_ROWS_NAMED) + ' more'
          : '')
      : 'the list is empty'));
  }

  const deduped = dedupe(parsed.points, o.precision);
  if (deduped.points.length < 1) throw new Error('every demand point is a duplicate of another');

  const points: PreparedPoint[] = deduped.points.map(function (p, i) {
    return {
      id: 'd' + (i + 1),
      label: p.label || p.address || 'point ' + (i + 1),
      address: p.address || null,
      lat: p.lat,
      lon: p.lon
    };
  });

  return {
    points: points,
    rejected: parsed.rejected,
    duplicates: deduped.duplicates,
    droppedDuplicates: deduped.dropped,
    meta: parsed.meta,
    geocodingNeeded: 0,
    bbox: bbox(points),
    centre: centroid(points)
  };
}

/** A one-line description for a report or an error message. */
export function summarise(demand: Pick<PreparedDemand, 'points' | 'duplicates' | 'rejected'> &
  Partial<Pick<PreparedDemand, 'droppedDuplicates'>>): string {
  const dropped = demand.droppedDuplicates || [];
  // A count is not a name (the KML importer's `UnsupportedPlacemark` learned the same lesson): the
  // first dropped row is quoted so the planner has somewhere to look, and the rest stay counted.
  const first = dropped[0];
  const named = first
    ? ' (' + JSON.stringify(first.label) + ' at ' + first.lat + ',' + first.lon + ' is ' +
      JSON.stringify(first.keptLabel) + ' at the same coordinate' +
      (dropped.length > 1 ? '; ' + (dropped.length - 1) + ' more named in droppedDuplicates' : '') + ')'
    : '';
  return demand.points.length + ' point(s)' +
    (demand.duplicates ? ', ' + demand.duplicates + ' duplicate(s) dropped' + named : '') +
    (demand.rejected.length ? ', ' + demand.rejected.length + ' row(s) rejected' : '');
}
