'use strict';
/**
 * Street and duct geometry: the graph a run actually follows.
 *
 * Straight-line distance times a detour factor is a guess. A cable follows a street, a duct bank or a
 * pole line, and on a real development the difference is not a constant factor - it is "up to the
 * junction, along the main road, back down the cul-de-sac". This module turns imported geometry into
 * a graph and answers the only two questions the designer asks of it:
 *
 *   routeTree()  what does the cable tree look like from here to these properties?
 *   routePath()  what is the run from here to this one property?
 *
 * Geometry comes in as KML (`kml.js` already reads it) or as plain JSON polylines. No map download:
 * the server makes no outbound requests, so the graph is whatever the user imported.
 *
 * Three decisions worth knowing:
 *
 * 1. **Terminals are snapped onto edges, and the gap is a real length.** A house is not on the
 *    centreline; the distance from the property to the point it joins the street is the drop, and it
 *    is carried as `spurM` rather than rounded away.
 * 2. **The tree is the union of shortest paths from the root, pruned to nothing that serves no
 *    terminal.** That is not the optimal Steiner tree, and pretending otherwise would be a much
 *    larger piece of work; it is the tree a planner actually draws, it is deterministic, and its
 *    length is the true sum of street edges rather than the same segment counted once per customer.
 * 3. **Degree-2 junctions with nothing attached are contracted.** A street polyline with forty
 *    vertices is one cable run, not forty spans - the route is kept as geometry, the length as one
 *    number.
 */

const geo = require('./geo');
const kml = require('./kml');
// The coordinate-alias sentences every other point reader answers (`lng` for `lon`, `latitude` for
// `lat`): gh#895.
const designFields = require('./design-fields');

const VERTEX_PRECISION = 6;        // ~0.11 m: two vertices this close are the same place
const DEFAULT_JOIN_M = 1.5;        // KML lines from different drawings rarely share exact endpoints
const DEFAULT_MAX_SNAP_M = 250;    // farther than this from any street, a property is not connected
const CROSSING_EPS_M = 0.05;       // shallower than this off the other line is a graze
const TWIN_EPS_DEG = 1e-6;         // ~0.11 m: a second copy of a drawing, not a second alignment
const EDGE_CELL_M = 200;           // bucket for the interior-vertex scan: a block, not a lane
const PAD_SLACK_M = 5;             // a query pad's slack: metres, not a cell (see `EdgeIndex.near`)

/**
 * A count and the noun it counts, written so the two agree: `1 edge`, `6 edges`.
 *
 * `routeMethod` and the auto-design note are prose a caller reads and a report quotes, and a graph
 * of one street - the shape a first import of a single road holds - read `street-graph (1 edges,
 * 0.138 km)` and "Routed along 1 street edges": one drawing described by a plural noun, in the two
 * sentences a planner reads before buying cable. docs/AUTO-DESIGN.md documents the shape as
 * `street-graph (N edges, X km)`, where `N` is a count rather than the word `1`, so the noun follows
 * the count - as it already does in the sentences beside it (`1 shared segment(s)` on the diversity
 * line, `1 splitter site(s)` on a candidate label).
 *
 * The plural is a trailing `s` on purpose, and the nouns this serves say why: `edge` and `street
 * edge` (both -s plurals). A noun that needs `-es` is not one of them; the day one is, it gets its
 * own rule rather than a silent `edgeses`.
 *
 * Here rather than in each caller because the route note is composed in two places - the design and
 * a link - and two copies of one grammar is how one of them comes to read `1 edges` alone.
 */
function countNoun(n, noun) {
  return n + ' ' + noun + (n === 1 ? '' : 's');
}

function isNum(v) { return typeof v === 'number' && isFinite(v); }
function round(n, places) {
  const f = Math.pow(10, places === undefined ? 2 : places);
  return Math.round(n * f) / f;
}
function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

/**
 * The longitudes of one polyline, as intervals inside [-180, 180].
 *
 * A road drawn across the antimeridian has points at 179.9 and -179.9, and a naive min/max reads that
 * as a box 359.8 deg wide - or, where the two ends are written the other way round, as min > max and
 * therefore as no box at all. An edge indexed under no cell is never offered to the interior-vertex
 * pass, so a side street drawn from it stays a second component and every property on the side street
 * is refused as unreachable. Unwrapping the polyline first (adding each step's shortest longitude
 * delta) makes the extent continuous - 179.9..180.1 - and shifting that frame by a turn and clipping
 * to [-180, 180] gives the one or two intervals the wrapped edge actually occupies.
 */
function lonSpans(points) {
  if (!points || !points.length) return [[0, 0]];
  let lon = points[0].lon;
  let min = lon;
  let max = lon;
  for (let i = 1; i < points.length; i++) {
    lon += geo.lonDelta(points[i - 1].lon, points[i].lon);
    if (lon < min) min = lon;
    if (lon > max) max = lon;
  }
  const spans = [];
  for (const shift of [-360, 0, 360]) {
    const lo = Math.max(-180, min + shift);
    const hi = Math.min(180, max + shift);
    if (lo <= hi) spans.push([lo, hi]);
  }
  return spans;
}

/** True when `lon` - or the same meridian a turn away - is inside one of the spans, padded. */
function spansNear(spans, lon, padDeg) {
  for (const shift of [-360, 0, 360]) {
    const l = lon + shift;
    for (const span of spans) {
      if (l >= span[0] - padDeg && l <= span[1] + padDeg) return true;
    }
  }
  return false;
}

/**
 * Accept the several shapes a caller may hand us and return `[{ id, coords }]` - or refuse an edge
 * it cannot read, by position, id and value (`normaliseLine`), never by shortening it or dropping it.
 */
function parseNetwork(input) {
  if (!input) throw new Error('no network geometry: supply edges or KML');

  if (typeof input === 'string') {
    return fromKml(input);
  }
  if (Array.isArray(input)) return normaliseLines(input);
  if (input.kml) return fromKml(input.kml);
  if (Array.isArray(input.edges)) return normaliseLines(input.edges);
  if (Array.isArray(input.routes)) return normaliseLines(input.routes);
  throw new Error('network geometry must be KML text, an array of polylines, or { edges: [...] }');
}

function fromKml(text) {
  const parsed = kml.parseKml(text);
  const classified = kml.classify(parsed, {});
  const lines = classified.routes.map(function (route, i) {
    return { id: 'kml-' + (i + 1), coords: route.points };
  });
  if (!lines.length) {
    // A file of recorded tracks is not a file of points: the old sentence answered "0 point(s) were
    // found instead", which names neither the placemark nor what it holds, so the one thing a user
    // needs - which placemark in my file is the problem, and why - was missing. `classify` folds
    // every placemark it could not turn into a route into `skipped` with those two facts; name the
    // first few and count the rest, because a 500-track export must not print a page into a 400.
    //
    // Every entry, not only `type === 'unsupported'`: a polygon is skipped under its own type, and
    // filtering it out answered a named polygon file "0 point(s) were found instead" with the
    // polygon - the one thing the file held - never mentioned (gh#445).
    const skipped = classified.skipped;
    const named = skipped.slice(0, 3).map(function (s) {
      return '"' + (s.name === null ? '(unnamed)' : s.name) + '" holds ' + s.reason;
    }).join('; ');
    const tail = skipped.length
      ? '; ' + skipped.length + ' placemark(s) hold no geometry this importer reads: ' + named +
        (skipped.length > 3 ? '; and ' + (skipped.length - 3) + ' more' : '')
      : '';
    throw new Error('the KML contains no LineStrings - a street network needs lines, not points ' +
      '(' + classified.points.length + ' point(s) were found instead' + tail + ')');
  }
  return lines;
}

function normaliseLines(list) {
  return list.map(function (line, i) { return normaliseLine(line, i, list.length); });
}

/** How a bad value looked, so the user can find the cell: `""`, `null`, `51.5`, `undefined`. */
function showValue(value) {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return String(value);
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  return typeof value;
}

