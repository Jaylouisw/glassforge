/**
 * KML / KMZ import: bring in a route somebody already drew in Google Earth.
 *
 * No dependency, no DOM, no XML parser: KML is a small, predictable subset and a regex that reads
 * three tags is easier to audit than a parser library. The subset handled here is the one that
 * appears in a drawing - Placemark, name, description, Point, LineString, Polygon - and anything
 * else is reported as unsupported rather than silently dropped.
 *
 * **A Placemark is a container, not a geometry.** Google Earth splits a road at every junction and
 * writes one `<Placemark>` holding a `<MultiGeometry>` of several `<LineString>`s. Reading the first
 * geometry of a Placemark and stopping lost every part after it while still reporting
 * `unsupported: 0` - half a street, with a property on the missing half snapped to the far end of
 * the half that was read. So one Placemark now contributes one entry per geometry, in document
 * order, and `unsupported` counts only Placemarks with no geometry this importer understands.
 *
 * KMZ is a zip, and a zip is readable with `zlib` alone. Stored and deflated entries are both
 * handled; Zip64 (a KMZ over 4 GB) is not, and says so.
 */

import * as zlib from 'zlib';
import { assertPrecision, decimalLiteral } from './decimal';
import { isCoordinate, lonDelta, pathLengthM, wrapLon, type Coordinate } from './geo';

/** A coordinate as KML writes it, `lon,lat[,alt]`, with the altitude kept when the file prints one. */
export interface KmlCoordinate extends Coordinate {
  alt?: number;
}

export type GeometryType = 'Point' | 'LineString' | 'Polygon';

export interface KmlGeometry {
  type: GeometryType;
  coords: KmlCoordinate[];
  /** Tuples this geometry's `<coordinates>` lost at its ends - the points it still quotes a length for. */
  dropped: number;
}

export interface KmlPlacemark {
  name: string | null;
  description: string | null;
  geometry: KmlGeometry;
  lengthM: number | null;
}

/**
 * A Placemark that held nothing this importer could read, with the reason it was left out.
 *
 * `unsupported` has been a bare count since the first import, and a count is not a name: a caller
 * with a file of recorded tracks was told three placemarks were unsupported and could not find out
 * which three. The list is the count's other half, and `classify` folds it into `skipped` so every
 * surface reads one list of what did not make it.
 */
export interface UnsupportedPlacemark {
  name: string | null;
  reason: string;
}

export interface ParsedKml {
  name: string | null;
  placemarks: KmlPlacemark[];
  unsupported: number;
  /** The geometries behind `unsupported`, named. Its length is `unsupported`. */
  unsupportedPlacemarks?: UnsupportedPlacemark[];
  /**
   * Coordinate tuples in the whole document that could not be read - a trimmed route's ends and the
   * tuples behind a refused geometry alike. Optional because a `ParsedKml` assembled by hand - or by
   * a caller that predates the field - may not carry it, and `classify` then falls back to the
   * per-geometry counts.
   */
  droppedCoordinates?: number;
}

export interface KmlRoute {
  name: string | null;
  description: string | null;
  points: KmlCoordinate[];
  lengthM: number | null;
  ends: [KmlCoordinate, KmlCoordinate];
  /** Tuples this route had to drop; `lengthM` is measured on the points it still has. */
  dropped: number;
}

export interface KmlPoint {
  name: string | null;
  description: string | null;
  lat: number;
  lon: number;
}

export interface SkippedGeometry {
  name: string | null;
  type: string;
  reason: string;
}

export interface ClassifiedKml {
  routes: KmlRoute[];
  points: KmlPoint[];
  skipped: SkippedGeometry[];
  /** Geometries the importer refused: the same figure `ParsedKml.unsupported` reports. */
  unsupported: number;
  duplicates: number;
  /** Tuples the parser could not read, for the whole file - never a blank cell read as 0. */
  droppedCoordinates: number;
  routeM: number;
}

export interface ClassifyOptions {
  precision?: number;
}

interface ZipEntry {
  name: string;
  method: number;
  compSize: number;
  uncompSize: number;
  localOffset: number;
}

/** Every geometry inside one Placemark, with the offset it was matched at, so document order survives. */
interface FoundGeometry {
  at: number;
  geometry: KmlGeometry;
}

/** One tuple of a `<coordinates>` element that is not a `lon,lat` pair: where it sits (1-based, as a
 * person counts the list) and what it looked like, so a refusal can name it. */
interface BadTuple {
  at: number;
  value: string;
  /**
   * Why the tuple was rejected, in the words the refusal reuses: a field that is not a decimal figure,
   * or an axis outside its range. Without it the only sentence available for a line that kept no point
   * was the count (`fewer than two readable coordinates`), which reads as a *missing* coordinate when
   * the coordinate is present and out of range.
   */
  why: string;
}

/** The points one `<coordinates>` element yielded, and where the tuples it could not read were. */
interface CoordinateRead {
  points: KmlCoordinate[];
  dropped: number;
  /** Every tuple in the element, read or not - the denominator of "coordinate 2 of 3". */
  total: number;
  /** The unreadable tuples, in the order written. */
  bad: BadTuple[];
  /** 1-based position of the first and last tuple that parsed; null when none did. */
  firstGood: number | null;
  lastGood: number | null;
}

/** A geometry whose coordinates cannot be trusted, with the reason it is refused. */
interface RefusedGeometry {
  type: GeometryType;
  reason: string;
}

/** One field of a tuple as this reader will accept it: the decimal literal, nothing else. */
const DECIMAL_FIELD = /^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$/;

function escapeTag(tag: string): string {
  return String(tag).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every `<tag>...</tag>`, namespace prefix optional. */
function blocks(xml: string, tag: string): string[] {
  const t = escapeTag(tag);
  const re = new RegExp('<(?:[A-Za-z0-9_.-]+:)?' + t + '\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_.-]+:)?' + t + '>', 'gi');
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) out.push(m[1]);
  return out;
}