/**
 * One imported edge, or a refusal that names it.
 *
 * The filter that used to live here kept the coordinates it could read and joined the street across
 * the gap: measured on this engine, a three-point street of two 692.6 m legs whose middle vertex
 * carried a blank longitude (a blank spreadsheet cell) imported as ONE straight 692.2 m edge - 693 m
 * of street gone, and the vertex that should have been a node was not one, so a property beside it
 * was refused as "not on the street network": the candidate's symptom named, not the geometry fault
 * the importer had already seen. A line whose every vertex was unreadable was dropped and not
 * counted, so an import with one good road and one unreadable one answered `edges: 1` and said
 * nothing about the missing road (gh#195).
 *
 * So an edge that cannot be read is refused here, by position and by value, before anything is
 * measured. That is the same rule the KML reader applies one layer up (an unreadable placemark is
 * named, not only counted, gh#176) and the same rule the BOM applies to a span: one undefendable
 * metre spoils the design, so the answer is a 400 the caller can act on, never a shorter street.
 */
function normaliseLine(line, i, total) {
  const where = 'edge ' + (i + 1) + ' of ' + total +
    (line && typeof line.id === 'string' && line.id ? ' "' + line.id + '"' : '');
  const coords = line && (line.coords || line.points || line.geometry);
  if (!Array.isArray(coords)) {
    throw new TypeError('network ' + where + ' has no coordinates - an edge needs a `coords` array ' +
      'of at least two { lat, lon } points');
  }
  if (coords.length < 2) {
    throw new TypeError('network ' + where + ' has ' + coords.length + ' coordinate' +
      (coords.length === 1 ? '' : 's') + ' - a street edge needs at least two { lat, lon } points');
  }
  const clean = [];
  for (let k = 0; k < coords.length; k++) {
    const p = coords[k];
    if (!geo.isCoordinate(p)) {
      // gh#895: a point placed under `lng` is a coordinate one key from where this reader looks, not
      // a point with no longitude - `lat 51.5, lon undefined` names the lookup and hides the key the
      // caller wrote. The alias sentence is the one every other coordinate object an API body carries
      // already answers (`engine/design-fields.ts`); the shape words below keep the point that really
      // is short an axis, and the tuple, which no order can be guessed for.
      const at = 'network ' + where + ' coordinate ' + (k + 1);
      const alias = designFields.latitudeAliasProblem(p, at) || designFields.longitudeAliasProblem(p, at);
      if (alias) {
        throw new TypeError(alias + ' Dropping it would join the street across the gap and measure a ' +
          'route that is not there');
      }
      // A point is `{ lat, lon }`. An array has no `lat` or `lon` property, so the old sentence
      // printed `lat undefined, lon undefined` for a caller who wrote a real tuple - KML orders a
      // coordinate `lon,lat`, and a GeoJSON-style pair is the same two numbers in the wrong shape.
      // That named the reader's lookup, not the value that arrived, and so named nothing to fix.
      // The tuple is still refused: an order cannot be guessed from a bare pair.
      const got = Array.isArray(p)
        ? (p.length ? 'a ' + p.length + '-value array' : 'an empty array') +
          ' - a point is { lat, lon }, not [lon, lat]'
        : p && typeof p === 'object'
          ? 'lat ' + showValue(p.lat) + ', lon ' + showValue(p.lon)
          : (p === null ? 'null' : 'a ' + typeof p);
      throw new TypeError('network ' + where + ' has a coordinate that is not { lat, lon } at point ' +
        (k + 1) + ' of ' + coords.length + ' (' + got + ') - dropping it would join the street ' +
        'across the gap and measure a route that is not there');
    }
    clean.push({ lat: p.lat, lon: p.lon });
  }
  return { id: line.id || 'e' + i, coords: clean };
}

/**
 * Every edge, filed under the cells its bounding box touches.
 *
 * `snap` asks "which edge is nearest this property", and a town's property list is hundreds of points
 * against tens of thousands of edges. Scanning every edge per property took 1.6 s for 300 properties
 * on a 100 x 100 street grid (10,000 nodes, 19,800 edges) on 2026-12-07, and an auto-design run asks
 * the question once per candidate topology, not once per run: a 250-property synthesise on 70 x 70
 * streets took 7.5 s, of which the six snap passes were 3.9 s. The nodes have had a grid since the
 * join rule (`Graph._grid`); this is the same idea one level up, and `splitAtInteriorVertices` kept a
 * private copy of it per pass. One implementation now serves both, so the graph carries one map.
 *
 * A query is a *superset* of the edges that could be nearest: the box filter only ever offers a
 * candidate the linear scan would also have projected, and the caller compares them by the same rule
 * (distance, then edge id), so the answer is the scan's. The index is kept current by
 * `Graph.addEdge` and the `removeEdge` helper, so an edge that is split - by a snap or by
 * `planarize` - leaves the cells as two halves and no stale id can offer a trench that no longer
 * exists.
 */
class EdgeIndex {
  constructor(graph) {
    this.graph = graph;
    this.latStep = EDGE_CELL_M / 111132.95;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const node of graph.nodes.values()) {
      if (node.lat < minLat) minLat = node.lat;
      if (node.lat > maxLat) maxLat = node.lat;
    }
    // One step for the whole drawing: the bucket key is a hash, and a grid whose step changed per row
    // would file an edge under a cell no query ever looks at.
    const refLat = isNum(minLat) && isNum(maxLat) ? (minLat + maxLat) / 2 : 0;
    this.lonStep = EDGE_CELL_M / (111319.49 * Math.max(0.01, Math.cos((refLat * Math.PI) / 180)));
    this.cells = new Map();
    this.entries = new Map();
    for (const edge of graph.edges.values()) this.add(edge);
  }

  /** The box an indexed edge was filed under, or null when it is not in the index. */
  box(edgeId) {
    const entry = this.entries.get(edgeId);
    return entry ? entry.box : null;
  }

  add(edge) {
    if (!edge || !edge.geometry || this.entries.has(edge.id)) return;
    let minLat = Infinity;
    let maxLat = -Infinity;
    for (const p of edge.geometry) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
    }
    // Latitude is one interval; longitude is one or two, because a road across the antimeridian
    // occupies both ends of [-180, 180] and the middle of nothing (see `lonSpans`).
    const box = { minLat: minLat, maxLat: maxLat, spans: lonSpans(edge.geometry) };
    const keys = [];
    for (let y = Math.floor(box.minLat / this.latStep); y <= Math.floor(box.maxLat / this.latStep); y++) {
      for (const span of box.spans) {
        for (let x = Math.floor(span[0] / this.lonStep); x <= Math.floor(span[1] / this.lonStep); x++) {
          const key = y + ':' + x;
          keys.push(key);
          if (!this.cells.has(key)) this.cells.set(key, []);
          this.cells.get(key).push(edge.id);
        }
      }
    }
    this.entries.set(edge.id, { keys: keys, box: box });
  }

  remove(edgeId) {
    const entry = this.entries.get(edgeId);
    if (!entry) return;
    for (const key of entry.keys) {
      const list = this.cells.get(key);
      if (!list) continue;
      const at = list.indexOf(edgeId);
      if (at !== -1) list.splice(at, 1);
    }
    this.entries.delete(edgeId);
  }

  /**
   * Edge ids whose box lies within `padM` of `point`, sorted by id.
   *
   * The pad carries a few metres of slack. A metre is a different number of degrees by latitude, so
   * the pad computed at the point's own latitude can be a hair short of the pad at a slightly higher
   * one - a fraction of a millimetre over a 250 m radius - and `PAD_SLACK_M` covers it by orders of
   * magnitude without offering a cell's worth of edges the filter would then throw away.
   *
   * No radius (`Infinity` or absent) is the whole graph, which is the linear scan's answer.
   */
  near(point, padM) {
    if (!isNum(padM) || !isFinite(padM)) return Array.from(this.graph.edges.keys()).sort(cmp);
    const pad = Math.max(0, padM);
    const latPad = (pad + PAD_SLACK_M) / 111132.95;
    const lonPad = (pad + PAD_SLACK_M) / (111319.49 * Math.max(0.01, Math.cos((point.lat * Math.PI) / 180)));
    const y0 = Math.floor((point.lat - latPad) / this.latStep);
    const y1 = Math.floor((point.lat + latPad) / this.latStep);
    // A point near the line meets edges indexed under the columns a turn either side, exactly the
    // rule `spansNear` applies.
    const shifts = Math.abs(Math.abs(point.lon) - 180) < 3 * this.lonStep ? [-360, 0, 360] : [0];
    const seen = new Set();
    for (const shift of shifts) {
      const x0 = Math.floor((point.lon + shift - lonPad) / this.lonStep);
      const x1 = Math.floor((point.lon + shift + lonPad) / this.lonStep);
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const bucket = this.cells.get(y + ':' + x);
          if (bucket) for (const id of bucket) seen.add(id);
        }
      }
    }
    return Array.from(seen).sort(cmp);
  }
}