/** The inner text of one `<tag>...</tag>`: where it starts and where it ends, in the string scanned. */
interface BlockSpan {
  start: number;
  end: number;
}

/**
 * Every `<tag>...</tag>` as an inner span, namespace prefix optional.
 *
 * `blocks()` answers the text; the parser needs the *offsets* as well, because the structural scan
 * runs on a masked copy of the document (see `maskMarkup`) and the values are read from the original
 * at the same positions. The two strings have equal length, so one span indexes both.
 */
function blockSpans(xml: string, tag: string): BlockSpan[] {
  const t = escapeTag(tag);
  const re = new RegExp('<(?:[A-Za-z0-9_.-]+:)?' + t + '\\b[^>]*>([\\s\\S]*?)</(?:[A-Za-z0-9_.-]+:)?' + t + '>', 'gi');
  const out: BlockSpan[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push({ start: m.index + m[0].indexOf('>') + 1, end: m.index + m[0].lastIndexOf('<') });
  }
  return out;
}

/**
 * The document with its comments and CDATA *content* blanked: same length, same offsets.
 *
 * The reader is a regex, so a commented-out Placemark read as a live one, and a `<description>` that
 * quotes a KML example - the ordinary way one is documented - read as a second geometry. Measured
 * on 7d5e11a: a file holding one street and one NAP point, with a copy of the street commented out,
 * answered three placemarks and 111 m of cable nobody drew; a description quoting a one-placemark
 * example replaced its own Point with a phantom LineString named after the note.
 *
 * A comment is not markup at all, and CDATA is literal text inside the element that holds it. Both
 * are blanked for the *structural* scans only - where a `<Placemark>`, `<LineString>` or `</kml>`
 * may sit - while every value is read from the original string at the same offsets, so a
 * `<coordinates>` the file wrapped in CDATA is still read and a CDATA `<description>` stops being a
 * street. An unterminated comment or CDATA runs to the end of the text, which is what XML would say,
 * and leaves the root check to refuse the document.
 */
function maskMarkup(xml: string): string {
  const span = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA[\s\S]*?(?:\]\]>|$)/g;
  return xml.replace(span, function (whole: string): string { return ' '.repeat(whole.length); });
}

function firstBlock(xml: string, tag: string): string | null {
  const all = blocks(xml, tag);
  return all.length ? all[0] : null;
}

/**
 * The part of a `<Document>`'s body that belongs to the document itself, cut before its first nested
 * feature.
 *
 * KML writes a Document's `<name>` ahead of its features, and every `<name>` after that one belongs to
 * the Placemark, Folder or overlay it sits in. `firstText` searches a whole block, so reading the
 * document's name off the entire body took the first *street* in a nameless file: the import answered
 * `name: "Main St"` for a two-street survey and a caller filing the import under that name filed the
 * drawing as one street. The document's own name is the head; a document that has none has none
 * (SPEC section 8 - a figure is never filled from somewhere else).
 */
function documentHead(doc: string): string {
  const nested = /<(?:[A-Za-z0-9_.-]+:)?(?:Placemark|Folder|GroundOverlay|ScreenOverlay|PhotoOverlay|NetworkLink)(?=[ >/])/i.exec(doc);
  return nested ? doc.slice(0, nested.index) : doc;
}

/** XML's five predefined entities. Anything else needs a DTD this importer does not read. */
const NAMED_ENTITIES: { [name: string]: string } = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'"
};

/**
 * The text an XML entity reference stands for, or the reference itself when this importer cannot
 * resolve it.
 *
 * Google Earth escapes what its author typed, so a placemark called "Main St & 3rd Ave" is stored as
 * `Main St &amp; 3rd Ave` and `&#233;` is `e-acute`. Reading the raw block gave that markup straight
 * to the node label: the printed plan escapes its own HTML, so the `&` of `&amp;` became `&amp;amp;`
 * and the sheet a crew carries read `Main St &amp; 3rd Ave`. An unknown named entity is left exactly
 * as written - guessing a character for `&nbsp;` would be the same invention as a defaulted loss.
 */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|[A-Za-z][A-Za-z0-9]*);/g,
    function (whole: string, body: string): string {
      if (body.charAt(0) === '#') {
        const hex = body.charAt(1) === 'x' || body.charAt(1) === 'X';
        const code = parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
        // A reference outside Unicode, one that lands on a lone surrogate, or NUL - which XML forbids
        // outright - is not a character this can write; it stays as it was found rather than becoming
        // a replacement glyph nobody typed.
        if (!isFinite(code) || code < 1 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole;
        return String.fromCodePoint(code);
      }
      const named = NAMED_ENTITIES[body];
      return named === undefined ? whole : named;
    });
}

/** The markup the surrounding sentence should not carry: tags go, their text stays. */
function stripTags(text: string): string {
  return text.replace(/<[^>]*>/g, '');
}

/**
 * The text of the first `<tag>` in `xml`, decoded - except for CDATA, which is literal by definition.
 *
 * Order matters twice. Tags are stripped *before* entities are decoded, so a KML description holding
 * `&lt;b&gt;` keeps the literal "<b>" the author escaped instead of it becoming markup. CDATA is
 * split out *before* either, because an entity inside it is not markup at all: `a &amp; b` inside
 * CDATA is the six characters `&amp;` and must survive untouched.
 */
function firstText(xml: string, tag: string): string | null {
  const inner = firstBlock(xml, tag);
  if (inner === null) return null;
  const parts: string[] = [];
  const cdata = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
  let at = 0;
  let m: RegExpExecArray | null;
  while ((m = cdata.exec(inner)) !== null) {
    parts.push(decodeEntities(stripTags(inner.slice(at, m.index))));
    parts.push(m[1]);
    at = m.index + m[0].length;
  }
  parts.push(decodeEntities(stripTags(inner.slice(at))));
  return parts.join('').trim();
}

/**
 * One numeric field of a `lon,lat[,alt]` tuple, or null when it is not a number.
 *
 * `Number('')` is 0 and `Number(' ')` is 0 - and 0 is a perfectly legal longitude, so nothing
 * downstream can tell a blank cell from a survey point on the Greenwich meridian. The raw string has
 * to be tested before it is converted. `demand.js` refuses a blank CSV cell for the same reason; this
 * is the KML side of that rule.
 *
 * The blank test is not the whole rule. `Number('0x33')` is 51, `Number('0o17')` is 15 and
 * `Number('0b110011')` is 51, so `<coordinates>0x33,0o17</coordinates>` imported as a point at
 * 51,15 - inside every range check, with `classify` reporting it as an ordinary demand point
 * (gh#848). A coordinate is the decimal literal it is written as, and the grammar lives in
 * `decimal.ts` so this reader and the demand importer cannot drift apart again.
 */
function coordinateField(raw: string | undefined): number | null {
  const text = String(raw === undefined ? '' : raw).trim();
  if (text === '') return null;
  return decimalLiteral(text);
}

/**
 * Why a tuple is not a `{ lat, lon }`, as a clause a refusal can finish: `its longitude 181 is outside
 * -180..180`, `its latitude "north" is not a decimal figure`, `it has 1 field, and a coordinate tuple
 * is lon,lat[,alt]`.
 *
 * The axis is the only clue a planner needs for the two imports this catches: a file written `lat,lon`
 * (KML orders `lon,lat`, so a swapped row puts 51.5 in the longitude field) and a hand-typed
 * coordinate that is one digit out. Both arrive as a tuple that parses and then fails `isCoordinate`,
 * which used to be counted as unreadable and reported as a missing coordinate.
 */
function tupleProblem(bits: string[], lon: number | null, lat: number | null): string {
  if (bits.length < 2) {
    return 'it has ' + bits.length + ' field' + (bits.length === 1 ? '' : 's') +
      ', and a coordinate tuple is lon,lat[,alt]';
  }
  if (lon === null && lat === null) return 'neither field is a decimal figure';
  if (lon === null) return 'its longitude ' + JSON.stringify(bits[0]) + ' is not a decimal figure';
  if (lat === null) return 'its latitude ' + JSON.stringify(bits[1]) + ' is not a decimal figure';
  if (Math.abs(lon) > 180) return 'its longitude ' + lon + ' is outside -180..180';
  return 'its latitude ' + lat + ' is outside -90..90';
}

/**
 * The tuples of one `<coordinates>` element, with a space after a comma read as part of the comma.
 *
 * The KML grammar separates tuples with whitespace and their fields with commas, so whitespace that
 * follows a comma belongs to the comma: a comma can never open a tuple, and `-0.1, 51.5` is one pair,
 * not a broken `-0.1,` beside a stray `51.5`. Exports that print `lon, lat, alt` are common enough
 * that the split-on-whitespace reader refused the whole line and quoted `"-0.2,"` - a tuple that
 * looks ordinary in the file a planner is being asked to fix - so the join happens here, before a
 * tuple is judged.
 *
 * The slip is symmetric. A file written `-0.1 , 51.5` - the space typed *before* the comma, as
 * `printf "%s , %s"` and hand edits do - splits the same way, into `-0.1`, `,` and `51.5`, and
 * none of those is a pair; so a token that opens with a comma continues the tuple before it under
 * the same rules (gh#1031).
 *
 * The join is bounded by the tuple's own arity: a tuple has at most three fields, so
 * `-0.1,51.5, -0.2,51.6` (a missing altitude written as a trailing comma) stays two pairs rather
 * than reading `-0.2` as the first one's altitude. A token with no value at all - the bare `,` the
 * gap tests write as an empty tuple - is never joined either: this repairs a space inside a tuple,
 * and never closes a gap the file really has.
 */
function coordinateTokens(text: string | null | undefined): string[] {
  const raw = String(text || '').trim().split(/\s+/).filter(function (token) { return token !== ''; });
  const tuples: string[] = [];
  for (let i = 0; i < raw.length; i += 1) {
    let tuple = raw[i];
    // A token that *opens* with a comma is the same slip with the space typed on the other side
    // ('printf "%s , %s"', a hand edit): it continues the tuple before it, but only when that
    // tuple is all numeric fields, the union stays within three, and the token either carries the
    // value it opens with or is a bare comma a following number will fill. A bare comma between
    // two complete tuples is still a lost coordinate, never a separator the file did not write.
    if (tuple.startsWith(',') && tuples.length > 0) {
      const previous = tuples[tuples.length - 1];
      const fields = previous.split(',');
      const numeric = fields.every(function (field) { return DECIMAL_FIELD.test(field.trim()); });
      const carriesValue = /^,[0-9+\-.]/.test(tuple);
      const withinArity = (previous + tuple).split(',').length <= 3;
      const filled = carriesValue || (i + 1 < raw.length && /^[0-9+\-.]/.test(raw[i + 1]) &&
        (previous + tuple + raw[i + 1]).split(',').length <= 3);
      if (numeric && withinArity && filled) {
        tuple = previous + tuple;
        tuples.pop();
      }
    }
    // A token that carries a value and ends with a comma has an empty slot a following field fills.
    // Only a number-shaped token continues it, and only while the tuple stays within three fields.
    while (tuple.endsWith(',') &&
        tuple.replace(/,/g, '') !== '' &&
        i + 1 < raw.length &&
        /^[0-9+\-.]/.test(raw[i + 1]) &&
        (tuple + raw[i + 1]).split(',').length <= 3) {
      tuple += raw[i + 1];
      i += 1;
    }
    tuples.push(tuple);
  }
  return tuples;
}