class Graph {
  constructor(opts) {
    const o = opts || {};
    this.precision = o.precision === undefined ? VERTEX_PRECISION : o.precision;
    this.joinToleranceM = isNum(o.joinToleranceM) ? o.joinToleranceM : DEFAULT_JOIN_M;
    this.nodes = new Map();
    this.edges = new Map();
    this.adjacency = new Map();
    this.nextNode = 1;
    this.nextEdge = 1;
    // How many edge additions were the *same drawing* as an edge already in the graph and went into
    // that edge instead (see `_sameDrawing`). A caller comparing what it imported with the graph it
    // got back has no other way to see where a segment went, and "the network lost a line" with no
    // count is the silence every importer in this engine was taught to avoid.
    this.duplicates = 0;
    this._grid = new Map();
    // Built on the first query (`snap`, or the interior-vertex pass) and kept current by `addEdge`
    // and `removeEdge`; null for a graph that is only ever built and searched.
    this._edgeIndex = null;
  }

  _cell(point) {
    const size = Math.max(1, this.joinToleranceM);
    const latStep = size / 111132.95;
    const lonStep = size / (111319.49 * Math.max(0.01, Math.cos(point.lat * Math.PI / 180)));
    return {
      x: Math.round(geo.wrapLon(point.lon) / lonStep),
      y: Math.round(point.lat / latStep)
    };
  }

  /**
   * Find a node at `point`, or create one. Near-coincident vertices are merged within
   * `joinToleranceM` (checked in the 9 surrounding grid cells, so two lines that meet either side of
   * a cell boundary still join).
   */
  nodeAt(point) {
    const cell = this._cell(point);
    // A vertex written as lon 180 and its twin written as -180 are the same place, but their grid
    // columns are a whole turn apart. Near the line the search also visits the columns one turn either
    // side, so the two are found and merged; everywhere else it is the three-by-three box it was.
    const size = Math.max(1, this.joinToleranceM);
    const lonStep = size / (111319.49 * Math.max(0.01, Math.cos((point.lat * Math.PI) / 180)));
    const columns = Math.round(360 / lonStep);
    const nearLine = Math.abs(Math.abs(point.lon) - 180) < 3 * lonStep;
    const bases = nearLine ? [cell.x - columns, cell.x, cell.x + columns] : [cell.x];
    let best = null;
    let bestDistance = Infinity;
    for (const baseX of bases) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const bucket = this._grid.get((baseX + dx) + ':' + (cell.y + dy));
          if (!bucket) continue;
          for (const id of bucket) {
            const node = this.nodes.get(id);
            const d = geo.distanceM(node, point);
            if (d < bestDistance - 1e-9 || (Math.abs(d - bestDistance) <= 1e-9 && best && cmp(node.id, best) < 0)) {
              bestDistance = d;
              best = node.id;
            }
          }
        }
      }
    }
    if (best && bestDistance <= this.joinToleranceM) return best;

    const id = 'v' + this.nextNode++;
    this.nodes.set(id, { id: id, lat: point.lat, lon: point.lon });
    this.adjacency.set(id, []);
    const bucketKey = cell.x + ':' + cell.y;
    if (!this._grid.has(bucketKey)) this._grid.set(bucketKey, []);
    this._grid.get(bucketKey).push(id);
    return id;
  }

  /**
   * The same polyline drawn twice, in either direction.
   *
   * An import routinely carries one duct more than once: a road drawn whole and again as the halves
   * Google Earth writes when it splits it, or the same line in two exports merged into one file.
   * Planarising the whole line at the shared vertex then re-creates the halves that are already
   * there, so the graph holds one trench two or three times over.
   *
   * Routing survives that (every copy has the same length) but the **protected-pair** search does
   * not: Suurballe will happily put one leg on each copy and report `disjoint: true, sharedM: 0`
   * for two legs that are the identical route - a site-to-site link whose diversity is a drawing
   * artefact. Measured on this engine before the collapse: a straight duct drawn whole plus its two
   * halves, with one real alternative round the north, answered two legs of 692.21 m each as
   * disjoint, and the north route was never considered.
   *
   * The tolerance is a centimetre, not `joinToleranceM`: two vertices this close are the same place,
   * but two *alignments* a metre apart between the same junctions (a ring road) are two ducts and
   * must stay two, because that is the diversity a planner is paying for.
   */
  _sameDrawing(p, q) {
    if (p.length !== q.length) return false;
    const eps = TWIN_EPS_DEG;
    function near(one, other) {
      return Math.abs(one.lat - other.lat) < eps && Math.abs(geo.lonDelta(one.lon, other.lon)) < eps;
    }
    let forward = true;
    for (let i = 0; i < p.length; i++) if (!near(p[i], q[i])) { forward = false; break; }
    if (forward) return true;
    for (let i = 0; i < p.length; i++) if (!near(p[i], q[p.length - 1 - i])) return false;
    return true;
  }

  addEdge(aId, bId, geometry) {
    if (aId === bId) return null;
    const a = this.nodes.get(aId);
    const b = this.nodes.get(bId);
    const points = geometry && geometry.length >= 2 ? geometry : [a, b];
    const lengthM = geo.pathLengthM(points);
    if (!(lengthM > 0)) return null;
    // One duct, drawn twice, is one duct. Adding the copy gives the diversity search a second
    // trench on the same alignment - see `_sameDrawing`.
    for (const entry of this.adjacency.get(aId) || []) {
      if (entry.to !== bId) continue;
      const twin = this.edges.get(entry.edgeId);
      if (twin && this._sameDrawing(points, twin.geometry)) {
        this.duplicates += 1;
        return twin;
      }
    }
    const id = 'e' + this.nextEdge++;
    const edge = { id: id, a: aId, b: bId, lengthM: lengthM, geometry: points };
    this.edges.set(id, edge);
    this.adjacency.get(aId).push({ edgeId: id, to: bId, lengthM: lengthM });
    this.adjacency.get(bId).push({ edgeId: id, to: aId, lengthM: lengthM });
    if (this._edgeIndex) this._edgeIndex.add(edge);
    return edge;
  }

  addLine(line) {
    let previous = null;
    for (const point of line.coords) {
      const id = this.nodeAt(point);
      if (previous && previous !== id) {
        this.addEdge(previous, id, [{ lat: this.nodes.get(previous).lat, lon: this.nodes.get(previous).lon }, point]);
      }
      previous = id;
    }
  }

  /** The edge index, built on first use and kept current by `addEdge` / `removeEdge`. */
  edgeIndex() {
    if (!this._edgeIndex) this._edgeIndex = new EdgeIndex(this);
    return this._edgeIndex;
  }

  stats() {
    let lengthM = 0;
    for (const edge of this.edges.values()) lengthM += edge.lengthM;
    return {
      nodes: this.nodes.size,
      edges: this.edges.size,
      // Segments that were the same drawing as an edge already present and were merged into it. A
      // count, because a merge the caller cannot see is a line the network lost without a word.
      duplicates: this.duplicates,
      lengthM: round(lengthM, 1),
      lengthKm: round(lengthM / 1000, 3)
    };
  }
}

function buildGraph(input, opts) {
  const graph = new Graph(opts);
  const lines = parseNetwork(input);
  // `normaliseLine` refuses every line it cannot read, so `lines` is empty only when the caller sent
  // none at all. The sentence used to describe the old filter - "no usable polylines ... each needs
  // at least two coordinates" - which named a reading of the input that no longer happens: an
  // `{ edges: [] }` body was told its lines were unusable when it had sent no lines (gh#198).
  if (!lines.length) {
    throw new TypeError('the network geometry has no edges - an import needs at least one line of ' +
      'two or more { lat, lon } coordinates');
  }
  for (const line of lines) graph.addLine(line);
  planarize(graph);
  const stats = graph.stats();
  if (!stats.edges) throw new Error('the network geometry produced no edges - are all the coordinates distinct?');
  return graph;
}

/** Project a point onto one edge. Returns `{ edgeId, segIndex, t, at, distM }`. */
function projectOnEdge(edge, point) {
  let best = null;
  for (let i = 1; i < edge.geometry.length; i++) {
    const a = edge.geometry[i - 1];
    const b = edge.geometry[i];
    const mPerDegLat = 111132.95;
    const mPerDegLon = 111319.49 * Math.cos((a.lat * Math.PI) / 180);
    // The segment's longitude span is taken the short way round, so a road drawn across the
    // antimeridian (179.9 -> -179.9) projects like the 200 m it is, and the projection is written back
    // as a real longitude rather than 180.1.
    const dLon = geo.lonDelta(a.lon, b.lon);
    const bx = dLon * mPerDegLon;
    const by = (b.lat - a.lat) * mPerDegLat;
    const px = geo.lonDelta(a.lon, point.lon) * mPerDegLon;
    const py = (point.lat - a.lat) * mPerDegLat;
    const len2 = bx * bx + by * by;
    let t = len2 === 0 ? 0 : (px * bx + py * by) / len2;
    t = Math.max(0, Math.min(1, t));
    const at = { lat: a.lat + (b.lat - a.lat) * t, lon: geo.wrapLon(a.lon + dLon * t) };
    const distM = geo.distanceM(point, at);
    if (!best || distM < best.distM - 1e-9) {
      best = { edgeId: edge.id, segIndex: i, t: t, at: at, distM: distM };
    }
  }
  return best;
}

/**
 * Project a point onto the nearest edge. Returns `{ edgeId, segIndex, t, at, distM }` or null.
 *
 * A finite `radiusM` narrows the search to the edges whose bounding box lies within that distance of
 * the point (plus a few metres of slack - see `EdgeIndex.near`), and answers null when the nearest
 * one is still farther away. The answer is the edge the full scan picks: an edge within the radius
 * has its box within the radius, so it is always a candidate, and the candidates are compared by the
 * same rule (distance, then id). It exists because the full scan is the cost of a design run -
 * `snap` passes the caller's `maxSnapM`, and an edge farther than that is about to be refused anyway.
 *
 * Without a radius every edge is projected, order and all: that is the reference the indexed path is
 * measured against, and a caller outside this file should keep using it when it wants the exact
 * nearest of everything.
 */
function nearestOnEdges(graph, point, radiusM) {
  let best = null;
  const limited = isNum(radiusM) && isFinite(radiusM);
  const edgeIds = limited
    ? graph.edgeIndex().near(point, radiusM)
    : Array.from(graph.edges.keys()).sort(cmp);
  for (const edgeId of edgeIds) {
    const found = projectOnEdge(graph.edges.get(edgeId), point);
    if (!found) continue;
    if (!best || found.distM < best.distM - 1e-9 ||
        (Math.abs(found.distM - best.distM) <= 1e-9 && cmp(edgeId, best.edgeId) < 0)) {
      best = found;
    }
  }
  return limited && best && best.distM > radiusM ? null : best;
}

/**
 * Split edges at vertices that land on their interior.
 *
 * A T-junction is the normal case in imported geometry: a side street drawn *from* the main road,
 * where the main road has no vertex at the junction. Merging only coincident vertices leaves the two
 * lines as separate components, so nothing on the side street is reachable from the main road - and
 * every property there comes back "not on the street network".
 */
function splitAtInteriorVertices(graph, tol) {
  let splits = 0;
  // The shared edge index, at edge scale: a node can only project onto an edge whose bounding box
  // touches the node's own cell (widened by `tol`), so the candidate list is the cells around the
  // node instead of every edge in the drawing. This pass kept a private copy of those buckets;
  // `snap` needs the same index, so there is one map on the graph (`Graph.edgeIndex`).
  const index = graph.edgeIndex();

  const nodeIds = Array.from(graph.nodes.keys()).sort(cmp);
  for (const nodeId of nodeIds) {
    const node = graph.nodes.get(nodeId);
    const latPad = tol / 111132.95;
    const lonPad = tol / (111319.49 * Math.max(0.01, Math.cos((node.lat * Math.PI) / 180)));
    for (const edgeId of index.near(node, tol)) {
      const edge = graph.edges.get(edgeId);
      if (!edge || edge.a === nodeId || edge.b === nodeId) continue;
      const box = index.box(edgeId);
      if (!box) continue;
      // A box that comes within `tol` of the node is the only one that can hold a point `tol` away,
      // and the cell query is a superset of that, so this filter never loses an edge the pass used
      // to consider.
      if (node.lat < box.minLat - latPad || node.lat > box.maxLat + latPad ||
          !spansNear(box.spans, node.lon, lonPad)) continue;
      const found = projectOnEdge(edge, node);
      if (!found || found.distM > tol) continue;
      if (found.t <= 1e-9 || found.t >= 1 - 1e-9) continue;
      const before = edge.geometry.slice(0, found.segIndex).concat([node]);
      const after = [node].concat(edge.geometry.slice(found.segIndex));
      // `removeEdge` takes the edge out of the index too, and `addEdge` files the two halves as they
      // are made, so the rest of this pass - and every snap after it - sees them.
      removeEdge(graph, edgeId);
      graph.addEdge(edge.a, nodeId, before);
      graph.addEdge(nodeId, edge.b, after);
      splits++;
    }
  }
  return splits;
}

/**
 * Where two segments cross with no vertex between them, in coordinates, or null.
 *
 * Both segments are projected into metres around `a1` and each segment's far end is measured against
 * the *other* line, so the test is a pair of signed perpendicular distances: opposite signs on both
 * lines means each line has the other's ends on either side, which is a transversal crossing. A
 * distance under `CROSSING_EPS_M` is not a crossing - that endpoint is lying on the line, a T
 * junction, and `splitAtInteriorVertices` is the pass that owns it.
 */
function segmentCrossing(a1, a2, b1, b2) {
  const mPerDegLat = 111132.95;
  const mPerDegLon = 111319.49 * Math.cos((a1.lat * Math.PI) / 180);
  // A at the origin, with the frame running from A to B; C and D wherever they fall.
  // Every longitude here is a short-way delta from A, so a crossing at the antimeridian is found where
  // it happens instead of 20,000 km away on the far side of the planet.
  const dLon = geo.lonDelta(a1.lon, a2.lon);
  const bx = dLon * mPerDegLon;
  const by = (a2.lat - a1.lat) * mPerDegLat;
  const cx = geo.lonDelta(a1.lon, b1.lon) * mPerDegLon;
  const cy = (b1.lat - a1.lat) * mPerDegLat;
  const dx = geo.lonDelta(a1.lon, b2.lon) * mPerDegLon;
  const dy = (b2.lat - a1.lat) * mPerDegLat;
  const len1 = Math.sqrt(bx * bx + by * by);
  const len2 = Math.sqrt((dx - cx) * (dx - cx) + (dy - cy) * (dy - cy));
  if (!(len1 > 0) || !(len2 > 0)) return null;

  const s1 = (bx * cy - by * cx) / len1;
  const s2 = (bx * dy - by * dx) / len1;
  const s3 = ((dx - cx) * -cy - (dy - cy) * -cx) / len2;
  const s4 = ((dx - cx) * (by - cy) - (dy - cy) * (bx - cx)) / len2;
  function straddles(p, q) {
    return (p > CROSSING_EPS_M && q < -CROSSING_EPS_M) || (p < -CROSSING_EPS_M && q > CROSSING_EPS_M);
  }
  if (!straddles(s1, s2) || !straddles(s3, s4)) return null;
  // The parameter is taken from the pair measured against the *other* line: s1/s2 locate the crossing
  // along B-D, so interpolating A->B with them puts the node three-quarters along a line the road
  // crosses at a quarter - invisible on a symmetric X, wrong on every real one.
  const t = s3 / (s3 - s4);
  return { lat: a1.lat + (a2.lat - a1.lat) * t, lon: geo.wrapLon(a1.lon + dLon * t) };
}

/**
 * Put a vertex where two lines cross between their own vertices.
 *
 * A T-junction has a vertex that lands on a line; a crossing has none on either line, so nothing
 * merges and the graph stays two components. That is every crossing drawn as two separate polylines,
 * which is how most exported KML arrives - and it made a whole road unreachable, reported by name as
 * "not on the street network" when the geometry itself was sound. Two streets at grade meet, so a
 * crossing becomes a node and both edges are cut at it by the vertex pass that follows.
 *
 * The assumption is stated because it is one: two networks that cross *without* connecting - a duct
 * passing under a street on another level - would be joined here. An import that means "no junction"
 * must offset the lines or supply the node itself.
 *
 * Candidates are pruned by a sweep over longitudes and then by bounding box, so a town-sized import
 * does not cost one intersection test per edge pair.
 */