/**
 * `lon,lat[,alt]` tuples separated by whitespace -> the `{ lat, lon }` points that parsed, and where
 * the tuples that did not were.
 *
 * A tuple that cannot be read is **never placed at zero**: a missing longitude is missing, and 0 is
 * a legal longitude, so a blank cell would land a phantom bend on the Greenwich meridian and quote a
 * route length nobody can defend. A tuple lost at either *end* of the list only shortens the route
 * and is trimmed; a tuple lost *between* two readable ones is refused whole (`gapTuple`), because
 * the survivors would be joined by a straight line over the bend the file drew. Both are counted,
 * so an import never reports a clean read of a file that lost something.
 */
function coordinateList(text: string | null | undefined): CoordinateRead {
  const points: KmlCoordinate[] = [];
  const bad: BadTuple[] = [];
  let total = 0;
  let firstGood: number | null = null;
  let lastGood: number | null = null;
  for (const tuple of coordinateTokens(text)) {
    if (!tuple) continue;
    total += 1;
    const bits = tuple.split(',');
    const lon = bits.length < 2 ? null : coordinateField(bits[0]);
    const lat = bits.length < 2 ? null : coordinateField(bits[1]);
    const point: KmlCoordinate | null = lon === null || lat === null ? null : { lat: lat, lon: lon };
    if (point === null || !isCoordinate(point)) {
      bad.push({
        at: total,
        value: tuple.length > 40 ? tuple.slice(0, 40) + '...' : tuple,
        why: tupleProblem(bits, lon, lat)
      });
      continue;
    }
    const alt = bits[2] === undefined ? null : coordinateField(bits[2]);
    if (alt !== null) point.alt = alt;
    if (firstGood === null) firstGood = total;
    lastGood = total;
    points.push(point);
  }
  return { points: points, dropped: bad.length, total: total, bad: bad, firstGood: firstGood, lastGood: lastGood };
}

/** `lon,lat[,alt]` tuples separated by whitespace -> the `{ lat, lon }` points that parsed. */
export function parseCoordinates(text: string | null | undefined): KmlCoordinate[] {
  return coordinateList(text).points;
}

/**
 * The tuple that was lost *between* two readable ones, or null.
 *
 * A tuple lost at either end only shortens the route - nothing is joined - and that trim is the
 * documented behaviour. A tuple lost in the middle is different: keeping the points either side
 * quotes one straight run over ground the file drew a bend on, and the vertex that was the junction
 * stops being a node. `engine/street.js` already refuses the JSON form of this ("dropping it would
 * join the street across the gap and measure a route that is not there"); the KML reader counted the
 * loss and imported the line anyway.
 */
function gapTuple(read: CoordinateRead): BadTuple | null {
  if (read.firstGood === null || read.lastGood === null) return null;
  for (const entry of read.bad) {
    if (entry.at > read.firstGood && entry.at < read.lastGood) return entry;
  }
  return null;
}

/**
 * The shape rules a geometry has to meet before this planner will read it as one - and the two
 * refusals that are not about shape.
 *
 * A `LineString` with a tuple missing from its middle is refused rather than joined (`gapTuple`).
 * A `Point` is one coordinate, so the readable tuple has to be the one the file wrote first: reading
 * a later one moved a closure or an ONT to a place the file never put it, the same silence one node
 * smaller.
 */
function geometryOfCoords(type: GeometryType, read: CoordinateRead): KmlGeometry | RefusedGeometry | null {
  const coords = read.points;
  if (type === 'Point' && read.bad.length && read.bad[0].at === 1 &&
      read.firstGood !== null && read.firstGood > 1) {
    return {
      type: type,
      reason: 'a Point whose coordinate ' + JSON.stringify(read.bad[0].value) + ' is not a lon,lat ' +
        'pair - a Point is one coordinate, and a later tuple in the same element is not where the ' +
        'file placed it'
    };
  }
  if (type === 'LineString') {
    const gap = gapTuple(read);
    if (gap) {
      return {
        type: type,
        reason: 'a LineString whose coordinate ' + gap.at + ' of ' + read.total + ' (' +
          JSON.stringify(gap.value) + ') is not a lon,lat pair - keeping the points either side ' +
          'would join the street across the gap and measure a route that is not there'
      };
    }
  }
  // A line or a polygon that ends up with fewer points than it needs names the tuple it rejected and
  // the axis that failed, not the count. Coordinates that are present but out of range (181 for a
  // longitude, 91 for a latitude) or not decimal figures are *read and refused*, so `fewer than two
  // readable coordinates` sends the planner looking for a coordinate that is missing when it is on
  // the line with the wrong value. `Point` keeps its own sentence (`unsupportedReason`), which is
  // pinned: a Point that lost its only tuple is the plain missing-coordinate case.
  const need = type === 'Polygon' ? 3 : 2;
  if (type !== 'Point' && coords.length < need && read.bad.length) {
    const first = read.bad[0];
    return {
      type: type,
      reason: 'a ' + (type === 'Polygon' ? 'polygon' : 'LineString') + ' whose coordinate ' + first.at +
        ' of ' + read.total + ' (' + JSON.stringify(first.value) + ') is not a lon,lat pair: ' +
        first.why + ' - ' + coords.length + ' of its ' + read.total + ' coordinates ' +
        (coords.length === 1 ? 'is' : 'are') + ' readable, and ' +
        (type === 'Polygon' ? 'a polygon needs three' : 'a line needs two')
    };
  }
  if (!coords.length) return null;
  if (type === 'Point') return { type: 'Point', coords: [coords[0]], dropped: read.dropped };
  if (type === 'LineString' && coords.length >= 2) return { type: 'LineString', coords: coords, dropped: read.dropped };
  if (type === 'Polygon' && coords.length >= 3) return { type: 'Polygon', coords: coords, dropped: read.dropped };
  return null;
}

/**
 * Every geometry a Placemark holds, in document order.
 *
 * One scan for the three tags rather than a `firstBlock` per tag: a MultiGeometry holds several of
 * the same tag, and asking for "the" LineString is what truncated the street. A LinearRing is read
 * as a Polygon - the outer boundary of a parcel or building - and is reported as skipped by
 * `classify`, exactly as before. A Placemark with a Polygon and a hole therefore contributes one
 * entry per ring; the hole is a boundary the file drew, and hiding it would be the same silence
 * this change removes.
 */