function joinCrossings(graph) {
  const items = [];
  for (const edge of graph.edges.values()) {
    let minLat = Infinity, maxLat = -Infinity;
    for (const p of edge.geometry) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
    }
    // A wrapped edge spans both ends of the range, so its sort key is -180 and its upper bound 180:
    // it never breaks the sweep and is tested against every edge that shares its latitude band.
    const spans = lonSpans(edge.geometry);
    items.push({
      edge: edge, minLat: minLat, maxLat: maxLat,
      minLon: spans[0][0], maxLon: spans[spans.length - 1][1]
    });
  }
  items.sort(function (x, y) { return cmp(x.minLon, y.minLon) || cmp(x.edge.id, y.edge.id); });

  const points = [];
  for (let i = 0; i < items.length; i++) {
    const one = items[i];
    for (let j = i + 1; j < items.length; j++) {
      const two = items[j];
      if (two.minLon > one.maxLon) break;
      if (two.minLat > one.maxLat || two.maxLat < one.minLat) continue;
      const a = one.edge;
      const b = two.edge;
      if (a.a === b.a || a.a === b.b || a.b === b.a || a.b === b.b) continue;
      let found = null;
      for (let p = 1; p < a.geometry.length && !found; p++) {
        for (let q = 1; q < b.geometry.length && !found; q++) {
          found = segmentCrossing(a.geometry[p - 1], a.geometry[p], b.geometry[q - 1], b.geometry[q]);
        }
      }
      if (found) points.push(found);
    }
  }
  for (const point of points) graph.nodeAt(point);
  return points.length;
}

/**
 * Planarise: every place one line meets another is a vertex on both.
 *
 * Two passes, because they feed each other. Vertices land on edges (snaps, T-junctions), and crossings
 * land between two sets of vertices (X-junctions); the crossing pass creates the nodes, and the vertex
 * pass behind it cuts the lines that own them - including a third line the crossing node happens to
 * sit on. Splitting an edge never moves geometry, so it can never create a new crossing, and the two
 * passes settle in one round.
 */
function planarize(graph, toleranceM) {
  const tol = isNum(toleranceM) ? toleranceM : graph.joinToleranceM;
  let splits = splitAtInteriorVertices(graph, tol);
  const crossings = joinCrossings(graph);
  // No crossing means no new node for the vertex pass to cut, so the second pass is skipped: a graph
  // that only had T-junctions costs exactly what it cost before crossings were understood.
  if (crossings) splits += crossings + splitAtInteriorVertices(graph, tol);
  return splits;
}

/**
 * Snap a point onto the graph, splitting the edge it lands on.
 *
 * Returns `{ nodeId, spurM }`: the node to route from/to, and the length of the gap between the
 * property and the street (its drop, not a rounding error). Returns null when the point is farther
 * than `maxSnapM` from any edge - a property two kilometres from the nearest street is unresolved,
 * not "connected by a straight line".
 */
function snap(graph, point, opts) {
  const o = opts || {};
  const maxSnapM = isNum(o.maxSnapM) ? o.maxSnapM : DEFAULT_MAX_SNAP_M;
  // The radius is the distance the caller would refuse anyway: the index answers the edges within
  // `maxSnapM` (plus a few metres of slack), so the scan that used to walk every street in the town
  // is gone and a property off the network comes back null, exactly as before.
  const found = nearestOnEdges(graph, point, maxSnapM);
  if (!found) return null;

  const edge = graph.edges.get(found.edgeId);
  // Landing on an existing vertex needs no split.
  if (found.t <= 1e-6 && found.segIndex === 1) {
    return { nodeId: edge.a, spurM: round(found.distM, 2), at: graph.nodes.get(edge.a) };
  }
  if (found.t >= 1 - 1e-6 && found.segIndex === edge.geometry.length - 1) {
    return { nodeId: edge.b, spurM: round(found.distM, 2), at: graph.nodes.get(edge.b) };
  }

  const nodeId = graph.nodeAt(found.at);
  // Existing vertex? then the split is unnecessary.
  if (nodeId === edge.a || nodeId === edge.b) {
    return { nodeId: nodeId, spurM: round(found.distM, 2), at: graph.nodes.get(nodeId) };
  }

  const before = edge.geometry.slice(0, found.segIndex).concat([found.at]);
  const after = [found.at].concat(edge.geometry.slice(found.segIndex));
  // Remove the original edge and put the two halves in its place, keeping the node pair.
  removeEdge(graph, edge.id);
  graph.addEdge(edge.a, nodeId, before);
  graph.addEdge(nodeId, edge.b, after);
  return { nodeId: nodeId, spurM: round(found.distM, 2), at: graph.nodes.get(nodeId) };
}

function removeEdge(graph, edgeId) {
  const edge = graph.edges.get(edgeId);
  if (!edge) return;
  graph.edges.delete(edgeId);
  if (graph._edgeIndex) graph._edgeIndex.remove(edgeId);
  for (const id of [edge.a, edge.b]) {
    const list = graph.adjacency.get(id) || [];
    graph.adjacency.set(id, list.filter(function (entry) { return entry.edgeId !== edgeId; }));
  }
}

/**
 * The frontier of a shortest-path search: a binary min-heap of `{ d, id }`, ordered by distance and
 * then by node id.
 *
 * Selection was a full scan of every node id, **re-sorted on every iteration** - O(V^2 log V) for a
 * search that is O(E log V), on the one module whose stated input is a town. Measured on a 100 x 100
 * grid (10,000 nodes, 19,800 edges, a 10 km town at 100 m spacing) on 2026-11-28: 7,919 ms for one
 * Dijkstra with the scan, 20 ms with this heap. The tie-break is the scan's - a smaller id is popped
 * first at equal distance - so the parent map, and every route built from it, is unchanged;
 * `test/street-shortest-path-scale.test.js` pins both the time and the tie.
 */
function heapLess(a, b) {
  if (a.d !== b.d) return a.d < b.d;
  return a.id < b.id;
}

function heapPush(heap, entry) {
  heap.push(entry);
  let i = heap.length - 1;
  while (i > 0) {
    const up = (i - 1) >> 1;
    if (!heapLess(heap[i], heap[up])) break;
    const swap = heap[up];
    heap[up] = heap[i];
    heap[i] = swap;
    i = up;
  }
}

function heapPop(heap) {
  const top = heap[0];
  const last = heap.pop();
  if (heap.length && last !== undefined) {
    heap[0] = last;
    let i = 0;
    for (;;) {
      const left = i * 2 + 1;
      const right = left + 1;
      let min = i;
      if (left < heap.length && heapLess(heap[left], heap[min])) min = left;
      if (right < heap.length && heapLess(heap[right], heap[min])) min = right;
      if (min === i) break;
      const swap = heap[min];
      heap[min] = heap[i];
      heap[i] = swap;
      i = min;
    }
  }
  return top;
}

/**
 * Dijkstra with a deterministic tie-break: equal distance resolves by node id.
 *
 * `opts.targets` is the set of node ids the caller needs an answer for, and the search stops the
 * moment the last of them is settled. Dijkstra settles nodes in non-decreasing distance, so a node
 * popped after every target is settled can no longer improve a target's distance or its parent
 * chain: every target is left with the map entry a search of the whole graph would have given it.
 * Reachability is not guessed either - a target the root cannot reach is never settled, so the
 * frontier drains exactly as before and that target stays at Infinity. Nodes settled after the
 * last target were never estimated, so a caller who needs every distance must omit the option.
 */