function geometriesOf(scan: string, xml: string): { geometries: KmlGeometry[]; refused: RefusedGeometry[]; dropped: number } {
  const re = /<(?:[A-Za-z0-9_.-]+:)?(Point|LineString|LinearRing)\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_.-]+:)?\1>/gi;
  const found: FoundGeometry[] = [];
  const refused: RefusedGeometry[] = [];
  let dropped = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(scan)) !== null) {
    const tag = m[1];
    const type: GeometryType = tag === 'Point' ? 'Point' : tag === 'LineString' ? 'LineString' : 'Polygon';
    // Tag positions come from the masked scan (a `<LineString>` inside a description is text);
    // the coordinate text comes from the original at those offsets (a CDATA list is still data).
    const inner = xml.slice(m.index + m[0].indexOf('>') + 1, m.index + m[0].lastIndexOf('<'));
    const read = coordinateList(firstText(inner, 'coordinates'));
    dropped += read.dropped;
    const geometry = geometryOfCoords(type, read);
    if (geometry === null) continue;
    if ('reason' in geometry) refused.push(geometry);
    else found.push({ at: m.index, geometry: geometry });
  }
  found.sort(function (a, b) { return a.at - b.at; });
  return { geometries: found.map(function (f) { return f.geometry; }), refused: refused, dropped: dropped };
}

/**
 * Why a Placemark contributed no geometry, in the words the caller can act on.
 *
 * The test is the tags the body still holds, not a guess: a `<LineString>` with one coordinate and a
 * `<gx:Track>` are different mistakes - one is a route that lost a bend, the other is a geometry this
 * importer never reads - and the person fixing the file needs to know which. A bare count told them
 * neither.
 */
function unsupportedReason(body: string): string {
  if (/<gx:Track\b/i.test(body)) {
    return 'a Google Earth track (gx:Track) - this importer reads Point, LineString and polygon ' +
      'coordinates, not recorded tracks';
  }
  if (/<Model\b/i.test(body)) return 'a 3D Model - not a cable route or a property';
  if (/<(?:[A-Za-z0-9_.-]+:)?(?:GroundOverlay|ScreenOverlay|PhotoOverlay)\b/i.test(body)) {
    return 'an image overlay - not a cable route or a property';
  }
  if (/<(?:[A-Za-z0-9_.-]+:)?(?:Polygon|LinearRing)\b/i.test(body)) {
    return 'a polygon with fewer than three readable coordinates';
  }
  if (/<(?:[A-Za-z0-9_.-]+:)?LineString\b/i.test(body)) {
    return 'a LineString with fewer than two readable coordinates';
  }
  if (/<(?:[A-Za-z0-9_.-]+:)?Point\b/i.test(body)) return 'a Point with no readable coordinate';
  return 'no Point, LineString or polygon geometry';
}

/**
 * The sentence a document the file ends inside gets, or nothing when the file is whole.
 *
 * `blocks()` matches `<Placemark>...</Placemark>`, so a cut that leaves the closing tag off loses the
 * whole placemark without a word: measured on a two-route survey cut inside its second placemark, the
 * parse answered one route and `unsupported: 0` - the caller imported half a drawing and every figure
 * read as the whole one. That is the same loss this module refuses a LineString for when it loses a
 * bend in its middle, one level up, so the answer is the same: refuse, name what was lost, and let the
 * caller re-export. A cut *between* two placemarks closes both, so nothing inside one is missing - but
 * the routes the export never wrote are, and an unclosed `<kml>` root is what says the document
 * stopped early. Both are refused rather than imported in part.
 */
function truncationProblem(scan: string, xml: string): string | null {
  // The last `<Placemark>` that opens: another one may follow it only by closing first, so the final
  // open tag is the only candidate for an unclosed one.
  const open = /<(?:[A-Za-z0-9_.-]+:)?Placemark\b[^>]*>/gi;
  let lastOpen = -1;
  let m: RegExpExecArray | null;
  while ((m = open.exec(scan)) !== null) {
    // `<Placemark/>` closes itself and swallows nothing.
    if (m[0].slice(-2) !== '/>') lastOpen = m.index;
  }
  if (lastOpen !== -1 && !/<\/(?:[A-Za-z0-9_.-]+:)?Placemark\s*>/i.test(scan.slice(lastOpen))) {
    const name = firstText(xml.slice(lastOpen), 'name');
    return 'not a complete KML document: the file ends inside the Placemark' +
      (name ? ' "' + name + '"' : '') + ' - its closing tag is never written, so the geometry it ' +
      'holds is missing from this import, and a survey with a street missing reads exactly like a ' +
      'complete one. A truncated export (a download cut off, a sync that stopped) is refused rather ' +
      'than imported in part: re-export the file and import it again';
  }
  if (!/<\/(?:[A-Za-z0-9_.-]+:)?kml\s*>/i.test(scan)) {
    return 'not a complete KML document: the <kml> root is never closed by a </kml>, so the file ends inside ' +
      'the document - anything the export wrote after the cut, a route included, is not in this file, ' +
      'and a partial survey imported as complete is worse than a refused one. Re-export the file and ' +
      'import it again';
  }
  return null;
}

/**
 * Parse KML text.
 * Returns `{ name, placemarks, unsupported }`. `placemarks` holds **one entry per geometry**, so a
 * Placemark with a MultiGeometry of three lines is three entries; `unsupported` counts the geometries
 * this importer refused - no geometry it understands (folders of styles, screen overlays, models, a
 * LineString with one coordinate), a line with an unreadable tuple in its middle, a Point whose own
 * coordinate could not be read - and `unsupportedPlacemarks` names each one.
 */
export function parseKml(text: unknown): ParsedKml {
  const xml = String(text || '');
  // `scan` is the same string with comments and CDATA content blanked: structure is found there,
  // every value is read from `xml` at the same offsets (gh#612).
  const scan = maskMarkup(xml);
  if (!/<(?:[A-Za-z0-9_.-]+:)?kml\b/i.test(scan)) {
    throw new Error('not a KML document: no <kml> root element');
  }
  const truncated = truncationProblem(scan, xml);
  if (truncated) throw new Error(truncated);
  const docSpan = blockSpans(scan, 'Document')[0];
  const doc = docSpan === undefined ? null : xml.slice(docSpan.start, docSpan.end);
  const docScan = docSpan === undefined ? null : scan.slice(docSpan.start, docSpan.end);
  const docHead = docScan === null ? null : documentHead(docScan);
  const docName = doc === null || docHead === null ? null : firstText(doc.slice(0, docHead.length), 'name');

  const placemarks: KmlPlacemark[] = [];
  // Named, not only counted: `unsupported` is what a caller sees, and a count with no name left a
  // user with three dropped tracks and no way to find out which three.
  const unsupportedPlacemarks: UnsupportedPlacemark[] = [];
  let unsupported = 0;
  let droppedCoordinates = 0;
  for (const span of blockSpans(scan, 'Placemark')) {
    const body = xml.slice(span.start, span.end);
    const bodyScan = scan.slice(span.start, span.end);
    const read = geometriesOf(bodyScan, body);
    droppedCoordinates += read.dropped;
    const geometries = read.geometries;
    const name = firstText(body, 'name');
    const description = firstText(body, 'description');
    // A geometry the reader refused is named with *its* reason, not the tag heuristic: a line whose
    // second tuple is blank is not "a LineString with fewer than two readable coordinates", it is a
    // line that lost its bend, and the person fixing the file needs to be sent to the tuple.
    for (const refused of read.refused) {
      unsupported++;
      unsupportedPlacemarks.push({ name: name || null, reason: refused.reason });
    }
    if (!geometries.length) {
      if (!read.refused.length) {
        unsupported++;
        unsupportedPlacemarks.push({ name: name || null, reason: unsupportedReason(bodyScan) });
      }
      continue;
    }
    for (const geometry of geometries) {
      placemarks.push({
        name: name || null,
        description: description || null,
        geometry: geometry,
        lengthM: geometry.type === 'LineString' ? Math.round(pathLengthM(geometry.coords) * 10) / 10 : null
      });
    }
  }

  return {
    name: docName,
    placemarks: placemarks,
    unsupported: unsupported,
    unsupportedPlacemarks: unsupportedPlacemarks,
    droppedCoordinates: droppedCoordinates
  };
}

/**
 * A longitude as a key: `geo.wrapLon` puts 180 and -180 on one meridian, `precision` places say how
 * coarse a match may be, and the wrap is applied **again after the rounding** because rounding can
 * carry a figure across the line - `179.9999999` printed to six places is `180.000000`, which is the
 * far side's answer and has to join it rather than spell a third key. A longitude a hair inside the
 * line is 1.1 cm away, inside the ~0.11 m a sixth-place key resolves, so folding it loses nothing
 * real.
 */
function lonKey(lon: number, precision: number): string {
  return wrapLon(Number(wrapLon(lon).toFixed(precision))).toFixed(precision);
}

/**
 * One point's identity at `precision` decimal places.
 *
 * Longitude is keyed where `wrapLon` puts it, not where the exporter wrote it: keying it raw made the
 * same closure at 180 and at -180 two points, two ONTs, and two drops for one property (gh#1059).
 * Latitude has no seam and is a plain round.
 */
function keyOf(point: Coordinate, precision?: number): string {
  const p = precision === undefined ? 6 : precision;
  return point.lat.toFixed(p) + ',' + lonKey(point.lon, p);
}

/**
 * One vertex of a line, measured from the line's own reference longitude **the short way round**.
 *
 * A line that crosses the meridian is not folded by `lonKey` alone: its two ends are 179.99 and
 * -179.99, which `wrapLon` rightly keeps apart because they are 2.1 km apart through the seam. What
 * makes the same street drawn from 180 westward equal to the one drawn from -180 eastward is
 * measuring every vertex against one reference with `geo.lonDelta`, exactly as `demand` keys a
 * property. `+ 0` folds `-0` into `0`, so a vertex a hair west of the reference is not a second key.
 */
function vertexKey(point: KmlCoordinate, refLon: number, precision: number): string {
  return point.lat.toFixed(precision) + ',' + (Number(lonDelta(refLon, point.lon).toFixed(precision)) + 0);
}

/**
 * The identity of a route: every vertex, not just the two ends.
 *
 * Two different streets can share both endpoints - a side street leaving the main road and returning
 * to it, a ring drawn as two arcs, a slip road beside the main carriageway - and keying a duplicate
 * on the ends alone dropped the second line as if it were the same route exported twice. The losing
 * route never reached `street.buildGraph`, so the planner routed around a street that is on the
 * drawing and could call a property unreachable. A duplicate is the same line, vertex for vertex, in
 * either direction (gh#629).
 */