function dijkstra(graph, rootId, opts) {
  const targets = opts && opts.targets ? opts.targets : null;
  let remaining = 0;
  if (targets) for (const id of targets) if (graph.nodes.has(id)) remaining++;
  const dist = new Map();
  const parent = new Map();
  const visited = new Set();
  for (const id of graph.nodes.keys()) dist.set(id, Infinity);
  if (!graph.nodes.has(rootId)) return { dist: dist, parent: parent };
  dist.set(rootId, 0);

  const frontier = [];
  heapPush(frontier, { d: 0, id: rootId });
  while (frontier.length) {
    const step = heapPop(frontier);
    if (visited.has(step.id)) continue;
    visited.add(step.id);
    // The last target is settled, so its distance and parent chain are final and nothing left in
    // the frontier can change them: stop here rather than relax the rest of the town.
    if (targets && targets.has(step.id) && --remaining === 0) break;
    const from = dist.get(step.id);
    const neighbours = (graph.adjacency.get(step.id) || []).slice()
      .sort(function (x, y) { return cmp(x.to, y.to); });
    for (const entry of neighbours) {
      const candidate = from + entry.lengthM;
      if (candidate < dist.get(entry.to) - 1e-9) {
        dist.set(entry.to, candidate);
        parent.set(entry.to, { nodeId: step.id, edgeId: entry.edgeId });
        heapPush(frontier, { d: candidate, id: entry.to });
      }
    }
  }
  return { dist: dist, parent: parent };
}

function geometryAtoB(graph, edge, fromId) {
  const points = edge.geometry;
  const forward = edge.a === fromId;
  return forward ? points.slice() : points.slice().reverse();
}

/** Walk parents from `nodeId` back to the root, returning an ordered path. */
function pathFromParents(graph, rootId, nodeId, parent) {
  if (nodeId === rootId) return { nodes: [rootId], edges: [], lengthM: 0, route: [] };
  const chain = [];
  let cursor = nodeId;
  const guard = new Set();
  while (cursor !== rootId) {
    if (guard.has(cursor)) throw new Error('cycle while walking the shortest-path tree at ' + cursor);
    guard.add(cursor);
    const step = parent.get(cursor);
    if (!step) return null;
    chain.push({ from: step.nodeId, to: cursor, edgeId: step.edgeId });
    cursor = step.nodeId;
  }
  chain.reverse();
  const nodes = [rootId];
  const route = [];
  let lengthM = 0;
  for (const step of chain) {
    const edge = graph.edges.get(step.edgeId);
    const geometry = geometryAtoB(graph, edge, step.from);
    for (const point of geometry) {
      const last = route[route.length - 1];
      if (!last || last.lat !== point.lat || last.lon !== point.lon) route.push({ lat: point.lat, lon: point.lon });
    }
    lengthM += edge.lengthM;
    nodes.push(step.to);
  }
  return { nodes: nodes, edges: chain, lengthM: lengthM, route: route };
}

/**
 * The routed tree: the union of shortest paths from `rootId` to every terminal, pruned to the edges
 * that serve one, contracted between the points a planner would actually mark.
 *
 * `terminals`: `[{ id, nodeId, spurM, label }]`, already snapped.
 * Returns logical nodes and edges (with the street geometry as `route`), the spur per terminal, and
 * any terminal the graph cannot reach.
 */
function routedTree(graph, rootId, terminals, opts) {
  const o = opts || {};
  // The only distances this tree reads are the terminals' own - every kept node is on the path to
  // one of them - so the search is asked for those ids and stops at the last of them settled
  // instead of at the far edge of the town. A PON design pays this once per splitter site, and
  // each site's houses are a few hundred metres across (gh#363).
  const targets = new Set();
  for (const terminal of terminals) {
    if (terminal.nodeId && graph.nodes.has(terminal.nodeId)) targets.add(terminal.nodeId);
  }
  const spt = dijkstra(graph, rootId, { targets: targets });
  const attach = new Map();       // nodeId -> [terminal]
  const unresolved = [];
  for (const terminal of terminals) {
    if (!terminal.nodeId || !spt.dist.has(terminal.nodeId) || spt.dist.get(terminal.nodeId) === Infinity) {
      unresolved.push(terminal.id);
      continue;
    }
    if (!attach.has(terminal.nodeId)) attach.set(terminal.nodeId, []);
    attach.get(terminal.nodeId).push(terminal);
  }

  // Which edges are on a path to a terminal?
  const usedEdges = new Set();
  const usedNodes = new Set([rootId]);
  for (const nodeId of attach.keys()) {
    let cursor = nodeId;
    const guard = new Set();
    while (cursor !== rootId) {
      if (guard.has(cursor)) break;
      guard.add(cursor);
      const step = spt.parent.get(cursor);
      if (!step) break;
      usedEdges.add(step.edgeId);
      usedNodes.add(cursor);
      usedNodes.add(step.nodeId);
      cursor = step.nodeId;
    }
  }

  // Children in the used tree, and the terminal count under each node.
  const children = new Map();
  for (const nodeId of usedNodes) {
    if (nodeId === rootId) continue;
    const step = spt.parent.get(nodeId);
    if (!step) continue;
    if (!children.has(step.nodeId)) children.set(step.nodeId, []);
    children.get(step.nodeId).push(nodeId);
  }
  for (const list of children.values()) list.sort(cmp);

  const terminalCount = new Map();
  const order = [];
  (function walk(id) {
    order.push(id);
    let count = (attach.get(id) || []).length;
    for (const child of children.get(id) || []) count += walk(child);
    terminalCount.set(id, count);
    return count;
  })(rootId);

  // Keep: the root, anything with a terminal attached, any real branch, and anything the caller wants.
  const keep = new Set([rootId]);
  for (const nodeId of usedNodes) {
    if (attach.has(nodeId)) keep.add(nodeId);
    if ((children.get(nodeId) || []).length >= 2) keep.add(nodeId);
    if (o.keep && o.keep(nodeId)) keep.add(nodeId);
  }

  const degree = new Map();
  for (const nodeId of usedNodes) {
    degree.set(nodeId, (children.get(nodeId) || []).length + (nodeId === rootId ? 0 : 1));
  }

  const nodes = [];
  const nodeIndex = new Map();
  function pushNode(nodeId) {
    if (nodeIndex.has(nodeId)) return nodeIndex.get(nodeId);
    const graphNode = graph.nodes.get(nodeId);
    const record = {
      key: nodeId,
      lat: graphNode.lat,
      lon: graphNode.lon,
      terminals: terminalCount.get(nodeId) || 0,
      degree: degree.get(nodeId) || 0,
      attachTerminals: (attach.get(nodeId) || []).map(function (t) { return t.id; }),
      isRoot: nodeId === rootId
    };
    nodes.push(record);
    nodeIndex.set(nodeId, nodes.length - 1);
    return nodeIndex.get(nodeId);
  }

  const edges = [];
  // From every kept node, follow each chain until the next kept node.
  for (const startId of Array.from(keep).sort(cmp)) {
    for (const child of (children.get(startId) || [])) {
      let cursor = child;
      let lengthM = 0;
      const route = [];
      const chainGuard = new Set();
      while (!keep.has(cursor)) {
        if (chainGuard.has(cursor)) break;
        chainGuard.add(cursor);
        const next = (children.get(cursor) || [])[0];
        if (!next) break;
        cursor = next;
      }
      // Rebuild the chain length and geometry from startId to cursor.
      const path = pathFromParents(graph, startId, cursor, spt.parent);
      if (!path) continue;
      lengthM = path.lengthM;
      for (const point of path.route) route.push(point);
      if (!route.length) {
        const a = graph.nodes.get(startId);
        const b = graph.nodes.get(cursor);
        route.push({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon });
      }
      pushNode(startId);
      pushNode(cursor);
      edges.push({
        from: startId,
        to: cursor,
        lengthM: round(lengthM, 2),
        route: route,
        terminals: terminalCount.get(cursor) || 0
      });
    }
  }

  // A root with nothing under it still has to exist as a node.
  pushNode(rootId);

  const spurs = new Map();
  for (const [nodeId, list] of attach.entries()) {
    for (const terminal of list) spurs.set(terminal.id, terminal.spurM === undefined ? 0 : terminal.spurM);
  }

  return {
    rootId: rootId,
    nodes: nodes,
    edges: edges,
    spurs: spurs,
    unresolved: unresolved,
    terminalCount: terminalCount,
    totalM: round(edges.reduce(function (n, e) { return n + e.lengthM; }, 0), 2),
    dist: spt.dist,
    parent: spt.parent
  };
}

/** One routed run from the root to a terminal: `{ lengthM, route }` or null when unreachable. */
function routePath(graph, rootId, nodeId, spt) {
  const tree = spt || dijkstra(graph, rootId);
  return pathFromParents(graph, rootId, nodeId, tree.parent);
}

// ---------------------------------------------------------------- protected (diverse) legs

function nodePoint(graph, nodeId) {
  const node = graph.nodes.get(nodeId);
  return { lat: node.lat, lon: node.lon };
}