function routeKey(coords: KmlCoordinate[], precision: number): string {
  // One reference for the whole line, and one that does **not** depend on which end you read from:
  // the westernmost longitude on it, wrapped. A first-vertex reference made the forward and the
  // backward reading live in two frames (reversing negates every delta), so the same line drawn the
  // other way round grew a second key - the very duplicate gh#629 removed.
  const refLon = coords.reduce(function (west, point) {
    const lon = wrapLon(point.lon);
    return lon < west ? lon : west;
  }, wrapLon(coords[0].lon));
  const keys = coords.map(function (point) { return vertexKey(point, refLon, precision); });
  // The frame is part of the key. Deltas alone are a shape, not a place: a street from 0 to 1 deg and
  // one from 180 to -179 are the same sequence of deltas from their own westernmost vertex, and keying
  // them on the shape alone dropped one of them as a duplicate of the other.
  const frame = 'l:' + lonKey(refLon, precision) + '|';
  const forward = frame + keys.join(';');
  // Direction is not part of a line. The same alignment drawn the other way round is the same duct,
  // and `street.Graph._sameDrawing` already compares a vertex list in both directions - so a graph
  // built from these routes merged the reversed copy while `classify` counted it as a second street
  // and added its length again: /api/import/kml answered 2 routes and 22 239 m for an 11 119.5 m
  // line that /api/import/network answered as `edges: 1` (gh#629). The smaller of the two orders is
  // the key, so either drawing names the one line and the one read first is the one kept.
  const backward = frame + keys.slice().reverse().join(';');
  return forward <= backward ? forward : backward;
}

/**
 * Split placemarks into what this planner can use.
 *
 *   routes  - LineStrings, ready to become cable spans (length measured here)
 *   points  - Points, candidates for closures, splitters, ONTs
 *   skipped - anything else, with the reason, so the user is not told "imported 40 items" and
 *             left to discover that 12 of them vanished
 *
 * `dedupe` drops a line it has already read, vertex for vertex (a KMZ exported twice), and reports
 * how many it dropped. Two routes that share only their ends are different streets and both survive.
 *
 * `precision` is the number of decimal places a point or a vertex is keyed at (6 by default, about
 * 0.11 m), and it is refused by `decimal.assertPrecision` when the caller names a count `toFixed`
 * cannot write - the same guard, and the same sentence, that `demand.dedupe` applies. Before
 * gh#1133 it reached `toFixed` raw: `NaN` was written as 0 places, so two points 400 m apart became
 * one key and one ONT, `'6'` and `1.5` were coerced to a radius nobody asked for, and `-1` threw a
 * `RangeError` about `toFixed` rather than a refusal naming the option.
 */
export function classify(parsed: ParsedKml | null | undefined, opts?: ClassifyOptions): ClassifiedKml {
  const o = opts || {};
  assertPrecision(o.precision);
  const precision = o.precision === undefined ? 6 : o.precision;
  const seen = new Set<string>();
  const routes: KmlRoute[] = [];
  const points: KmlPoint[] = [];
  const skipped: SkippedGeometry[] = [];
  let duplicates = 0;

  for (const pm of (parsed && parsed.placemarks) || []) {
    if (pm.geometry.type === 'LineString') {
      const first = pm.geometry.coords[0];
      const last = pm.geometry.coords[pm.geometry.coords.length - 1];
      const key = routeKey(pm.geometry.coords, precision);
      if (seen.has(key)) { duplicates++; continue; }
      seen.add(key);
      routes.push({
        name: pm.name,
        description: pm.description,
        points: pm.geometry.coords,
        lengthM: pm.lengthM,
        ends: [first, last],
        // Tuples this route had to drop. A route quoted at its survivor length must say that it lost
        // a bend, or the length reads as the survey's own measurement.
        dropped: pm.geometry.dropped
      });
    } else if (pm.geometry.type === 'Point') {
      const at = pm.geometry.coords[0];
      const key = 'p:' + keyOf(at, precision);
      if (seen.has(key)) { duplicates++; continue; }
      seen.add(key);
      points.push({ name: pm.name, description: pm.description, lat: at.lat, lon: at.lon });
    } else {
      // The reason is a noun phrase because it is *composed*: `engine/street.js` writes
      // `"<placemark>" holds <reason>` into its refusal, and "holds polygons are not imported as
      // cable routes" is not a sentence. `/api/import/kml` shows it beside the same names.
      skipped.push({ name: pm.name, type: pm.geometry.type, reason: 'a polygon - a boundary is not a cable route' });
    }
  }

  // The placemarks the parse could not read at all, folded into the same list as the geometry it
  // could read but skipped: one list of everything that did not make it, each with its reason.
  // `parsed.unsupportedPlacemarks` is optional because a `ParsedKml` assembled by hand may predate
  // it - the count is then carried and the names are not, which is honest about what is known.
  const unread = Array.isArray(parsed?.unsupportedPlacemarks) ? parsed.unsupportedPlacemarks : [];
  for (const u of unread) {
    skipped.push({ name: u.name, type: 'unsupported', reason: u.reason });
  }
  const unsupported = typeof parsed?.unsupported === 'number' ? parsed.unsupported : unread.length;

  const routeM = routes.reduce(function (n, r) { return n + (r.lengthM === null ? 0 : r.lengthM); }, 0);
  // The parse already counted every tuple it could not read, including the ones inside a placemark
  // that lost its only coordinate and is reported as unsupported. Report that figure rather than
  // re-adding the survivors, which would under-count exactly the case worth seeing.
  const droppedCoordinates = typeof parsed?.droppedCoordinates === 'number'
    ? parsed.droppedCoordinates
    : ((parsed && parsed.placemarks) || []).reduce(function (n, pm) { return n + pm.geometry.dropped; }, 0);
  return {
    routes: routes,
    points: points,
    skipped: skipped,
    unsupported: unsupported,
    duplicates: duplicates,
    droppedCoordinates: droppedCoordinates,
    routeM: Math.round(routeM * 10) / 10
  };
}

function readCentralDirectory(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  const floor = Math.max(0, buf.length - 66000); // EOCD comment can be up to 64 KiB
  for (let i = buf.length - 22; i >= floor; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip archive: no end-of-central-directory record');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (cdOffset === 0xffffffff) throw new Error('Zip64 archives are not supported');

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const uncompSize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.slice(p + 46, p + 46 + nameLen).toString('utf8');
    entries.push({ name: name, method: method, compSize: compSize, uncompSize: uncompSize, localOffset: localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * The most one archive entry may expand to, in bytes.
 *
 * The upload endpoints read at most 25 MiB (`MAX_UPLOAD_BYTES` in `server/index.js`), and KML text
 * deflates about 1000:1 - measured here, 150 MiB of document compressed to 149 KiB and inflated
 * again in 104 ms. With no limit the largest upload asks this single-threaded server to allocate
 * gigabytes, and `Buffer.toString` refuses past 512 MiB anyway, so the caller's file would be
 * answered with Node's own sentence rather than a refusal naming theirs. 64 MiB is far past any
 * drawing this reader parses inside a request, and the figure is per entry: a KMZ that ships a
 * large overlay beside `doc.kml` still imports.
 */
const MAX_KMZ_ENTRY_BYTES = 64 * 1024 * 1024;

/** The refusal for an entry past `MAX_KMZ_ENTRY_BYTES`, naming the entry, its figure and the cap. */
function entryTooBig(name: string, how: string): Error {
  return new Error('the KMZ entry "' + name + '" ' + how + ' past the ' +
    (MAX_KMZ_ENTRY_BYTES / (1024 * 1024)).toFixed(0) + ' MiB one upload may expand to here - ' +
    'text compresses about 1000:1, so a few hundred kilobytes of deflate can ask for gigabytes, and ' +
    'the whole document is held in memory to read it: re-zip the drawing without the archive, or ' +
    'split it');
}

function extractEntry(buf: Buffer, entry: ZipEntry): Buffer {
  const lh = entry.localOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) {
    throw new Error('bad local header for zip entry "' + entry.name + '"');
  }
  // The directory states the size already, so a figure past the cap is refused before any bytes are
  // touched. 0 is "not stated" - a writer that streams an entry fills the size in with a data
  // descriptor - and 0xffffffff is the Zip64 marker, a size this reader cannot read (refused above).
  if (entry.uncompSize > 0 && entry.uncompSize !== 0xffffffff &&
      entry.uncompSize > MAX_KMZ_ENTRY_BYTES) {
    throw entryTooBig(entry.name,
      'declares ' + (entry.uncompSize / (1024 * 1024)).toFixed(1) + ' MiB uncompressed,');
  }
  // A stored entry's uncompressed size *is* its data length, so the same bound applies to what is
  // about to be handed back as the document.
  if (entry.method === 0 && entry.compSize > MAX_KMZ_ENTRY_BYTES) {
    throw entryTooBig(entry.name,
      'carries ' + (entry.compSize / (1024 * 1024)).toFixed(1) + ' MiB stored,');
  }
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const start = lh + 30 + nameLen + extraLen;
  const data = buf.slice(start, start + entry.compSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) {
    // The declared size is a writer's claim; the inflater's own output limit is the guarantee, so a
    // directory that states 0 cannot expand without a bound either.
    try {
      return zlib.inflateRawSync(data, { maxOutputLength: MAX_KMZ_ENTRY_BYTES });
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === 'ERR_BUFFER_TOO_LARGE') throw entryTooBig(entry.name, 'inflates');
      throw err;
    }
  }
  throw new Error('unsupported compression method ' + entry.method + ' for "' + entry.name + '"');
}

/**
 * Is this zip entry the archive's own bookkeeping rather than a document?
 *
 * A KMZ compressed on a Mac - Finder's "Compress", or `zip -r estate.kmz estate/` - carries an
 * AppleDouble companion for every file: `__MACOSX/._doc.kml`, a binary resource fork whose *name*
 * ends in `.kml`. Picking an entry by its extension alone therefore chose the fork over the drawing.
 * Measured on this engine, a two-entry archive (`__MACOSX/._doc.kml` + a one-street `doc.kml`):
 * `parseKmz` threw `not a KML document: no <kml> root element`, and `POST /api/import/kml` answered
 * that sentence as a `400` - a refusal blaming a drawing that is intact, because the bytes it read
 * were never the drawing. The fork has no geometry a reader could use, so it is skipped by name:
 * the `__MACOSX/` folder anywhere in the path, or a basename beginning `._` (an AppleDouble may be
 * stored beside its file rather than under that folder).
 */
function archiveMetadataEntry(name: string): boolean {
  const base = name.slice(name.lastIndexOf('/') + 1);
  return name.indexOf('__MACOSX/') === 0 || base.indexOf('._') === 0;
}

/**
 * The entry that carries the KMZ's drawing, or `null` when the archive holds none.
 *
 * The KML convention names the main document `doc.kml` (OGC 12-007, "KMZ file contents": an archive
 * "must contain one KML file named doc.kml"), so that entry wins when several are present - a KMZ
 * that ships `doc.kml` beside a legend or a second overlay has one document a planner means, and
 * central-directory order is the archive writer's business, not the drawing's. With no `doc.kml`,
 * the first remaining `.kml` in that order is read, which is the behaviour every single-document KMZ
 * already had. Bookkeeping entries (`archiveMetadataEntry`) are never candidates, so an archive whose
 * only `.kml` name is an AppleDouble fork is refused as having no drawing rather than parsed as one.
 */
function kmlEntryOf(entries: readonly ZipEntry[]): ZipEntry | null {
  const documents = entries.filter(function (e) {
    return !archiveMetadataEntry(e.name) && /\.kml$/i.test(e.name);
  });
  if (!documents.length) return null;
  const named = documents.find(function (e) { return /^doc\.kml$/i.test(e.name); });
  return named || documents[0];
}

/** Read the KMZ's drawing - `doc.kml` when the archive names one, otherwise its first `.kml`. */
export function kmzToKml(buf: Buffer): string {
  if (!Buffer.isBuffer(buf)) throw new TypeError('kmzToKml needs a Buffer');
  const entries = readCentralDirectory(buf);
  const kmlEntry = kmlEntryOf(entries);
  if (!kmlEntry) throw new Error('the KMZ contains no .kml file');
  return extractEntry(buf, kmlEntry).toString('utf8');
}

export function parseKmz(buf: Buffer): ParsedKml {
  return parseKml(kmzToKml(buf));
}