/** Every arc of the graph in both directions, grouped by start node, sorted by edge id. */
function allArcs(graph) {
  const byNode = new Map();
  for (const id of graph.nodes.keys()) byNode.set(id, []);
  for (const edgeId of Array.from(graph.edges.keys()).sort(cmp)) {
    const edge = graph.edges.get(edgeId);
    byNode.get(edge.a).push({ to: edge.b, edgeId: edgeId, dir: 0, cost: edge.lengthM });
    byNode.get(edge.b).push({ to: edge.a, edgeId: edgeId, dir: 1, cost: edge.lengthM });
  }
  return byNode;
}

/**
 * Dijkstra over an arc map that carries its own costs (the residual graph's costs are not
 * `edge.lengthM`). Returns `{ arcs, cost }` or null when `toId` is unreachable.
 */
function shortestArcs(graph, byNode, fromId, toId) {
  if (!graph.nodes.has(fromId) || !graph.nodes.has(toId)) return null;
  const dist = new Map();
  const arrive = new Map();
  const visited = new Set();
  for (const id of graph.nodes.keys()) dist.set(id, Infinity);
  dist.set(fromId, 0);

  // Same heap and tie-break as `dijkstra`; this search stops at `toId` instead of finishing the tree,
  // and it runs once per augmentation of a protected-pair search, so the scan it replaces was paid
  // many times per link design.
  const frontier = [];
  heapPush(frontier, { d: 0, id: fromId });
  while (frontier.length) {
    const step = heapPop(frontier);
    if (visited.has(step.id)) continue;
    if (step.id === toId) break;
    visited.add(step.id);
    const from = dist.get(step.id);
    const arcs = (byNode.get(step.id) || []).slice().sort(function (x, y) {
      return cmp(x.edgeId + ':' + x.dir, y.edgeId + ':' + y.dir);
    });
    for (const arc of arcs) {
      const candidate = from + arc.cost;
      if (candidate < dist.get(arc.to) - 1e-9) {
        dist.set(arc.to, candidate);
        arrive.set(arc.to, { from: step.id, edgeId: arc.edgeId, dir: arc.dir, cost: arc.cost });
        heapPush(frontier, { d: candidate, id: arc.to });
      }
    }
  }
  if (!isFinite(dist.get(toId))) return null;

  const arcs = [];
  let cursor = toId;
  const guard = new Set();
  while (cursor !== fromId) {
    if (guard.has(cursor)) throw new Error('cycle in a shortest-path search at ' + cursor);
    guard.add(cursor);
    const step = arrive.get(cursor);
    if (!step) return null;
    arcs.push({ from: step.from, to: cursor, edgeId: step.edgeId, dir: step.dir, cost: step.cost });
    cursor = step.from;
  }
  arcs.reverse();
  return { arcs: arcs, cost: dist.get(toId) };
}

/** Turn a continuous arc chain into `{ nodes, edges, lengthM, route }`. */
function legFromArcs(graph, fromId, arcs) {
  const nodes = [fromId];
  const edges = [];
  const route = [];
  let lengthM = 0;
  let cursor = fromId;
  for (const arc of arcs) {
    if (arc.from !== cursor) throw new Error('the routed leg is not continuous at ' + cursor);
    const edge = graph.edges.get(arc.edgeId);
    const points = edge.a === arc.from ? edge.geometry : edge.geometry.slice().reverse();
    for (const point of points) {
      const last = route[route.length - 1];
      if (!last || last.lat !== point.lat || last.lon !== point.lon) {
        route.push({ lat: point.lat, lon: point.lon });
      }
    }
    edges.push({
      edgeId: edge.id,
      from: arc.from,
      to: arc.to,
      lengthM: round(edge.lengthM, 2),
      fromPoint: nodePoint(graph, arc.from),
      toPoint: nodePoint(graph, arc.to)
    });
    lengthM += edge.lengthM;
    cursor = arc.to;
    nodes.push(arc.to);
  }
  return { nodes: nodes, edges: edges, lengthM: round(lengthM, 2), route: route };
}

/** First path found over a pool of arcs (breadth-first, so it is deterministic), or null. */
function pathOverArcs(arcs, fromId, toId) {
  const byNode = new Map();
  for (const arc of arcs) {
    if (!byNode.has(arc.from)) byNode.set(arc.from, []);
    byNode.get(arc.from).push(arc);
  }
  for (const list of byNode.values()) {
    list.sort(function (a, b) { return cmp(a.edgeId + ':' + a.dir, b.edgeId + ':' + b.dir); });
  }
  const prev = new Map();
  prev.set(fromId, null);
  const queue = [fromId];
  while (queue.length) {
    const node = queue.shift();
    if (node === toId) break;
    for (const arc of byNode.get(node) || []) {
      if (prev.has(arc.to)) continue;
      prev.set(arc.to, { arc: arc, from: node });
      queue.push(arc.to);
    }
  }
  if (!prev.has(toId)) return null;
  const path = [];
  let cursor = toId;
  while (cursor !== fromId) {
    const step = prev.get(cursor);
    path.push(step.arc);
    cursor = step.from;
  }
  return path.reverse();
}

/**
 * The joints both legs pass through, as `{ nodeId, lat, lon }` sorted by id.
 *
 * Edge-disjoint is not diverse. Two legs can share no duct at all and still both run through the same
 * chamber, and that is an everyday shape rather than a contrived one: two ducts on either side of one
 * manhole, or a side street drawn from the middle of the main road (which `planarize` correctly turns
 * into a junction) both give two edge-disjoint legs and one shared joint. A fire, a flood or a single
 * excavation in that chamber takes out both legs, so "0 m shared" on its own is a diversity claim a
 * planner cannot sign off.
 *
 * The terminals are excluded: both legs must start at one site and end at the other, so the two sites
 * are shared by definition and saying so would refuse every circuit.
 */
function sharedJoints(graph, legs, fromId, toId) {
  if (legs.length < 2) return [];
  const seen = new Map();
  for (const leg of legs) {
    for (const nodeId of new Set(leg.nodes)) {
      if (nodeId === fromId || nodeId === toId) continue;
      seen.set(nodeId, (seen.get(nodeId) || 0) + 1);
    }
  }
  const joints = [];
  for (const nodeId of Array.from(seen.keys()).sort(cmp)) {
    if (seen.get(nodeId) < 2) continue;
    const point = nodePoint(graph, nodeId);
    joints.push({ nodeId: nodeId, lat: point.lat, lon: point.lon });
  }
  return joints;
}

/**
 * The tie-break two equally long legs are ordered by: their edge-id sequences.
 *
 * Not the length. The key used to be `lengthM.toFixed(3) + '|' + edgeIds` compared as one string,
 * and a string comparison of fixed-point decimals is only a numeric one while both figures have the
 * same number of integer digits: `"1710.240"` sorts before `"909.710"`, so a protected pair around
 * a block came back with the LONGER route first and the labels followed it (`link.design` names the
 * legs from this order). docs/AUTO-DESIGN.md states A-leg is the shorter route, so the A-leg, every
 * `A-leg:` warning and a lease scoped `leg: "a"` were attached to the wrong duct (gh#1076). Length
 * is compared as a number in `orderLegs`; this key is only what two equal lengths fall back on.
 */
function legOrderKey(leg) {
  return leg.edges.map(function (e) { return e.edgeId; }).join(',');
}

/**
 * Legs are ordered by length, then by edge-id sequence: the shorter route is the A-leg, and a re-run
 * cannot swap two legs of the same length.
 */
function orderLegs(legs) {
  return legs.slice().sort(function (a, b) {
    if (a.lengthM !== b.lengthM) return a.lengthM - b.lengthM;
    return cmp(legOrderKey(a), legOrderKey(b));
  });
}

/**
 * The answer for a pair of sites the graph joins by exactly one route.
 *
 * There is no second leg to draw and no duct to share: a "fewest shared metres" leg on a graph with
 * one path is the same path again, and reporting it as a second leg quoted the corridor's cable
 * twice and called the pair "diverse except N m" when there was nothing beside it. `link.design`
 * already had the sentence and the warning for this method; nothing could reach them.
 */
function singleRouteAnswer(graph, fromId, first) {
  return {
    legs: [legFromArcs(graph, fromId, first.arcs)],
    shared: [],
    sharedM: 0,
    disjoint: false,
    sharedNodes: [],
    method: 'single-route'
  };
}

/** True when two searches returned the same route: the same edges, each in the same direction. */
function sameArcs(a, b) {
  if (a.length !== b.length) return false;
  function key(arc) { return arc.edgeId + ':' + arc.dir; }
  const left = a.map(key).sort();
  const right = b.map(key).sort();
  for (let i = 0; i < left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}

/**
 * Two legs between the same pair of nodes, as diverse as the graph allows.
 *
 * Suurballe's algorithm: find the shortest path, reverse its arcs at negative cost, find the shortest
 * path in that residual graph (Johnson potentials, taken from the first shortest-path tree, keep every
 * residual cost non-negative), then cancel the arcs the two searches used in opposite directions. What
 * is left decomposes into two edge-disjoint paths - and only then does "protected" mean anything.
 *
 * A ring gives two legs of half the ring each and 0 m shared. When the graph offers no edge-disjoint
 * pair, falling back to "two shortest paths" would have called one trench diverse, so the second leg
 * is the cheapest one that minimises *shared metres* (shared edges carry a penalty larger than the
 * whole network), with the shared segments returned by name and metres. "Diverse until the last duct"
 * is a real answer and it is printed, not hidden.
 *
 * When the graph has only ONE route between the sites (one corridor into the building, the normal
 * case) there is no second leg at all: a fewest-shared-metres leg there is the first path again, which
 * is not a pair, bought the trench's cable twice and is what the documented single-route method
 * answers. The one route is returned alone, named as such.
 *
 * `sharedNodes` is the other half of the diversity answer: the joints (interior vertices, both
 * terminals excluded) that both legs pass through. Edge-disjoint routes can still meet in one chamber
 * - two ducts on either side of one manhole is the everyday case - and a single failure there takes
 * out both legs, so the metres alone do not describe the protection. It is reported, never routed
 * around: the pair stays the minimum-cost edge-disjoint pair, which is the documented method.
 *
 * Returns null when the graph does not connect the two nodes at all.
 */
function diversePaths(graph, fromId, toId, opts) {
  const o = opts || {};
  if (!graph || !graph.nodes.has(fromId) || !graph.nodes.has(toId)) return null;
  if (fromId === toId) throw new Error('a link needs two different points on the network');

  const first = shortestArcs(graph, allArcs(graph), fromId, toId);
  if (!first) return null;

  const usedByFirst = new Map();
  for (const arc of first.arcs) usedByFirst.set(arc.edgeId, arc.dir);

  // Residual graph. A first-path arc is only available reversed and at negative cost; every other
  // edge is available both ways. Potentials h() are the first-path distances.
  const tree = dijkstra(graph, fromId);
  const residual = new Map();
  for (const id of graph.nodes.keys()) residual.set(id, []);
  function pushResidual(edge, dir, cost) {
    const from = dir === 0 ? edge.a : edge.b;
    const to = dir === 0 ? edge.b : edge.a;
    const hFrom = tree.dist.get(from);
    const hTo = tree.dist.get(to);
    if (!isFinite(hFrom) || !isFinite(hTo)) return;
    residual.get(from).push({ to: to, edgeId: edge.id, dir: dir, cost: cost + hFrom - hTo });
  }
  for (const edgeId of Array.from(graph.edges.keys()).sort(cmp)) {
    const edge = graph.edges.get(edgeId);
    if (usedByFirst.has(edgeId)) {
      pushResidual(edge, 1 - usedByFirst.get(edgeId), -edge.lengthM);
    } else {
      pushResidual(edge, 0, edge.lengthM);
      pushResidual(edge, 1, edge.lengthM);
    }
  }

  const second = shortestArcs(graph, residual, fromId, toId);
  if (second) {
    // Cancel arcs the two searches used in opposite directions.
    const byEdge = new Map();
    for (const arc of first.arcs.concat(second.arcs)) {
      if (!byEdge.has(arc.edgeId)) byEdge.set(arc.edgeId, []);
      byEdge.get(arc.edgeId).push(arc);
    }
    const pool = [];
    for (const edgeId of Array.from(byEdge.keys()).sort(cmp)) {
      const group = byEdge.get(edgeId);
      if (group.length === 2 && group[0].dir !== group[1].dir) continue;
      pool.push(group[0]);
    }
    const firstLeg = pathOverArcs(pool, fromId, toId);
    if (firstLeg) {
      const rest = pool.filter(function (arc) { return firstLeg.indexOf(arc) === -1; });
      const secondLeg = pathOverArcs(rest, fromId, toId);
      if (secondLeg) {
        const legs = orderLegs([
          legFromArcs(graph, fromId, firstLeg),
          legFromArcs(graph, fromId, secondLeg)
        ]);
        const seen = new Set();
        let disjoint = true;
        for (const leg of legs) {
          for (const edge of leg.edges) {
            if (seen.has(edge.edgeId)) disjoint = false;
            seen.add(edge.edgeId);
          }
        }
        if (disjoint) {
          // Edge-disjoint, but check the joints: two legs that share no duct can still meet in one
          // chamber, and that is a common point of failure the metres do not show.
          return {
            legs: legs,
            shared: [],
            sharedM: 0,
            disjoint: true,
            sharedNodes: sharedJoints(graph, legs, fromId, toId),
            method: 'suurballe'
          };
        }
      }
    }
  }

  // No edge-disjoint pair exists. Take the path that shares the fewest metres with the first one,
  // shortest first when two share equally: a shared metre costs more than the entire network, so
  // the search avoids sharing before it shortens itself.
  let totalM = 0;
  for (const edge of graph.edges.values()) totalM += edge.lengthM;
  const weighted = allArcs(graph);
  for (const list of weighted.values()) {
    // The penalty is carried by the metre, not by the arc. A flat penalty per shared arc
    // minimised the *number* of shared ducts and then, among equal counts, the shorter leg - so
    // one 226 m pair beat a 47 m longer pair sharing 193 m, and `sharedM` overstated the loss.
    for (const arc of list) if (usedByFirst.has(arc.edgeId)) arc.cost = arc.cost * (totalM + 2);
  }
  const alternate = shortestArcs(graph, weighted, fromId, toId);
  if (!alternate) return singleRouteAnswer(graph, fromId, first);
  // The weighted search is free to answer with the first route itself: on a corridor with no second
  // path, "the path that shares the fewest metres" is the path already found. Two copies of one
  // route are not a protected pair - they bought the corridor's cable twice and read as a second leg
  // nothing can build - so the honest answer is the one route, named as such (gh#497).
  if (sameArcs(first.arcs, alternate.arcs)) return singleRouteAnswer(graph, fromId, first);

  const alternateEdges = new Set(alternate.arcs.map(function (a) { return a.edgeId; }));
  const shared = [];
  let sharedM = 0;
  for (const arc of first.arcs) {
    if (!alternateEdges.has(arc.edgeId)) continue;
    const edge = graph.edges.get(arc.edgeId);
    shared.push({
      kind: 'duct',
      edgeId: edge.id,
      lengthM: round(edge.lengthM, 2),
      from: nodePoint(graph, arc.from),
      to: nodePoint(graph, arc.to),
      route: edge.a === arc.from ? edge.geometry.slice() : edge.geometry.slice().reverse()
    });
    sharedM += edge.lengthM;
  }

  const legs = orderLegs([legFromArcs(graph, fromId, first.arcs), legFromArcs(graph, fromId, alternate.arcs)]);
  return {
    legs: legs,
    shared: shared,
    sharedM: round(sharedM, 2),
    disjoint: sharedM === 0,
    sharedNodes: sharedJoints(graph, legs, fromId, toId),
    method: o.method || 'fewest-shared-metres'
  };
}

module.exports = {
  VERTEX_PRECISION: VERTEX_PRECISION,
  DEFAULT_JOIN_M: DEFAULT_JOIN_M,
  DEFAULT_MAX_SNAP_M: DEFAULT_MAX_SNAP_M,
  countNoun: countNoun,
  Graph: Graph,
  parseNetwork: parseNetwork,
  buildGraph: buildGraph,
  nearestOnEdges: nearestOnEdges,
  projectOnEdge: projectOnEdge,
  planarize: planarize,
  snap: snap,
  dijkstra: dijkstra,
  routedTree: routedTree,
  routePath: routePath,
  diversePaths: diversePaths
};
