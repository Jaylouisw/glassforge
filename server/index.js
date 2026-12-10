'use strict';
/**
 * The HTTP surface: static UI, parts catalogue, projects, budgets, BOM and KML import.
 *
 * Zero dependencies, and that constraint is deliberate on both sides of the wire - no framework
 * here, no build step or CDN in `web/`. Anything this server needs, Node 18 already has.
 *
 * Two behaviours worth knowing:
 *
 * - `/api/parts` answers with `ETag` derived from the body it just serialised, plus gzip when the
 *   client offers it. An ETag taken from the clock instead revalidates nothing, so the catalogue is
 *   hashed and two consecutive requests are asserted to agree in `test/api-http.test.js`.
 * - every project write is validated against the engine before it lands. A saved design that the
 *   engine cannot budget is worse than a refused save, because it fails days later on site.
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const engine = require('../engine');
const decimal = require('../engine/decimal');
const designFields = require('../engine/design-fields');
const scene = require('../web/scene');
const store = require('./store');

const WEB_DIR = path.join(__dirname, '..', 'web');
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

/**
 * The fields of a stored project that `POST /api/projects` cannot write.
 *
 * A create reads `name` and, when it is given, `olt` - it builds the project itself, so every other
 * field of a project is not a setting there. Measured on main at 7de0123, a POST of
 * `{ name, nodes: [olt, splitter, ont], spans: [two spans] }` answered `201` with an empty project
 * whose `/bom` was `{ lines: [], byCable: [], spanCount: 0 }`: the plant was dropped and the caller
 * held a create response that reads as success. The list is `engine/project.js` `createProject`'s
 * own shape plus `derived`, which a GET adds - a caller's bookkeeping key (`notes`) is not on it and
 * is still ignored.
 *
 * `plant` is on it beside `nodes`/`spans` because it is the engine's own name for those two lists:
 * `replacePlant` takes one and `POST /api/design/synthesise` returns one, so a caller who designs and
 * then creates the project holds exactly this object - which answered `201` with an empty project
 * (gh#617).
 */
const CREATE_UNSTORED_FIELDS = ['id', 'createdAt', 'updatedAt', 'nodes', 'spans', 'history', 'version', 'derived', 'plant'];

/**
 * The two fields a create reads - and the list a near miss of one is matched against.
 *
 * The exact-spelling guard above cannot see a typo, and a typo of either field is the same
 * dropped value one keystroke out: measured over the real server, `{"nmae": "Site A"}` answered
 * `201` with a project named "Untitled project", and `{"name": "Site A", "otl": "<model>"}`
 * answered `201` with no root planted at all. Both read as success to the caller, and neither can
 * be corrected on the next GET because nothing records what was typed. `engine/design-fields.js`
 * is the matcher every other read door uses (the budget, the cable calculation, the BOM), so the
 * same narrow rule applies here rather than a second one: a key that is a near miss of `name` or
 * `olt` is refused with the spelling it meant, and a caller's own bookkeeping key (`notes`) is
 * still ignored.
 *
 * `nodes`, `spans` and `plant` are deliberately not on this list. `notes` is one substitution
 * from `nodes`, and it is exactly the bookkeeping key the guard must let past - so a typo of
 * `nodes` stays out of reach, and the exact spellings are still refused by the list above.
 *
 * The matcher's four-character floor is inherited too, so a three-letter slip of `olt` (`otl`,
 * `ol`) stays out of reach - the same floor that deliberately lets `pom` pass for `pon` (gh#623)
 * because a three-character fragment cannot be told from a caller's own short key. The shapes it
 * does catch on `olt` are the plural (`olts`) and one character on the end (`oltt`).
 */
const CREATE_READ_FIELDS = ['name', 'olt'];
const CREATE_NEAR_MISS_FIELDS = CREATE_READ_FIELDS;

/**
 * The two keys POST /api/design/synthesise reads *itself*, before and after the design runs:
 * `demand` is the first argument `engine.design.synthesise` takes, and `applyToProject` names the
 * project the step after the design replaces. Both are deliberately outside the design's option
 * fields - `demand` is not a design option, and `applyToProject` writes a project rather than
 * changing how the plant is built - so `DESIGN_OPTION_FIELDS`' near-miss guard can never see a typo
 * of either. Measured on main at 851d86a, against the real server:
 *
 *   {"applyToproject":"<id>"}  -> 200, `ok: true`, no `applied`, the project untouched. The caller
 *                                 asked for a plant to be swapped in and the answer never mentions
 *                                 that it was not.
 *   {"demnd":"A,51.5,-0.1 ..."} -> 400 "demand is required" for a demand the caller did send, one
 *                                 letter out - sending them to look for a missing field instead of
 *                                 a misspelt one.
 *
 * Same narrow matcher as the create and the PUT (`engine/design-fields.js` suggestField, case,
 * singular/plural, a prefix, one edit, a swapped pair), so a caller's own `notes` still passes.
 */
const SYNTHESISE_READ_FIELDS = ['demand', 'applyToProject'];

/**
 * The keys `POST /api/import/demand` reads: the rows, under any of the three names a caller uses.
 *
 * The same near-miss rule as the synthesise envelope, one endpoint down and for the same reason:
 * `{"demnd": "label,lat,lon ..."}` answered `400 demand is required: a CSV string or an array of
 * rows` for a demand the body held, one letter out, which sends the caller to add a field that is
 * already there. `csv` and `text` are the aliases the endpoint also reads, so a misspelt `CSV` is
 * refused by the alias it meant rather than by the one it does not. A caller's own `notes` is not
 * near any of the three and still passes.
 */
const DEMAND_READ_FIELDS = ['demand', 'csv', 'text'];

const staticCache = new Map();

/**
 * Whether the caller accepts a gzip-coded body.
 *
 * `Accept-Encoding` is a comma-separated list of codings, each with an optional `q` weight (RFC 9110
 * section 12.5.3). This used to be a word-boundary search for `gzip` over the raw header, and that
 * reads `gzip;q=0` - the caller saying it does NOT accept gzip - as a request for it; it also missed
 * `GZIP`, though coding names are case-insensitive. Measured on this server before the fix:
 * `curl -H 'Accept-Encoding: gzip;q=0' /api/parts` answered 973 kB of `Content-Encoding: gzip` to a
 * client that had just said it could not decode it.
 *
 * One definition for both compressed doors (`sendJson` and `serveStatic`), for the reason the
 * cascade has one: two copies of a header rule drift on the next change. A coding the list does not
 * name is not acceptable - only `identity` is implicit - so `br` alone is an identity answer, and a
 * `*` entry is every coding the server offers. `x-gzip` is the historical alias and reads as `gzip`.
 */
function acceptsGzip(header) {
  let explicit = null;
  let wildcard = null;
  for (const part of String(header || '').split(',')) {
    const bits = part.split(';');
    const token = bits[0].trim().toLowerCase();
    if (!token) continue;
    let q = 1;
    for (const param of bits.slice(1)) {
      const text = param.trim().toLowerCase();
      if (text.slice(0, 2) !== 'q=') continue;
      // A weight the server cannot read is not a weight it may assume is 1: the coding is refused
      // rather than sent as if the caller had asked for it.
      const weight = Number(text.slice(2));
      q = isFinite(weight) && weight >= 0 ? weight : 0;
    }
    if (token === 'gzip' || token === 'x-gzip') explicit = q;
    else if (token === '*') wildcard = q;
  }
  if (explicit !== null) return explicit > 0;
  if (wildcard !== null) return wildcard > 0;
  return false;
}

function etagOf(body) {
  return '"' + crypto.createHash('sha1').update(body).digest('base64url').slice(0, 27) + '"';
}

/**
 * The members of an `If-None-Match` field, split only where the grammar says a comma separates them.
 *
 * An entity-tag is a quoted string whose characters may include a comma (`etagc` admits 0x2C), so the
 * field is scanned instead of `split(",")`: a tag written `"a,b"` is one member, not two. A backslash
 * inside the quotes escapes the next character, the way RFC 9110 §8.8.3 lets a sender quote one.
 */
function splitEntityTags(field) {
  const members = [];
  let start = 0;
  let quoted = false;
  for (let i = 0; i < field.length; i++) {
    const ch = field[i];
    if (quoted) {
      if (ch === '\\') i++;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      members.push(field.slice(start, i));
      start = i + 1;
    }
  }
  members.push(field.slice(start));
  return members;
}

/**
 * The opaque-tag of one entity-tag: the weak prefix and the quotes are not part of it.
 *
 * Weak comparison (RFC 9110 §8.8.3.2) compares opaque-tags, so `W/"x"` and `"x"` are the same tag -
 * the prefix says the octets may differ for the same content, not that the tag names something else.
 * The quotes are stripped leniently as well: a client that wrote the tag unquoted (a shell eating the
 * quotes in `curl -H "If-None-Match: $ETAG"`) is asking the same question and should not be charged
 * for the whole body to learn it.
 */
function opaqueTag(text) {
  let tag = String(text).trim();
  if (tag.slice(0, 2).toUpperCase() === 'W/') tag = tag.slice(2).trim();
  if (tag.length >= 2 && tag[0] === '"' && tag[tag.length - 1] === '"') tag = tag.slice(1, -1);
  return tag;
}

/**
 * Whether a request's `If-None-Match` field names the representation the server is about to send.
 *
 * The field is `*` or a comma-separated list of entity-tags and is compared with the WEAK function
 * (RFC 9110 §13.1.2), and all three comparisons here used to be `inm === etag` against the whole
 * header - so a cache that sent `*`, or a list of the variants it holds, or the `W/`-prefixed tag it
 * stored, missed every time and was answered `200` with the entire catalogue. docs/API.md promises
 * the endpoint "honours `If-None-Match` (→ `304`)"; only the one spelling a browser happens to write
 * did. Measured on the real server before this: `/api/parts` with `*`, with `"stale", <etag>`, and
 * with `W/<etag>` answered 200 / 200 / 200, and 304 only for the bare quoted tag.
 *
 * A wildcard says "if the representation exists"; the caller of this helper is looking at the
 * representation, so it is a match. An empty member (a stray comma) is not.
 */
function ifNoneMatchHits(field, etag) {
  if (typeof field !== 'string' || !field.trim()) return false;
  const mine = opaqueTag(etag);
  if (!mine) return false;
  for (const member of splitEntityTags(field)) {
    const text = member.trim();
    if (!text) continue;
    if (text === '*') return true;
    if (opaqueTag(text) === mine) return true;
  }
  return false;
}

function sendJson(req, res, status, value, extraHeaders) {
  const body = Buffer.from(JSON.stringify(value));
  const etag = etagOf(body);
  const headers = Object.assign({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    'ETag': etag
  }, extraHeaders || {});

  // The representation is selected on `Accept-Encoding`, so the identity answer, the gzip answer
  // and the 304 all say so: a cache that loses `Vary` revalidates the variant it did not store.
  if (body.length > 512) headers['Vary'] = 'Accept-Encoding';

  // A write is never answered "you already have it": a 304 on a POST would swallow the write and
  // store nothing, so the conditional read is gated on the methods a 304 is defined for.
  if ((req.method === 'GET' || req.method === 'HEAD') && ifNoneMatchHits(req.headers['if-none-match'], etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  if (body.length > 512 && acceptsGzip(req.headers['accept-encoding'])) {
    const gz = zlib.gzipSync(body);
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    res.writeHead(status, headers);
    res.end(gz);
    return;
  }

  headers['Content-Length'] = body.length;
  res.writeHead(status, headers);
  res.end(body);
}

/**
 * A refusal caused by what the client sent is a 400, not a 500.
 *
 * demand/design throw plain Errors and TypeErrors for bad input ("needs a header naming a latitude
 * column", "headEnd is required"); letting those reach the generic handler turned a helpful sentence
 * into "internal error" and told the caller the server was broken when their CSV was.
 */
function asBadRequest(err) {
  if (err && !err.status) err.status = 400;
  return err;
}

function fail(req, res, status, message, extra, headers) {
  sendJson(req, res, status, Object.assign({ error: message }, extra || {}), headers);
}

/**
 * Every endpoint this server has, and the methods it answers.
 *
 * The gate exists because the fallthrough could not tell two different mistakes apart:
 * `GET /api/design/synthesise` - a URL straight out of docs/API.md - came back as
 * `404 no such endpoint`, a caller sent hunting for a path that is right there; and the endpoints
 * whose handlers never looked at the method (`/api/health`, `/api/parts`, a single part) answered
 * `POST` with a 200, so a script that "worked" was calling a read as a write. A path that exists
 * with the wrong method is a 405 naming the methods it does answer, and `Allow` carries them.
 *
 * 404 keeps its own meaning: the path is not an endpoint at all. `HEAD` follows `GET`.
 */
/**
 * The five actions a project answers. `/api/projects/:id/<action>` is these and nothing else, and the
 * list is read by the project route below to tell an action that is not an endpoint from one that is:
 * the method table above cannot, because it cannot say a path is both a known action and an unknown
 * one.
 */
const PROJECT_ACTIONS = ['/ops', '/undo', '/budget', '/bom', '/strands'];

const ENDPOINT_METHODS = [
  { pattern: /^\/api\/health$/, methods: ['GET'] },
  { pattern: /^\/api\/parts$/, methods: ['GET'] },
  // The kind and the model admit both cases, because the route is not the refusal. A caller who
  // typed a kind the way a page prints it ("Splitter", "CABLE") is making the same mistake as
  // one who typed "cabel", and the kind check below answers both by naming the kinds. A route
  // restricted to [a-z] never reached that sentence: it answered 404 "no such endpoint" for a
  // path docs/API.md documents, the one answer reserved for a URL that is not an endpoint at all -
  // and POST to it answered 404 with no Allow instead of the 405 every other part path gets.
  { pattern: /^\/api\/parts\/[A-Za-z]+\/[A-Za-z0-9._-]+$/, methods: ['GET'] },
  { pattern: /^\/api\/projects$/, methods: ['GET', 'POST'] },
  { pattern: /^\/api\/projects\/[^/]+$/, methods: ['GET', 'PUT', 'DELETE'] },
  { pattern: /^\/api\/projects\/[^/]+\/ops$/, methods: ['POST'] },
  { pattern: /^\/api\/projects\/[^/]+\/undo$/, methods: ['POST'] },
  { pattern: /^\/api\/projects\/[^/]+\/budget$/, methods: ['POST'] },
  { pattern: /^\/api\/projects\/[^/]+\/bom$/, methods: ['GET'] },
  { pattern: /^\/api\/projects\/[^/]+\/strands$/, methods: ['GET'] },
  { pattern: /^\/api\/design\/synthesise$/, methods: ['POST'] },
  { pattern: /^\/api\/design\/budget$/, methods: ['POST'] },
  { pattern: /^\/api\/design\/link$/, methods: ['POST'] },
  { pattern: /^\/api\/design\/length$/, methods: ['POST'] },
  { pattern: /^\/api\/design\/splitter$/, methods: ['GET'] },
  { pattern: /^\/api\/import\/network$/, methods: ['POST'] },
  { pattern: /^\/api\/import\/demand$/, methods: ['POST'] },
  { pattern: /^\/api\/import\/kml$/, methods: ['POST'] }
];

/** The methods an endpoint answers, or null when the path is not an endpoint at all. */
function allowedMethods(pathname) {
  for (const route of ENDPOINT_METHODS) {
    if (route.pattern.test(pathname)) {
      return route.methods.indexOf('GET') !== -1 ? route.methods.concat('HEAD') : route.methods.slice();
    }
  }
  return null;
}

/**
 * The one sentence a URL that is not an endpoint answers with, whichever door it reached.
 *
 * A 404 from the routing table's fallthrough and a 404 for a project path whose action is not one of
 * the five are the same fact - the path is not an endpoint - so they are one sentence. Two copies
 * drift, and the action check in the project route was about to carry its own.
 */
function noSuchEndpoint(req, res, pathname) {
  return fail(req, res, 404, 'no such endpoint: ' + pathname);
}

function methodNotAllowed(req, res, pathname, methods) {
  const allow = methods.join(', ');
  return fail(req, res, 405,
    'method ' + req.method + ' is not allowed on ' + pathname + ' - it answers ' + allow,
    undefined, { Allow: allow });
}

function readBody(req, limit) {
  return new Promise(function (resolve, reject) {
    const chunks = [];
    let size = 0;
    let over = null;
    req.on('data', function (chunk) {
      // Past the limit nothing under it is useful to a refused request, so the buffer is released
      // and the rest of the upload is read and thrown away rather than kept.
      if (over) return;
      size += chunk.length;
      if (size > limit) {
        over = Object.assign(new Error('request body exceeds ' + limit + ' bytes'), { status: 413 });
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    // The 413 is answered when the upload **has finished**, not when it crosses the limit. Answering
    // mid-upload ends the response's socket with the rest of the body still in its receive buffer,
    // and the kernel answers that with RST - the caller then throws away the 413 it was just sent and
    // reports ECONNRESET ("socket hang up"), so the reason is never read. `req.destroy()` did the
    // same thing more reliably (#179) and rejecting here at the limit left a race: measured on that
    // version, 3 of 10 x 2.5 MiB uploads to `/api/projects` lost their refusal, and a 10 MiB one lost
    // it about half the time. Waiting costs one body read of bandwidth and nothing else - the bytes
    // are already on the wire, the buffer is not kept, and Node's `requestTimeout` still ends a body
    // that stops arriving.
    req.on('end', function () { if (over) reject(over); else resolve(Buffer.concat(chunks)); });
    req.on('error', reject);
  });
}

function describeJsonBody(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  // `typeof {}` is 'object', and the generic article made every refusal read "got a object".
  // A field refusal is only useful if it can be read back to the caller as written, so the one
  // type that needs "an" says so; the rest keep the same sentence they always had.
  if (typeof value === 'object') return 'an object';
  return 'a ' + typeof value;
}

async function readJsonBody(req, limit) {
  const buf = await readBody(req, limit || MAX_BODY_BYTES);
  if (!buf.length) return {};
  let body;
  try {
    body = JSON.parse(buf.toString('utf8'));
  } catch (err) {
    throw Object.assign(new Error('invalid JSON body: ' + err.message), { status: 400 });
  }
  // Every endpoint below reads a named field off the body. `null` is valid JSON and is what a client
  // sends when it has no object to send, and an array is what a caller posts when it mistakes the
  // body for the list it wants to send - neither has fields, so the first access threw a TypeError
  // and the generic handler answered 500 "Cannot read properties of null (reading 'demand')". That
  // told the caller the server broke when the request did. The body must be an object; say what
  // arrived, once, before any handler can misnarrate it.
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw Object.assign(new Error('the request body must be a JSON object, got ' + describeJsonBody(body)),
      { status: 400 });
  }
  return body;
}

function serveStatic(req, res, urlPath) {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  if (rel.indexOf('..') !== -1) return fail(req, res, 400, 'bad path');
  const file = path.join(WEB_DIR, rel);
  const ext = path.extname(file);
  if (!CONTENT_TYPES[ext]) return fail(req, res, 404, 'not found');

  let entry = staticCache.get(file);
  try {
    const stat = fs.statSync(file);
    if (!entry || entry.mtimeMs !== stat.mtimeMs) {
      const body = fs.readFileSync(file);
      entry = { body: body, mtimeMs: stat.mtimeMs, etag: etagOf(body), type: CONTENT_TYPES[ext] };
      staticCache.set(file, entry);
    }
  } catch (err) {
    return fail(req, res, 404, 'not found');
  }

  const headers = { 'Content-Type': entry.type, 'Cache-Control': 'no-cache', 'ETag': entry.etag };
  // Same rule as `sendJson`: `Vary` on every variant this response can take, the 304 included.
  if (entry.body.length > 512) headers['Vary'] = 'Accept-Encoding';
  if (ifNoneMatchHits(req.headers['if-none-match'], entry.etag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  if (entry.body.length > 512 && acceptsGzip(req.headers['accept-encoding'])) {
    const gz = zlib.gzipSync(entry.body);
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    res.writeHead(200, headers);
    res.end(gz);
    return;
  }
  headers['Content-Length'] = entry.body.length;
  res.writeHead(200, headers);
  res.end(entry.body);
}

/**
 * Whether a path outside `/api` names something this server actually serves.
 *
 * The read-only method gate below used to ask "is the method wrong" before "is the path there", so
 * a write to a path that does not exist answered `405 ... it answers GET, HEAD`: `POST /api`
 * advertised a method list for a path whose own `GET` is `404 not found`, and `POST /nope.txt`
 * promised a file that is not on disk. docs/API.md: "an unknown path is still the `404` above,
 * whatever method it is asked with." These are the rules `serveStatic` and the plan route use,
 * asked without reading the file.
 */
function readOnlyPathExists(urlPath, dataRoot) {
  if (urlPath === '/fiber.js') return true;
  if (urlPath.indexOf('/print/project/') === 0) {
    try {
      store.readProject(urlPath.slice('/print/project/'.length), dataRoot);
      return true;
    } catch (err) {
      return false;
    }
  }
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  if (rel.indexOf('..') !== -1) return false;
  const file = path.join(WEB_DIR, rel);
  if (!CONTENT_TYPES[path.extname(file)]) return false;
  try {
    return fs.statSync(file).isFile();
  } catch (err) {
    return false;
  }
}

function serveEngineFile(req, res, name) {
  // One engine file is shared with the browser verbatim: the TIA-598 colour table and the strand
  // addressing. Serving the engine's own copy is the only way to guarantee the UI and the splice
  // diagram cannot disagree about what "T03-F07" means.
  const file = path.join(__dirname, '..', 'engine', name);
  let body;
  try {
    body = fs.readFileSync(file);
  } catch (err) {
    return fail(req, res, 404, 'not found');
  }
  const headers = {
    'Content-Type': 'application/javascript; charset=utf-8',
    'Cache-Control': 'no-cache',
    'ETag': etagOf(body)
  };
  if (ifNoneMatchHits(req.headers['if-none-match'], headers.ETag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }
  headers['Content-Length'] = body.length;
  res.writeHead(200, headers);
  res.end(body);
}

function cataloguePayload(registry, kind, term) {
  const counts = registry.counts();
  const partsOut = {};
  const kinds = kind ? [kind] : engine.parts.KINDS;
  for (const k of kinds) {
    // Each kind the catalogue has, by name: a `cabel` typo is a request about the kind, and the
    // kinds are the remedy. `engine/parts.js` answers this fault the same way.
    if (engine.parts.KINDS.indexOf(k) === -1) throw Object.assign(new Error('unknown part kind "' + k +
      '" - expected one of ' + engine.parts.KINDS.join(', ')), { status: 400 });
    partsOut[k] = registry.search(term, k);
  }
  return { counts: counts, parts: partsOut };
}

async function handle(req, res, ctx) {
  const url = new URL(req.url, 'http://localhost');
  // `decodeURIComponent` throws URIError on a truncated or bogus escape (`%E0%A4%A`, `%zz`). That is
  // a path the caller mistyped, not a fault in this server, and the generic handler answered it with
  // `500 URI malformed` plus a stack trace - the one answer docs/API.md reserves for "the server
  // broke". Refuse it once, here, naming the path, before any route sees a half-decoded string.
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (err) {
    return fail(req, res, 400, 'the request path is not valid percent-encoding: "' + url.pathname + '"');
  }
  const method = req.method || 'GET';
  // `HEAD` follows `GET` (docs/API.md), and the gate below admits it by collapsing HEAD to GET when
  // it checks `Allow`. The handlers have to make the same collapse: Node suppresses the body of a
  // HEAD response, so the only work a read does is answer as it would to a GET - and four of them
  // did not, so the gate opened the door and the handler answered `405`/`404` for an endpoint that
  // exists and that the same response's `Allow` had just said answers HEAD.
  const isRead = method === 'GET' || method === 'HEAD';
  const registry = ctx.registry;

  // The method gate runs before dispatch, so every endpoint below is reached with a method it
  // answers. The per-block 405s further down stay as the fallback for a route added to the handler
  // without an entry in ENDPOINT_METHODS - they cannot name `Allow`, which is why the table is the
  // authority and this is the default.
  const allowed = allowedMethods(pathname);
  if (allowed && allowed.indexOf(method === 'HEAD' ? 'GET' : method) === -1) {
    return methodNotAllowed(req, res, pathname, allowed);
  }

  if (pathname === '/api/health') {
    return sendJson(req, res, 200, {
      ok: true,
      name: 'glassforge',
      version: engine.version,
      parts: registry.counts(),
      projects: store.listProjects(ctx.dataRoot).length,
      uptimeS: Math.round(process.uptime())
    });
  }

  if (pathname === '/api/parts') {
    const kind = url.searchParams.get('kind');
    const term = url.searchParams.get('q') || '';
    return sendJson(req, res, 200, cataloguePayload(registry, kind || null, term));
  }

  // Matched in either case for the reason the table entry above names: a case slip is a bad kind or
  // a bad model, and the checks below refuse those by name - the kind's list, or the models that
  // exist (SPEC 8) - rather than reporting the path itself as unknown.
  const partMatch = /^\/api\/parts\/([A-Za-z]+)\/([A-Za-z0-9._-]+)$/.exec(pathname);
  if (partMatch) {
    const kind = partMatch[1];
    const model = partMatch[2];
    // An unknown *kind* is the request's mistake, not a missing part. `no banana part with model
    // "anything"` named a kind the catalogue does not have and hid the eight it does, so a caller
    // who typed `cabel` read a sentence about a part. The query form already answered 400 for the
    // same fact; this path answered 404 with the kind treated as real. Same sentence both ways now.
    if (engine.parts.KINDS.indexOf(kind) === -1) {
      return fail(req, res, 400, 'unknown part kind "' + kind + '" - expected one of ' +
        engine.parts.KINDS.join(', '));
    }
    // A real kind with an unknown model is the 404, and it names the models that exist the way
    // every other reader of the catalogue does (SPEC §8). This endpoint was the one surface left
    // answering `no cable part with model "x"` with no tail - `knownModelsTail`'s own docstring
    // records the same defect on the validator and the BOM, fixed one sentence at a time.
    if (!registry.has(kind, model)) {
      return fail(req, res, 404, 'no ' + kind + ' part with model "' + model + '"' +
        registry.wrongKindClause(model, kind) + registry.knownModelsTail(kind));
    }
    return sendJson(req, res, 200, registry.get(kind, model));
  }

  if (pathname === '/api/projects') {
    if (isRead) return sendJson(req, res, 200, { projects: store.listProjects(ctx.dataRoot) });
    if (method === 'POST') {
      const body = await readJsonBody(req);
      // The name is the other field a create can get wrong that the caller then cannot see. An object
      // or an array used to be saved as-is (it is truthy and JSON-safe), and the printed plan - the
      // page a crew takes to site - titled itself "[object Object] - plan". Same refusal as a bad OLT
      // model: 400, naming the field, before anything is written.
      const nameFault = engine.network.nameProblem(body.name);
      if (nameFault) return fail(req, res, 400, nameFault);
      // The same field one value further in: spaces are a string (so `nameProblem` passes them) and
      // not a name. A 201 with it stores a project `GET /api/projects` draws as an empty row and
      // `GET /print/project/:id` titles "<spaces> - plan". An empty string is an untouched field and
      // is still defaulted below; `rename` refuses the same value with the same sentence.
      const blankNameFault = engine.network.blankProjectNameProblem(body.name);
      if (blankNameFault) return fail(req, res, 400, blankNameFault);
      // Before anything is written, for the same reason the name and the OLT model are checked here:
      // a create that answered 201 for a plant it dropped is a project that looks saved and is empty.
      // The refusal names what could not be stored and the endpoint that can store it, so the caller
      // is not left to discover it on their next GET.
      const unstored = CREATE_UNSTORED_FIELDS.filter(function (key) {
        return Object.prototype.hasOwnProperty.call(body, key);
      });
      if (unstored.length) {
        return fail(req, res, 400, 'POST /api/projects creates a project from "name" (and "olt", which ' +
          'plants the root node) and stores nothing else, so the ' +
          unstored.map(function (key) { return '"' + key + '"'; }).join(', ') +
          ' in this body would be dropped: create the project, then send the plant to ' +
          'PUT /api/projects/<id> (validated, whole project) or a single edit to POST /api/projects/<id>/ops');
      }
      // A near miss of either field the create reads is the same dropped value one keystroke out,
      // refused before the project is built. The matcher is `engine/design-fields.js`'s, not a
      // second spelling rule, so `nmae`/`Name`/`olts` are named with what they meant, and a key
      // that is not near either field (`notes`, a caller's own bookkeeping) passes untouched.
      const mistyped = Object.keys(body).filter(function (key) {
        return CREATE_NEAR_MISS_FIELDS.indexOf(key) === -1 &&
          designFields.suggestField(key, CREATE_NEAR_MISS_FIELDS) !== null;
      });
      if (mistyped.length) {
        const field = mistyped[0];
        const meant = designFields.suggestField(field, CREATE_NEAR_MISS_FIELDS);
        return fail(req, res, 400, 'POST /api/projects does not read the field "' + field +
          '" - did you mean "' + meant + '"? A create reads "name" (and "olt", which plants the ' +
          'root node) and stores nothing else, so the "' + field + '" in this body would be ' +
          'dropped: a project created from a typo is one the caller cannot see or correct on the ' +
          'next GET.');
      }
      // `olt` on a create is the model string itself. Everywhere else a part is named with an object
      // (`olt: { model }`, `{ type, model }`, `headEnd: { model }`), so this is the one field written
      // the other way - and `registry.has` read the object as a key: `no olt part with model
      // "[object Object]" - known: ...`, a value nobody typed beside the list of models that exist,
      // which says nothing about the shape. A list was stringified into a real model name instead, so
      // a model that does exist was reported missing. Refused by name before the lookup, quoting the
      // model inside the object when there is one, because that is the id the caller meant.
      if (body.olt !== undefined && body.olt !== null && typeof body.olt !== 'string') {
        const carried = body.olt && typeof body.olt === 'object' && !Array.isArray(body.olt) &&
          typeof body.olt.model === 'string' && body.olt.model !== '' ? body.olt.model : null;
        return fail(req, res, 400, 'the create field "olt" is the model string itself - the id of the ' +
          'part to plant as the root - and this body carries ' + describeJsonBody(body.olt) +
          (carried ? ' with model "' + carried + '"' : '') +
          '. Send "olt": ' + (carried ? JSON.stringify(carried) : '"<model>"') +
          ' beside "name"; the { "model": ... } shape is how a design and an /ops node name a part, ' +
          'not how a create reads it.');
      }
      // A present-but-empty model is not "no olt". The two checks below it are truthiness tests
      // (`body.olt && ...`), so `""` and a form's stray spaces read as absent and answered 201 with
      // a project whose `nodes` is `[]` - measured on main at a9ee756. The caller held a create
      // response that reads as success, and the next thing anything told them was the budget's
      // `exactly one olt or headend node is required, found 0`: a sentence about the plant, for a
      // field they did send. Every other identifier in this API refuses a present empty string by
      // name (`ontId`, the budget's `wavelength`), so the create does the same. Omit the field, or
      // send `null`, to create a project with no root yet.
      if (typeof body.olt === 'string' && body.olt.trim() === '') {
        return fail(req, res, 400, 'the create field "olt" is the model string itself, and this body ' +
          'carries ' + (body.olt === '' ? 'an empty string' : 'a blank string') +
          ' - no part has that model, so a 201 would create a project with nothing planted as the ' +
          'root and its budget would answer "exactly one olt or headend node is required, found 0". ' +
          'Send "olt": "<model>" beside "name", or omit it to create a project and add its nodes ' +
          'from the canvas.');
      }
      const project = engine.project.createProject(body.name || 'Untitled project', { id: store.newId() });
      // The OLT model is another field a create can get wrong that the caller then cannot see. An
      // unknown model used to be saved with a 201 (apply() refuses op-level faults only), and every
      // later edit was then refused for 'node "n1" uses unknown olt model ...' - the *next* op
      // blamed for a typo made in the first one. A write is validated before it lands, and the
      // refusal names the models that exist.
      if (body.olt && !registry.has('olt', body.olt)) {
        return fail(req, res, 400, 'no olt part with model "' + body.olt + '"' +
          registry.wrongKindClause(body.olt, 'olt') + ' - known: ' +
          registry.all('olt').map(function (part) { return part.model; }).join(', '));
      }
      if (body.olt) {
        const applied = engine.project.apply(project, { op: 'add-node', node: { type: 'olt', model: body.olt } });
        if (applied.error) return fail(req, res, 400, applied.error);
        applied.project.id = project.id;
        // The OLT is part of the project this **create** makes, not an edit made to a project after
        // it, so the project starts with the empty history `createProject` writes rather than with
        // `apply`'s step. That step records the document the request started from - `nodes: []`,
        // `spans: []` - which the project never was (the 201 below carries `n1`) and which every
        // write gate refuses: `PUT` and `/ops` answer "exactly one olt or headend node is required,
        // found 0", and so does this endpoint for `"olt": ""`. Measured on main at f2a38e0, a create
        // followed by one `POST /undo` answered 200 and emptied the plant - the only root gone,
        // `/budget` answering `{ budgets: [] }` (the empty answer gh#451 exists to refuse) and the
        // banner claiming the user had just undone "add-node n1". docs/API.md says the endpoint takes
        // back "the last edit", and `web/app.js` already banners "Nothing to undo" when `undone` is
        // null - a branch a fresh project could never reach while this step was recorded (gh#573).
        applied.project.history = [];
        store.writeProject(applied.project, ctx.dataRoot);
        return sendJson(req, res, 201, applied.project);
      }
      store.writeProject(project, ctx.dataRoot);
      return sendJson(req, res, 201, project);
    }
    return fail(req, res, 405, 'method not allowed');
  }

  // The id is a project's file name (`store.withFileId`), so it is any single path segment - not
  // only the lowercase slug `newId()` mints. `Barrio Norte.json` is the name a copy makes in the
  // file manager, and `[a-z0-9-]+` answered `404 no such endpoint` for a row `GET /api/projects` had
  // just drawn from the directory. A separator is not a name, so the segment is `[^/]+`; which
  // single names a file may have is the store's `safeId`, which refuses the rest as `invalid
  // project id` rather than letting the route call a real project's URL not an endpoint.
  const projectMatch = /^\/api\/projects\/([^/]+)(\/[a-z]+)?$/.exec(pathname);
  if (projectMatch) {
    const id = projectMatch[1];
    const action = projectMatch[2] || '';
    // A path is checked before a file. `/api/projects/:id/<action>` is five endpoints, and any other
    // action is a URL that is not one - docs/API.md names `/api/projects/:id/nope` as a `404 no such
    // endpoint`. Reading the project first answered the store's sentence for a URL that should not
    // have got that far: measured on the real server, `/api/projects/<real>/nope` was `no such
    // endpoint` while `/api/projects/absent/nope` was `no project with id "absent"`, so the answer to
    // one URL depended on whether an unrelated file existed. The second spent the caller's first fix
    // on the id and only named the action on the second request. The method gate above still answers
    // first - a known action asked with the wrong method is a 405 carrying `Allow` - and a known
    // action on a missing file is still the store's `no project with id`, because there the path is
    // right and the file is the fault.
    if (action && PROJECT_ACTIONS.indexOf(action) === -1) return noSuchEndpoint(req, res, pathname);
    // DELETE asks the store for the *file*, not for a project: `readProject` refuses a file whose
    // root is not a project (a `null` from an interrupted save, an array from an export), and
    // deleting that file is one of the two ways to fix it - so checking it out of existence must
    // not first fail to read it. Every other method reads the project and answers the store's
    // sentence (see `readProject`).
    if (!action && method === 'DELETE') {
      try {
        return sendJson(req, res, 200, store.removeProject(id, ctx.dataRoot));
      } catch (err) {
        return fail(req, res, 404, err.message);
      }
    }

    let project;
    try {
      project = store.readProject(id, ctx.dataRoot);
    } catch (err) {
      return fail(req, res, 404, err.message);
    }

    if (!action && isRead) return sendJson(req, res, 200, withDerived(project, registry));

    if (!action && method === 'PUT') {
      const body = await readJsonBody(req);
      // A whole plant under `plant` is the one shape this merge would store and never apply: the
      // body is merged key by key, so a key the write does not read is written inertly and the
      // answer is a 200 beside a plant that did not change. Refused before the merge, by name
      // (engine/project.js:plantKeyProblem), the way `history` is refused below.
      const plantIssue = engine.project.plantKeyProblem(body);
      if (plantIssue) return fail(req, res, 400, plantIssue);
      // The same rule for a *typo* of a field this merge reads, which the exact-spelling guard
      // above cannot see: `{"nmae": "Site A"}` answered 200, did not rename the project, and wrote
      // `nmae` into the file - a rename the caller is told happened and cannot find on the next GET.
      // `engine/project.js:mergeFieldProblem` is the matcher every other read door uses (gh#755's
      // fix, one door over).
      const mergeIssue = engine.project.mergeFieldProblem(body);
      if (mergeIssue) return fail(req, res, 400, mergeIssue);
      // A name the merge would store but no surface can show: `null` and `""` are "absent" to the
      // validator (a create defaults them, a design candidate has no name) and a merge is neither -
      // it writes the value it was sent, and the picker draws `project.name` with no fallback.
      const nameIssue = engine.project.mergeNameProblem(body);
      if (nameIssue) return fail(req, res, 400, nameIssue);
      // The four fields the server stamps (`id`, `createdAt`, `updatedAt`, `version`) reach this
      // merge through the same `Object.assign` as `name`, and each was handled differently and
      // wrongly: a body's `createdAt` and `version` were *stored* (and carried forward by every
      // later write, so the wrong creation time and an unreadable schema marker were permanent),
      // while a body's `id` and `updatedAt` were dropped after the request answered `200` - the
      // "a field nothing applies" answer the three guards above exist to refuse. A value equal to
      // the stored one is the GET-modify-PUT round trip and passes (gh#1107).
      const stampIssue = engine.project.stampedFieldProblem(project, body);
      if (stampIssue) return fail(req, res, 400, stampIssue);
      const candidate = Object.assign({}, project, body, { id: id });
      // `PUT` merges the body into the saved project, so any field the body carries is *written*,
      // and `history` is one nothing else validates. A client that posted its own bookkeeping
      // (`{"history": "x"}`) stored a string and answered 200; the next `/undo` was a 500
      // `history.pop is not a function`. The write gate refuses the shape by name, the same way it
      // refuses a node placed at half a coordinate.
      const historyIssue = engine.project.historyProblem(candidate);
      if (historyIssue) return fail(req, res, 400, historyIssue);
      const check = engine.project.check(candidate, registry);
      if (!check.ok) return fail(req, res, 400, 'the design does not validate', { errors: check.errors });
      candidate.updatedAt = new Date().toISOString();
      // A PUT is an edit, and `/undo` takes back the last edit - so the write is one history step.
      // Without it the Undo button skipped this write and popped an older op: a rename followed by
      // Undo removed the node the user added before it (measured: create {name:"alpha", olt},
      // PUT {name:"beta"}, undo -> name alpha and no nodes). `replacePlant` already records its
      // whole-plant write for the same reason; this is the other door that stores a project.
      const stored = engine.project.recordEdit(project, candidate, 'replace-project');
      store.writeProject(stored, ctx.dataRoot);
      return sendJson(req, res, 200, withDerived(stored, registry));
    }

    if (action === '/ops' && method === 'POST') {
      const body = await readJsonBody(req);
      const applied = engine.project.apply(project, body, {});
      if (applied.error) return fail(req, res, 400, applied.error);
      const candidate = applied.project;
      candidate.updatedAt = new Date().toISOString();
      const check = engine.project.check(candidate, registry);
      // An edit that leaves the plant invalid is refused here, for the same reason `PUT` refuses one:
      // the point of validating a write is that nothing un-budgetable reaches the disk. Returning 200
      // and letting `derived.errors` carry the objection made the check advisory — the caller has the
      // new project and no reason to read `derived`, so a span with an unknown cable model, or a PON
      // cascaded past its OLT's split limit, was saved and only failed days later on site. Both of
      // those are now 400s naming the span and the field. Warnings stay warnings and ride along on the
      // 200 (`warnings` below), because a 25 km span is a question, not a contradiction.
      if (!check.ok) {
        return fail(req, res, 400, 'the edit would leave the plant invalid: ' + check.errors.join('; '), {
          errors: check.errors,
          warnings: check.warnings
        });
      }
      store.writeProject(candidate, ctx.dataRoot);
      return sendJson(req, res, 200, Object.assign(withDerived(candidate, registry), { warnings: check.warnings }));
    }

    if (action === '/undo' && method === 'POST') {
      // A file edited by hand never met the write gate above. `undo` names the field rather than
      // throwing out of `pop`; that sentence is the caller's to read, so it is a 400, not a 500.
      let undone;
      try {
        undone = engine.project.undo(project);
      } catch (err) {
        throw asBadRequest(err);
      }
      // An undo with nothing left to take back is not an edit. The engine hands the project back
      // untouched with `undone: null` (gh#573: the create is not a step), so this branch answers the
      // project as it stands. It used to stamp `updatedAt` and rewrite the file anyway, which made the
      // exhausted Undo button a write: the project picker sorts on `updatedAt` (store.listProjects),
      // so a click that took nothing back moved the project to the top of the list, and the bytes on
      // disk churned for a request that only read them.
      if (!undone.undone) {
        return sendJson(req, res, 200, Object.assign(withDerived(project, registry), { undone: null }));
      }
      undone.project.id = id;
      undone.project.updatedAt = new Date().toISOString();
      store.writeProject(undone.project, ctx.dataRoot);
      return sendJson(req, res, 200, Object.assign(withDerived(undone.project, registry), { undone: undone.undone.op }));
    }

    if (action === '/budget' && method === 'POST') {
      const body = await readJsonBody(req);
      // A project on disk can predate the save-time check, or be edited by hand, so its `nodes` or
      // `spans` may not be a list. `listOf` reads that as empty, and an empty answer is not a
      // refusal: the whole-plant form answered `200 {"budgets": []}` - which a scripted gate reads
      // as every ONT passing, because there is no row to fail - and `ontId` answered `no node with
      // id "n2" - this project has no ONTs` for an ONT the file holds. The validator's own
      // sentence, once, before any row; the same read `/bom` makes for `spans` (gh#444, gh#451).
      // The body is read first, not after this guard: a refusal written while an upload is still
      // arriving closes the socket into an RST and the caller loses the sentence (the 413 path).
      const shape = engine.network.listShapeProblems(project);
      if (shape.length) return fail(req, res, 400, shape.join('; '));
      // The list being a list is only half the shape: an entry inside it can be a `null` or an
      // array (an interrupted save, a bad merge). `listOf` filters such an entry so the file stays
      // openable, and this reader then walked a plant with a missing span - a file whose `spans` was
      // `[null]` answered `ont "n2" is not connected to the OLT`, which is false (the span is in the
      // file, unreadable) and sends the caller to rewire a house that is wired. The same rule as the
      // field guard: the validator's own sentence, by index, once, before any row.
      const entries = engine.network.entryShapeProblems(project);
      if (entries.length) return fail(req, res, 400, entries.join('; '));
      // A budget knob that is present and unusable is the request's mistake, not the plant's: it
      // fails every ONT the same way, so the answer is one 400 naming the field - not a 200 whose
      // rows each repeat the same sentence, which reads as a plant full of broken ONTs and buries
      // the typo the caller actually made. `marginDb: -5` used to pass every link that was short.
      try {
        engine.budget.assertDesignKnobs(body, 'the project budget');
        // The knobs this endpoint reads off the body are a fixed list, and a *near miss* of one is the
        // same defect `/api/design/budget` refuses by name: `{"margindb": 40}` was not read, so the
        // budget answered 200 with `marginDb: 3` echoed and a link 30 dB short of the reserve the
        // caller asked for came back `ok`. The guard stays narrow - only a case slip, a plural, a
        // prefix or one letter wrong - so a caller's own metadata still passes through.
        engine.budget.assertProjectBudgetFields(body);
        // A value outside the catalogue's windows is the request's mistake on **any** plant: no
        // optic is budgeted at "1550 ", so the readability is refused once here - an active plant
        // used to reach the rows and answer a 200 with one identical `unknown wavelength` error per
        // ONT, the shape this whole block exists to stop. A plant with no root yet is not skipped:
        // it has no pair to break, but the value it sent is still unreadable.
        engine.budget.assertWavelengthValue(body);
        // The wavelength that pairs with the direction is a PON rule - the ONT launches upstream at
        // 1310 nm - and an active plant budgets its optic's own wavelength in either direction, so it
        // is checked here only for an OLT root, once, before any ONT is budgeted. Left to the rows, a
        // caller with `{"direction":"up","wavelength":"1550"}` got a `200` whose every row repeated the
        // same sentence, which reads as a plant full of broken ONTs instead of one wrong field.
        const roots = engine.network.listOf(project, 'nodes').filter(function (n) {
          return n && (n.type === 'olt' || n.type === 'headend');
        });
        // The root's row goes with the body, because the refusal has to name the *plant's* windows: an
        // XG-PON / XGS-PON plant transmits 1270 nm up and 1577 nm down, so a caller who sent the window
        // their own plant uses must not be told "a PON transmits ... upstream at 1310 nm" (that
        // sentence was false about the plant in front of them). A model the registry does not hold is
        // read as no row - `assertPonWavelength` keeps the GPON sentence for that, and `validate`
        // is what names the model.
        if (roots.length === 1 && roots[0].type === 'olt') {
          const oltModel = roots[0].model;
          const oltRow = registry.has('olt', oltModel) ? registry.get('olt', oltModel) : null;
          engine.budget.assertPonWavelength(body, oltRow);
        }
      } catch (err) {
        throw asBadRequest(err);
      }
      // ontId is a node id: an id that names nothing, or names the OLT, is the caller's
      // mistake. designForOnt throws for both, and uncaught that becomes a 500 - "the server
      // broke" - when the answer is a 400 naming the id and the ONTs this plant actually has.
      //
      // A value that is not a *string* was read as an id anyway, because the truthiness test
      // below decided whether to look up at all and the `===` test flattened the value:
      // `["n3"]` concatenated to "n3" and the 400 called the ONT the project has missing,
      // `{ id: "n3" }` became "[object Object]", and `0`/`""` are falsy so a caller who
      // asked to narrow got every ONT with a 200. The field is checked for shape first, so the
      // refusal names the field and what arrived rather than the plant.
      if (body.ontId !== undefined) {
        if (typeof body.ontId !== 'string') {
          return fail(req, res, 400, 'ontId must be a node id string and got ' +
            describeJsonBody(body.ontId) +
            ' - /budget narrows to one ONT by node id; omit the field to budget the whole plant');
        }
        if (body.ontId === '') {
          return fail(req, res, 400, 'ontId must be a node id string and got an empty string' +
            ' - /budget narrows to one ONT by node id; omit the field to budget the whole plant');
        }
        const nodes = engine.network.listOf(project, 'nodes');
        const onts = nodes.filter(function (n) { return n && n.type === 'ont'; });
        const target = nodes.find(function (n) { return n && n.id === body.ontId; });
        if (!target) {
          return fail(req, res, 400, 'no node with id "' + body.ontId + '"' + (onts.length
            ? ' - this project has ONTs: ' + onts.map(function (n) { return n.id; }).join(', ')
            : ' - this project has no ONTs'));
        }
        if (target.type !== 'ont') {
          return fail(req, res, 400, 'node "' + body.ontId + '" has type "' + target.type +
            '", not "ont" - /budget takes an ONT id');
        }
      }
      // Both forms answer the same row (`{ ont, name, result }` or `{ ont, name, error }`, with
      // `ont` the node id): `ontId` is the whole plant's answer with one row in it, not a second
      // schema. The bare result it used to send carried the ONT *model* in `ont` and turned a path
      // that cannot be budgeted into a 500 the list call reports as an error row.
      const budgets = body.ontId !== undefined
        ? [engine.network.budgetRow(project, body.ontId, registry, body)]
        : engine.network.allOntBudgets(project, registry, body);
      return sendJson(req, res, 200, { budgets: budgets });
    }

    if (action === '/bom' && isRead) {
      // A project on disk can predate the save-time check, or be edited by hand, so a span may name
      // a cable the catalogue does not have. That plant cannot be priced - it is not a broken
      // server - so answer 400 naming the span instead of letting the lookup's throw become a 500.
      // Any other error still escapes as a 500: a real fault must not be dressed up as caller input.
      let bom;
      try {
        bom = engine.length.billOfMaterials(project, registry, {});
      } catch (err) {
        // The same read as the validator, naming the span. A file edited by hand never met the write
        // gate, and cableToBuy's own sentence ("splices must be a number or an array") tells the
        // caller the server broke when it was the file's field that is not a count.
        // A list that is not a list is the file fault this reader exists to name: `"spans": "oops"`
        // reached `.map` and answered 500 from inside the catch, which is the opposite of a sentence.
        if (!Array.isArray(project.spans)) {
          return fail(req, res, 400, 'spans must be an array - the bill of materials prices a list of spans');
        }
        const unpriceable = project.spans.map(function (span, i) {
          if (!engine.network.isEntry(span)) {
            return 'span #' + i + ' is not a span object - the bill of materials prices objects ' +
              'with an id, a cable and a length in metres';
          }
          if (!span.cable) {
            // The field is missing, and the scan used to skip exactly this case (`span.cable && ...`)
            // so the lookup's `unknown cable model "null"` escaped as a 500 on a fault that is the
            // file's. Same sentence `network.validate` gives the project page.
            return 'span "' + span.id + '" has no cable model';
          }
          if (!registry.has('cable', span.cable)) {
            // The validator's sentence, remedy and all: a hand-edited file's typo is answered with the
            // models the catalogue does have, not only the name it did not find (SPEC §8).
            return 'span "' + span.id + '" uses unknown cable model "' + span.cable + '"' + registry.knownModelsTail('cable');
          }
          // A length that is absent, zero or not a number is the other file-edited state the BOM
          // refuses. Cable is looked up first, as `billOfMaterials` does, so a span wrong twice names
          // the cable - the fault a reader can act on without opening the file. The sentence comes
          // from the validator's own helper, so a text `"300"` is quoted as text here exactly as it
          // is on the project page and in the BOM's exception, not called a missing route.
          const lengthFault = engine.network.measuredLengthProblem(span, '#' + i);
          if (lengthFault) return lengthFault;
          // The validator's sentence, rendered by the validator's own helper: a count that arrived
          // as a number is shown bare and one a file holds as text is quoted, so this scan cannot
          // describe a span differently from `GET /api/projects/:id`.
          if (!engine.network.isSpanCount(span.splices)) {
            return 'span "' + span.id + '" has an invalid splices count ' + engine.network.showValue(span.splices);
          }
          if (!engine.network.isSpanCount(span.closures)) {
            return 'span "' + span.id + '" has an invalid closures count ' + engine.network.showValue(span.closures);
          }
          if (!engine.network.isBundleCount(span.bundles)) {
            return 'span "' + span.id + '" has an invalid bundles count ' + engine.network.showValue(span.bundles);
          }
          // `dropReserveM` is the last field `billOfMaterials` reads off the span; the validator
          // now refuses it by name at the write gate, but a file on disk predates that gate (or was
          // edited by hand), and `cableToBuy`'s sentence for it is the one that used to arrive as a
          // 500. Same rule, same wording as the validator.
          const reserveFault = engine.network.reserveProblem(span);
          if (reserveFault) return reserveFault;
          // A span can be finite per cable and still overflow once its bundle count is applied:
          // 1e308 m over two cables is Infinity. `billOfMaterials` refuses that by span, and this
          // scan is what turns the refusal into a 400 naming the span instead of a 500 - so it reads
          // the same product, after the count it depends on, and says the same thing.
          const spanRouteM = span.lengthM * (span.bundles === undefined ? 1 : span.bundles);
          if (!isFinite(spanRouteM)) {
            return 'span "' + span.id + '" runs ' + (span.bundles === undefined ? 1 : span.bundles) +
              ' cable(s) over ' + span.lengthM + ' m, so its route is beyond what this bill of ' +
              'materials can price: the product overflows to Infinity, and a purchase order cannot carry it';
          }
          return null;
        }).filter(function (problem) { return problem !== null; });
        if (!unpriceable.length) {
          // A refusal the scan above does not model - a span whose route rounds to 0.00 m (gh#164),
          // or a splice count so large the design length overflows to Infinity - is still a fault
          // of the plant the file holds, and `billOfMaterials` marks it with the span it priced.
          // Measured on main at b255d13: a project the API had just saved (PUT 200) with a 0.004 m
          // span answered `/bom` 500 carrying the BOM's own "measure the route" sentence, which
          // reads as the server breaking when it is the file's span to fix (gh#444). An error with
          // no span attribution is not caller input and still escapes as a 500.
          if (err && err.spanId !== undefined) throw asBadRequest(err);
          throw err;
        }
        throw asBadRequest(new Error(unpriceable.join('; ')));
      }
      return sendJson(req, res, 200, bom);
    }

    if (action === '/strands' && isRead) {
      // A project is a JSON file a person can edit, and `"spans": "oops"` is a state `validate`
      // names by field. `listOf` reads a non-list as the empty list so the file stays openable, and
      // the ledger inherits that reading: measured on the real server, a project holding an OLT, one
      // ONT and a string for `spans` answered `200 {"rows":[],"totalStrands":0,"totalUsed":0,
      // "utilisation":0,"overbooked":0}` - the empty-plant shape a scripted gate reads as every
      // cable having room, for a file it could not see. `/bom` has refused the same file since
      // gh#444 and `/budget` since gh#451 with the validator's own sentence; this reader answers
      // the same words from the same helper (`listShapeProblems`), so one file is never described
      // two ways, and the strand tab can no longer show a clean ledger for a plant it cannot read.
      const shape = engine.network.listShapeProblems(project);
      if (shape.length) return fail(req, res, 400, shape.join('; '));
      // The entry inside the list is the same fault one level down. `strandLedger` skips a span that
      // is not an object so a hand-edited file stays openable, but this endpoint then answered the
      // shape of a plant it could not see: `"spans": [null]` was `{rows: [], totalStrands: 0,
      // utilisation: 0, overbooked: 0}` (the clean bill gh#501 fixed for the list itself), and one
      // readable span beside a null was a partial tick sheet with the unmeasured cable missing and no
      // sign of it. `/budget` refuses the same file by position with the same helper; the ledger
      // walks `spans`, so it asks for spans - a null node is not a cable fact it states.
      const entries = engine.network.entryShapeProblems(project, ['spans']);
      if (entries.length) return fail(req, res, 400, entries.join('; '));
      return sendJson(req, res, 200, engine.network.strandLedger(project, registry));
    }

    // An action that is not in the table above is a sub-resource that does not exist: no method
    // makes `/api/projects/x/nope` work, and the old 405 ("method not allowed") implied one might.
    return fail(req, res, 404, 'no such endpoint: ' + pathname);
  }

  if (pathname === '/api/design/synthesise' && method === 'POST') {
    const body = await readJsonBody(req, MAX_UPLOAD_BYTES);
    // Before the required-field check, because a misspelt key and a missing one are different
    // mistakes: "demand is required" for a body carrying "demnd" describes the symptom and hides the
    // cause, and a misspelt "applyToProject" answers 200 with the plant never written. The endpoint's
    // own two keys are the ones this guard owns - the design's options have their own.
    const envelopeTypo = Object.keys(body).filter(function (key) {
      return SYNTHESISE_READ_FIELDS.indexOf(key) === -1 &&
        designFields.suggestField(key, SYNTHESISE_READ_FIELDS) !== null;
    });
    if (envelopeTypo.length) {
      const field = envelopeTypo[0];
      const meant = designFields.suggestField(field, SYNTHESISE_READ_FIELDS);
      return fail(req, res, 400, 'POST /api/design/synthesise does not read the field "' + field +
        '" - did you mean "' + meant + '"? This endpoint reads "demand" (the list it designs) and ' +
        '"applyToProject" (the only key that writes the plant) itself, so without this refusal the ' +
        'key is dropped and the design runs over the demand it did receive while the project the ' +
        'caller named as "' + field + '" is never touched.');
    }
    if (body.demand === undefined) return fail(req, res, 400, 'demand is required: a CSV string or an array of { lat, lon } rows');
    // The design reads its options off the caller's body - minus the two keys that are this
    // endpoint's own envelope: `demand` is the first argument, and `applyToProject` is the step after
    // the design, not a design option.
    //
    // This used to forward a whitelist of named keys, and it dropped two documented options while
    // doing so: a body naming a 48-fibre `ladder` designed the trunk on 12-fibre cable, and
    // `overlengthPct: 10` answered the design measured at 3%. A key added to the design and forgotten
    // here is a setting that never arrives, and the engine's own guards cannot fire on a key they
    // never receive (`{"overlengthPct": "ten"}` answered 200). The whole body goes through instead;
    // `design.options` refuses the value it cannot use, and now also a key that is a near miss of one
    // it reads: `{"margindb": 40}` used to answer `ok: true` at the 3 dB default while
    // `{"marginDb": 40}` refuses the estate.

    // `applyToProject` names a project, and a value that does not name one is the caller's mistake -
    // not "no project was named". The handler tested it for truthiness, so measured on 3007a02:
    // `""`, `0` and `false` answered 200 with no `applied` and the project untouched (a caller whose
    // project id went missing was told the design was applied, to nothing); `true` and `{}` fell
    // through to the store and answered 404 `no project with id "true"` - a type error dressed as a
    // missing project, which sends the caller hunting for one they deleted; and `["p1a2b3"]` answered
    // 200 and *replaced the plant*, because String(["p1a2b3"]) is "p1a2b3" - the same coercion that
    // made /budget look up "n3" for `["n3"]`. The field is checked for shape first, as `ontId` is,
    // and before the design runs: a misspelt id must not be reported as "the design produced no
    // feasible plant to apply". `null` stays design-only - it is how JSON says an optional field has
    // no value, and the same reading `overlengthPct: null` gets.
    const applyTo = body.applyToProject;
    if (applyTo !== undefined && applyTo !== null && (typeof applyTo !== 'string' || applyTo === '')) {
      const got = applyTo === '' ? 'an empty string' : describeJsonBody(applyTo);
      return fail(req, res, 400, 'applyToProject must be the id of the project the design replaces and got ' +
        got + ' - omit the field to design without writing');
    }

    const designOpts = Object.assign({}, body);
    delete designOpts.demand;
    delete designOpts.applyToProject;
    let result;
    try {
      result = engine.design.synthesise(body.demand, designOpts, registry);
    } catch (err) {
      throw asBadRequest(err);
    }

    if (applyTo === undefined || applyTo === null) return sendJson(req, res, 200, result);

    // Applying a design is a separate, explicit step: the caller asked for a design, and a design
    // that silently overwrote their project would be the worst kind of helpful.
    if (!result.ok) {
      return fail(req, res, 400, 'the design produced no feasible plant to apply', {
        candidates: result.candidates.map(function (c) {
          return { label: c.label, feasible: c.feasible, reasons: c.reasons };
        })
      });
    }
    let project;
    try {
      project = store.readProject(applyTo, ctx.dataRoot);
    } catch (err) {
      return fail(req, res, 404, err.message);
    }
    const replaced = engine.project.replacePlant(project, result.plant, {});
    if (replaced.error) return fail(req, res, 400, replaced.error);
    const candidate = replaced.project;
    candidate.updatedAt = new Date().toISOString();
    const check = engine.project.check(candidate, registry);
    if (!check.ok) return fail(req, res, 400, 'the designed plant does not validate', { errors: check.errors });
    store.writeProject(candidate, ctx.dataRoot);
    return sendJson(req, res, 200, Object.assign(result, {
      applied: { projectId: candidate.id, nodes: candidate.nodes.length, spans: candidate.spans.length, warnings: check.warnings }
    }));
  }

  if (pathname === '/api/import/demand' && method === 'POST') {
    // Parse and report only: the caller sees which rows were rejected before anything is designed.
    const body = await readJsonBody(req, MAX_UPLOAD_BYTES);
    // A misspelt key is refused by its spelling before the rows are looked for. Without this,
    // `{"demnd": ...}` answered "demand is required" - the symptom the synthesise envelope guard
    // above exists to stop naming instead of the cause. Only a plain object is inspected: an array
    // body (whose keys are `0`, `1`, ...) has no field names to misspell.
    if (body && typeof body === 'object' && !Array.isArray(body)) {
      const envelopeTypo = Object.keys(body).filter(function (key) {
        return DEMAND_READ_FIELDS.indexOf(key) === -1 &&
          designFields.suggestField(key, DEMAND_READ_FIELDS) !== null;
      });
      if (envelopeTypo.length) {
        const field = envelopeTypo[0];
        const meant = designFields.suggestField(field, DEMAND_READ_FIELDS);
        return fail(req, res, 400, 'POST /api/import/demand does not read the field "' + field +
          '" - did you mean "' + meant + '"? The endpoint reads its rows under "demand", or the two ' +
          'aliases "csv" and "text", and a key one keystroke from one of them is dropped: the rows ' +
          'it holds are never parsed, and the import is refused as though no demand were sent at ' +
          'all. Fields it reads: ' + DEMAND_READ_FIELDS.join(', '));
      }
    }
    const input = body.demand !== undefined ? body.demand : (body.csv !== undefined ? body.csv : body.text);
    if (input === undefined) return fail(req, res, 400, 'demand is required: a CSV string or an array of rows');
    let parsed;
    try {
      parsed = engine.demand.prepare(input, {});
    } catch (err) {
      throw asBadRequest(err);
    }
    return sendJson(req, res, 200, {
      points: parsed.points,
      rejected: parsed.rejected,
      duplicates: parsed.duplicates,
      // The duplicate count's other half: one entry per dropped point, named by its row and its
      // address, so a customer a geocoder collapsed into a neighbour is findable instead of just
      // counted (the same rule the KML importer's `unsupported` list follows).
      droppedDuplicates: parsed.droppedDuplicates,
      meta: parsed.meta,
      bbox: parsed.bbox
    });
  }

  if (pathname === '/api/design/budget' && method === 'POST') {
    // The caller hands us a design, not a saved project: a design with no OLT model is their
    // mistake, so it is a 400 that names the field. Letting the engine's TypeError escape said
    // "internal error" and told the caller the server was broken when their request was.
    const body = await readJsonBody(req);
    // The design is the object under "design", or the body itself - and the choice is made by
    // presence, not truthiness. `body.design || body` read `{"design": ""}`, `0` and `false` as
    // "no design named" and budgeted the envelope as if it were the design, so the caller was told
    // `design.olt.model is required` - a field they never wrote - for an empty design they did send.
    // `null` keeps the reading every optional field gets (`points: null`, `overlengthPct: null`):
    // not set, so the body is the design. Everything else reaches the engine, whose own guard names
    // a shape that is not an object (`assertDesignObject` in engine/budget.js).
    // A setting beside the design is not read by it: the endpoint reads `design`, or the body when
    // that key is absent, and nothing else. `{"design": {...}, "marginDb": 40}` used to answer 200
    // with `marginDb: 3` echoed - a 40 dB reserve dropped, every verdict computed against 3 - and
    // `{"Design": {...}}` blamed a missing OLT the caller had written one level up. Refused by name
    // before the design is chosen, so the caller hears what the endpoint reads (engine/budget.js).
    try {
      engine.budget.assertDesignEnvelope(body);
    } catch (err) {
      throw asBadRequest(err);
    }
    const design = body.design === undefined || body.design === null ? body : body.design;
    let result;
    try {
      result = engine.budget.opticalBudget(design, registry);
    } catch (err) {
      throw asBadRequest(err);
    }
    return sendJson(req, res, 200, result);
  }

  if (pathname === '/api/design/link' && method === 'POST') {
    // A site-to-site circuit: two sites, an optic at each end, both legs routed along the supplied
    // duct graph. Refusals are 400s: a link without two sites is a caller error, not a server fault.
    const body = await readJsonBody(req, MAX_UPLOAD_BYTES);
    try {
      return sendJson(req, res, 200, engine.link.design(body, registry));
    } catch (err) {
      throw asBadRequest(err);
    }
  }

  if (pathname === '/api/design/length' && method === 'POST') {
    const body = await readJsonBody(req);
    let result;
    try {
      // `points` is the route form's own field, and the test for it is presence, not arrayness: a
      // `points` that arrived as text (a client that stringified its route, a pasted coordinate
      // string) was not an array, so it fell through to `routeM` and was refused as "routeM is
      // required" - a sentence about a field the caller never meant to send, hiding that `points`
      // was the mistake. `cableToBuyForRoute` already refuses a non-list by name; letting it see
      // the value is what makes that sentence reachable. `null` stays "no points", the reading
      // every optional field gets, and a valid list beside a `routeM` still measures the points.
      result = body.points === undefined || body.points === null
        ? engine.length.cableToBuy(body)
        : engine.length.cableToBuyForRoute(body.points, body);
    } catch (err) {
      throw asBadRequest(err);
    }
    return sendJson(req, res, 200, result);
  }

  if (pathname === '/api/design/splitter') {
    // A split ratio is an integer division factor. `Number('')` is 0 and `Math.log10(0)` is
    // -Infinity, which JSON turns into `null`, so the old endpoint answered 200 with no loss
    // figure at all for ratio=0, ratio=abc and a bare `?ratio=`. A figure that cannot be
    // computed is refused by name, never returned as null.
    const raw = url.searchParams.get('ratio');
    // The ratio has to be written as a decimal figure, not merely convert to one: `Number('0x10')`
    // is 16, `Number('0b1000')` and `Number('0o10')` are 8, so the old test answered
    // `?ratio=0x10` with `{ ratio: 16, idealSplitLossDb: 12.04 }` - a split for a spelling no
    // planner writes a ratio in, and the same `Number()` leniency the demand importer refuses for a
    // coordinate (`Number('0x33')` is 51, gh#759). `decimalLiteral` is that one reader, shared with
    // the demand and KML importers, so the grammar cannot drift between them (gh#840, gh#848).
    const ratio = raw === null ? 8 : decimal.decimalLiteral(raw);
    if (ratio === null || !Number.isInteger(ratio) || ratio < 2) {
      return fail(req, res, 400, 'ratio must be a whole split ratio of 2 or more (e.g. 8, 16, 32), got "' +
        (raw === null ? '' : raw) + '"');
    }
    const ideal = 10 * Math.log10(ratio);
    return sendJson(req, res, 200, { ratio: ratio, idealSplitLossDb: Math.round(ideal * 100) / 100 });
  }

  if (pathname === '/api/import/network' && method === 'POST') {
    // Street/duct geometry for the router. Accepts KML, KMZ or JSON edges, and answers with the graph
    // it built so the caller can see what it is about to design on - and hand it back unchanged.
    const buf = await readBody(req, MAX_UPLOAD_BYTES);
    const type = String(req.headers['content-type'] || '');
    const isKmz = /kmz/.test(type) || (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50);
    const text = buf.toString('utf8');
    // The JSON form is documented, and the header is not what makes a body JSON: "curl -d" labels it
    // application/x-www-form-urlencoded and a bare fetch body has no type at all. Read only behind a
    // "...json" header, those bytes went to the KML parser and were refused as "not a KML document" -
    // naming the reader rather than the body. The first non-space byte is unambiguous: KML opens with
    // "<", a zip with "PK", and the two documented JSON shapes with "{" or "[".
    const looksJson = !isKmz && /^[\s\uFEFF]*[{[]/.test(text);
    const isJson = /json/.test(type) || looksJson;
    let input;
    if (isKmz) {
      // A zip we cannot read - no central directory, or no .kml inside it - is the uploader's file,
      // not a broken server. `/api/import/kml` already answers 400 for these bytes; leaving this
      // call outside a try sent the zip parser's sentence through the generic handler as a 500,
      // so one endpoint called the same upload "your mistake" and the other "the server broke".
      try {
        input = engine.kml.kmzToKml(buf);
      } catch (err) {
        throw asBadRequest(err);
      }
    } else if (isJson) {
      try {
        input = JSON.parse(text);
      } catch (err) {
        return fail(req, res, 400, 'invalid JSON body: ' + err.message);
      }
    } else input = text;

    let graph;
    try {
      graph = engine.street.buildGraph(input, {});
    } catch (err) {
      throw asBadRequest(err);
    }
    const edges = Array.from(graph.edges.values())
      .sort(function (a, b) { return a.id < b.id ? -1 : 1; })
      .map(function (edge) {
        return { id: edge.id, lengthM: Math.round(edge.lengthM * 10) / 10, coords: edge.geometry };
      });
    return sendJson(req, res, 200, { stats: graph.stats(), edges: edges });
  }

  if (pathname === '/api/import/kml' && method === 'POST') {
    const buf = await readBody(req, MAX_UPLOAD_BYTES);
    const isKmz = /kmz/.test(String(req.headers['content-type'] || '')) ||
      (buf.length > 4 && buf.readUInt32LE(0) === 0x04034b50);
    // A file that is not KML is the uploader's mistake, and `/api/import/network` already says so
    // with a 400 for the same bytes. This endpoint answered 500, which reads as "the importer is
    // broken" - it is not, the file is.
    let parsed;
    let classified;
    try {
      parsed = isKmz ? engine.kml.parseKmz(buf) : engine.kml.parseKml(buf.toString('utf8'));
      classified = engine.kml.classify(parsed, {});
    } catch (err) {
      throw asBadRequest(err);
    }
    return sendJson(req, res, 200, Object.assign({ name: parsed.name, unsupported: parsed.unsupported }, classified));
  }

  if (pathname.startsWith('/api/')) return noSuchEndpoint(req, res, pathname);
  // docs/API.md promises every 405 names the path and carries `Allow`. The plan page and the static
  // files are read-only surfaces outside `/api`, and this fallthrough answered a bare
  // `method not allowed`: a script that POSTed a plan learned neither the path nor the method to
  // send instead.
  //
  // The path is settled before the method, because a 405 says "this resource exists and answers
  // these methods" - a promise a path that is not there cannot keep. `POST /api` answered
  // `405 ... it answers GET, HEAD` while `GET /api` answered `404 not found`, and `POST /nope.txt`
  // advertised a file that does not exist; docs/API.md: an unknown path is the 404 whatever method
  // it is asked with. A traversal is the 400 the read door gives it, on either method.
  if (method !== 'GET' && method !== 'HEAD') {
    const traversal = pathname === '/' ? '' : pathname.replace(/^\/+/, '');
    if (traversal.indexOf('..') !== -1) return fail(req, res, 400, 'bad path');
    if (!readOnlyPathExists(pathname, ctx.dataRoot)) return fail(req, res, 404, 'not found');
    return methodNotAllowed(req, res, pathname, ['GET', 'HEAD']);
  }
  if (pathname.indexOf('/print/project/') === 0) {
    const id = pathname.slice('/print/project/'.length);
    let project;
    try {
      project = store.readProject(id, ctx.dataRoot);
    } catch (err) {
      const html = '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Project not found</title></head>' +
        '<body><h1>Project not found</h1><p>' + escapeHtml(err.message) + '</p></body></html>';
      res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': Buffer.byteLength(html) });
      return res.end(html);
    }
    return printPage(req, res, project, registry);
  }

  if (pathname === '/fiber.js') return serveEngineFile(req, res, 'fiber.js');
  return serveStatic(req, res, pathname);
}

// ---------------------------------------------------------------- printed plan

function escapeHtml(value) {
  return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, function (ch) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
  });
}

function metres(n) {
  return String(Number(Number(n).toFixed(1)));
}

/**
 * The nodes the printed plan could not draw, named.
 *
 * A node is placed at `lat` and `lon` or at neither, and neither is the legitimate "not placed
 * yet" state (`docs/API.md`, SPEC section 1) - not an error, and not a reason to draw the node
 * somewhere. `scene.project` answers it with the centre of the sheet so the canvas has something to
 * click and place; a plan is not clickable, so the drawing leaves it off and this sentence carries
 * the fact instead. The span loop already skipped a span with an unplaced end, so a sheet drawing
 * the node without its cables was the worst of both: a closure on a street that is not its own.
 */
function unplacedNote(nodes) {
  const names = nodes.slice(0, 8).map(function (node) {
    const label = node.name || node.model || node.id;
    if (!node.id || label === node.id) return String(label || 'node');
    return label + ' (' + node.id + ')';
  });
  const more = nodes.length - names.length;
  return nodes.length + ' ' + (nodes.length === 1 ? 'node has' : 'nodes have') +
    ' no coordinates and ' + (nodes.length === 1 ? 'is' : 'are') + ' not on the drawing: ' +
    names.join(', ') + (more > 0 ? ', and ' + more + ' more' : '') +
    '. A node is drawn once it has a latitude and a longitude.';
}

/**
 * The metres-per-pixel figure a printed plan states beside its scale bar, at the precision the sheet
 * needs rather than the precision a length gets.
 *
 * The bar is drawn from the *unrounded* projection - `scene.scaleBar` divides the bar's metres by
 * `transform.metresPerPixel` - so a figure rounded to one decimal contradicts the drawing beside it:
 * a 415.7 m estate projects at 0.5146 m/px and its 50 m bar is 97.16 px long, which the printed "0.5"
 * reads as 48.6 m, 2.8% short; two properties 26 m apart project at 0.05557 m/px, the 5 m bar is 90 px,
 * and "0.1" reads it as 9 m. The bar comes from the scale, so the figure has to agree with it.
 *
 * Three decimal places is the rule `scene.exportPlan` already prints on the PNG of the same drawing,
 * and reusing it keeps the sheet and its image stating one number. It is not enough on its own: at
 * 0.05557 m/px it gives 0.056, still 0.8% off. Where three decimals cannot hold half a percent, three
 * significant digits can, by construction, and that is the fallback.
 */
function scaleFigure(n) {
  const v = Number(n);
  if (!isFinite(v)) return String(v);
  const fixed = Number(v.toFixed(3));
  if (fixed > 0 && Math.abs(fixed - v) <= v * 0.005) return String(fixed);
  return String(Number(v.toPrecision(3)));
}

function planSvg(project) {
  const width = 900, height = 560;
  const nodes = engine.network.listOf(project, 'nodes');
  const spans = engine.network.listOf(project, 'spans');
  // The box is fitted to the nodes *and* the route geometry drawn through it. Fitting the nodes
  // alone clipped a routed span wherever its bend left the nodes' own extent: two properties on one
  // east-west line have a 0 m vertical extent, the fit takes its scale from the width, and a street
  // 334 m north is drawn at y = -367.9 on a 560 px page - off the plan a crew measures along.
  const transform = scene.project(nodes, {
    width: width, height: height, pad: 46, include: scene.drawnRoutePoints(nodes, spans)
  });
  const placed = new Map(transform.nodes.map(function (n) { return [n.id, n]; }));
  const parts = [];

  parts.push('<rect x="0" y="0" width="' + width + '" height="' + height + '" fill="#ffffff"/>');

  for (const span of spans) {
    if (!span) continue;
    const a = placed.get(span.from);
    const b = placed.get(span.to);
    if (!a || !b || !a.placed || !b.placed) continue;
    // A project stored before the route gate (network.validate) may carry a point no projector can
    // place. This page draws the points it can and falls back to the node-to-node line, so one bad
    // entry cannot turn the plan a crew signs off into a 500 (gh#149).
    const routePoints = Array.isArray(span.route)
      ? span.route.filter(function (point) { return engine.geo.isCoordinate(point); })
      : [];
    if (routePoints.length > 2) {
      // A routed span is drawn along its street geometry, exactly as the canvas draws it.
      const points = scene.projectPoints(routePoints, {
        width: width, height: height, scale: transform.scale, centre: transform.centre
      }).map(function (p) { return p.x + ',' + p.y; }).join(' ');
      parts.push('<polyline points="' + points + '" fill="none" stroke="#3d4b5a" stroke-width="2.5" ' +
        'stroke-linecap="round" stroke-linejoin="round"/>');
    } else {
      parts.push('<line x1="' + a.x + '" y1="' + a.y + '" x2="' + b.x + '" y2="' + b.y + '" ' +
        'stroke="#3d4b5a" stroke-width="2.5" stroke-linecap="round"/>');
    }
    parts.push('<text x="' + ((a.x + b.x) / 2) + '" y="' + ((a.y + b.y) / 2 - 5) + '" fill="#4a5568" ' +
      'font-size="11" text-anchor="middle">' + escapeHtml(scene.spanLabel(span)) + '</text>');
  }

  // Only a node with a position is drawn. `scene.project` answers an unplaced node with
  // `{ x: width / 2, y: height / 2, placed: false }` so the canvas has something to click and place,
  // and the span loop below already skips a span with an unplaced end - the node loop did not, so a
  // closure with `lat: null, lon: null` was drawn at the centre of the sheet as if it stood there
  // (gh#1144). The page names the ones it leaves off instead (`unplacedNote`).
  const drawn = transform.nodes.filter(function (node) { return node.placed; });
  const unplaced = transform.nodes.filter(function (node) { return !node.placed; });
  for (const node of drawn) {
    const radius = node.type === 'olt' ? 14 : node.type === 'splitter' ? 10 : node.type === 'ont' ? 8 : 11;
    parts.push('<circle cx="' + node.x + '" cy="' + node.y + '" r="' + radius + '" fill="' +
      scene.nodeColour(node) + '" stroke="#0b0f13" stroke-width="1.5"/>');
    parts.push('<text x="' + node.x + '" y="' + (node.y + radius + 14) + '" fill="#1a202c" font-size="11" ' +
      'text-anchor="middle">' + escapeHtml(scene.nodeLabel(node)) + '</text>');
  }

  // The scale bar is the difference between a plan and a picture. A projection with no scale would
  // make the bar meaningless, so it is only drawn when project() produced a metresPerPixel *and* a
  // box to measure it against.
  //
  // An empty plant gets a metresPerPixel anyway: `scene.project` falls back to its 25 m "one place"
  // view when the fit box spans less than that, so a project whose only node is the OLT
  // `POST /api/projects` plants with `lat: null, lon: null` printed "1 px = 0.107 m ... (scale bar:
  // 10 m)" beside that node drawn at the centre - a surveyed-looking scale from an extent no node
  // occupies. With no placed node there is nothing to measure, so the sheet says so instead.
  let scaleText = 'scale unavailable: no placed nodes';
  if (transform.metresPerPixel && transform.bounds) {
    const bar = scene.scaleBar(transform.metresPerPixel, 160);
    const x = 28, y = 524;
    parts.push('<line x1="' + x + '" y1="' + y + '" x2="' + (x + bar.pixels) + '" y2="' + y +
      '" stroke="#1a202c" stroke-width="3"/>');
    parts.push('<line x1="' + x + '" y1="' + (y - 6) + '" x2="' + x + '" y2="' + (y + 6) + '" stroke="#1a202c" stroke-width="3"/>');
    parts.push('<line x1="' + (x + bar.pixels) + '" y1="' + (y - 6) + '" x2="' + (x + bar.pixels) + '" y2="' + (y + 6) +
      '" stroke="#1a202c" stroke-width="3"/>');
    parts.push('<text x="' + x + '" y="' + (y - 10) + '" fill="#1a202c" font-size="12">' + escapeHtml(bar.label) + '</text>');
    scaleText = '1 px = ' + scaleFigure(transform.metresPerPixel) + ' m on this drawing (scale bar: ' + bar.label + ')';
  }

  return {
    svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height + '" ' +
      'width="100%" role="img" aria-label="Plan of ' + escapeHtml(project.name || project.id) + '">' +
      parts.join('') + '</svg>',
    scaleText: scaleText,
    unplaced: unplaced
  };
}

function tableHtml(headers, rows, opts) {
  const o = opts || {};
  const head = '<thead><tr>' + headers.map(function (h) { return '<th>' + escapeHtml(h) + '</th>'; }).join('') + '</tr></thead>';
  const body = rows.length
    ? rows.map(function (row) {
      return '<tr>' + row.map(function (cell) {
        const c = cell && typeof cell === 'object' ? cell : { text: cell };
        return '<td' + (c.cls ? ' class="' + c.cls + '"' : '') + '>' + (c.html !== undefined ? c.html : escapeHtml(c.text)) + '</td>';
      }).join('') + '</tr>';
    }).join('')
    : '<tr><td colspan="' + headers.length + '" class="muted">' + escapeHtml(o.empty || 'nothing to show') + '</td></tr>';
  return '<table>' + head + '<tbody>' + body + '</tbody></table>';
}

/**
 * What the splice sheet says a strand is joined to.
 *
 * A closure joins strand to strand (`splicedTo`), a strand on one cable is parked, and a splitter
 * neither: its input strand terminates on the splitter and its output strands leave from numbered
 * ports. Printing a span id for a splitter row would send a crew splicing the PON port straight to a
 * customer and past the split.
 */
function spliceTarget(row, point) {
  if (row.via === 'splitter-input') {
    return point.termination === 'connectorised' ? 'splitter input (2 connectors)' : 'splitter input (1 splice)';
  }
  if (row.via === 'splitter-port') return 'splitter port P' + row.port;
  return row.splicedTo.length ? row.splicedTo.join(', ') : 'parked';
}

function printPage(req, res, project, registry) {
  const stats = engine.network.stats(project, registry);
  const check = engine.project.check(project, registry);
  const plan = planSvg(project);
  const root = engine.network.listOf(project, 'nodes').find(function (n) {
    return engine.network.isEntry(n) && (n.type === 'olt' || n.type === 'headend');
  });
  const technology = root ? (root.type === 'olt' ? 'PON' : 'active') : 'no head-end';
  // An active plant has no ONT and no G.984 class: its ends are customer optics, and the figure its
  // receivers are held to is the optic pair's own loss budget, which `budget.pointToPoint` prints as
  // "the N dB this optic pair can afford". The plan is the page a crew signs off, so it speaks the
  // plant's own language - the same defect gh#653 fixed in auto-design's report, one surface over.
  const active = Boolean(root && root.type === 'headend');
  const endNoun = active ? 'customer optic' : 'ONT';

  let bom = null, bomError = null;
  try {
    bom = engine.length.billOfMaterials(project, registry, {});
  } catch (err) {
    bomError = err.message;
  }

  const splice = engine.network.spliceTable(project, registry);

  const meta = [
    'project ' + (project.id || '?'),
    technology + (root && root.model ? ' (' + root.model + ')' : ''),
    stats.nodes + ' node(s)',
    stats.spans + ' span(s)',
    metres(stats.routeM) + ' m of route',
    stats.onts + ' ' + endNoun + '(s)'
  ].join(' \u00b7 ');

  const out = [];
  out.push('<!DOCTYPE html>');
  out.push('<html lang="en"><head><meta charset="utf-8">');
  out.push('<title>' + escapeHtml(project.name || project.id) + ' \u2014 plan</title>');
  out.push('<style>' +
    'body{font:12px/1.45 "Helvetica Neue",Arial,sans-serif;color:#111;background:#fff;margin:0;padding:24px;max-width:1000px}' +
    'h1{font-size:20px;margin:0 0 2px}h2{font-size:15px;margin:18px 0 6px;border-bottom:1px solid #999;padding-bottom:2px}' +
    'h3{font-size:13px;margin:14px 0 4px}.meta{color:#444;margin:0 0 12px}' +
    '.muted{color:#666}table{border-collapse:collapse;width:100%;margin:4px 0 12px}' +
    'th,td{border:1px solid #999;padding:3px 6px;text-align:left;vertical-align:top}' +
    'th{background:#eee;font-weight:600}.num{text-align:right}.err{color:#a00}.warn{color:#8a5a00}' +
    '.swatch{display:inline-block;width:10px;height:10px;border:1px solid #333;margin-right:4px;vertical-align:middle}' +
    '.drawing{border:1px solid #999}footer{margin-top:18px;color:#666;font-size:10px}' +
    '@page{margin:14mm}@media print{body{padding:0;max-width:none}thead{display:table-header-group}' +
    'tr{page-break-inside:avoid}h2{page-break-after:avoid}.drawing{page-break-inside:avoid}}' +
    '</style></head><body>');

  out.push('<h1>' + escapeHtml(project.name || project.id) + '</h1>');
  out.push('<p class="meta">' + escapeHtml(meta) + '</p>');
  out.push('<div class="drawing">' + plan.svg + '</div>');
  out.push('<p class="muted">' + escapeHtml(plan.scaleText) + '</p>');
  if (plan.unplaced.length) out.push('<p class="muted">' + escapeHtml(unplacedNote(plan.unplaced)) + '</p>');

  // The budget's warnings are the plan's warnings, not a separate page. `project.check` is
  // structural - it never runs an optical budget - so a link that is clean only at the bottom of
  // its launch window (#111) printed as "No errors and no warnings" while the Signal tab said
  // nothing either. A plan is signed off from this page, so the band has to be on it.
  //
  // The *verdict* belongs on it too (#138). `warnings` was the only field asked for, so a budget the
  // engine calls `fail` - headroom under the margin, or an ODN over the PON class - printed
  // "No errors and no warnings." on the page somebody signs the build off from. `project.check` is
  // structural by design and cannot catch it, and `reasons` is the field a crew acts on.
  const signalWarnings = [];
  const signalErrors = [];
  let budgetRows = [];
  try {
    budgetRows = engine.network.allOntBudgets(project, registry, {});
  } catch (err) {
    // A budget that cannot be run is not a clean plan: an unknown link is exactly what nobody can
    // sign off. As a warning it read as a remark beside a section that said nothing about the verdict.
    signalErrors.push('the optical budget could not be run: ' + err.message);
  }
  for (const row of budgetRows) {
    const label = row.name || row.ont;
    if (row.error) {
      // An ONT whose path cannot be budgeted (an unknown model, no route to the OLT) is a row with
      // an `error`, not a result - it used to be dropped from this page entirely.
      signalErrors.push(label + ': ' + row.error);
      continue;
    }
    if (!row.result) continue;
    const result = row.result;
    if (result.verdict === 'fail') {
      signalErrors.push(label + ': ' + (result.reasons.length
        ? result.reasons.join('; ')
        : 'the optical budget failed'));
    } else if (result.verdict === 'marginal') {
      // `marginal` has no sentence of its own - it is the band the engine invented because the
      // design builds but needs a decision - so the plan names the figure that put it there.
      // A PON closes with the class it is held to; a link has none, so it names the pair's budget in
      // the words `pointToPoint` prints. The figure is the same subtraction either way.
      const ceiling = active && typeof result.budgetDb === 'number'
        ? result.classHeadroomDb + ' dB left of ' + engine.budget.linkBudgetPhrase(result.budgetDb)
        : result.classHeadroomDb + ' dB of class budget left';
      signalWarnings.push(label + ': the optical budget is marginal, not ok - headroom ' +
        result.headroomDb + ' dB against the ' + result.marginDb + ' dB margin, ' + ceiling);
    }
    (result.warnings || []).forEach(function (w) {
      signalWarnings.push(label + ': ' + w);
    });
  }

  // ---- the other direction of the same link -------------------------------------------------------
  //
  // A PON is two links over one ODN: the OLT launches into the ONT, and the ONT launches into the
  // OLT. Every caller above budgets the default direction, so the page a crew signs off carried the
  // downstream verdict and nothing else - and the two disagree exactly where it costs money. A C+
  // line card (launch +3..+7 dBm, receiver overload -12 dBm) behind an ODN of 11.7 dB sees
  // +0.5 dBm - 11.725 = -11.22 dBm at the ONT's launch floor: 0.78 dB over its overload point,
  // `fail`, and a 6 dB pad sized at the top of the ONT's window. Downstream the same ODN is
  // -8.53 dBm against an ONT overload of -8 dBm - inside it, `ok`, with only the launch-window band
  // (#111) saying anything. So a crew reads the band note, fits the 4 dB pad it names, and the OLT
  // still saturates on the ONT's launch.
  //
  // Only the verdicts are lifted, never the upstream `warnings`: the band note above already takes
  // both passes and names the size that clears both receivers, and a failing row's own reason names
  // the same size (a pad anywhere in the ODN serves both directions). Two pad sentences for one ODN
  // read as two pads to buy.
  //
  // A row whose path cannot be budgeted carries `error` and is skipped: the downstream pass above
  // already printed that fault, and a path fault is not a direction fault.
  let upstreamRows = [];
  try {
    upstreamRows = engine.network.allOntBudgets(project, registry, { direction: 'up' });
  } catch (err) {
    signalWarnings.push('the upstream optical budget could not be run: ' + err.message);
  }
  // The band, once for the plant (#111, #110). Every per-ONT budget row already carries its own
  // sentence, and a 1:16 estate puts all sixteen in the same band - sixteen copies of one sentence
  // bury the two numbers the page exists for: how much of the estate is in the band, and how much pad
  // to buy. The per-ONT rows stay: a warning names the ONT it is about.
  //
  // The band is one pad in one ODN, so it is sized from both passes (#233). `budget.launchWindowNote`
  // given the downstream rows alone sized the pad for the ONT receiver: a C+ estate 3 km out is
  // `ok` in both directions, 3 dB in the downstream band and 5 dB in the upstream one, and a crew that
  // fitted the 3 dB pad it named left the OLT receiver 1.45 dB over its overload point at the top of
  // the ONT's window. The same sentence is what a synthesised design puts in its `warnings`, so the
  // page and the report that chose the design cannot disagree about the size to buy.
  const bandNote = engine.budget.launchWindowNote(budgetRows, { other: upstreamRows });
  if (bandNote) signalWarnings.unshift(bandNote.text);
  const upstreamBudgeted = upstreamRows.filter(function (r) { return r.result; });
  const upstreamFailures = upstreamBudgeted.filter(function (r) { return r.result.verdict === 'fail'; });
  const upstreamMarginals = upstreamBudgeted.filter(function (r) { return r.result.verdict === 'marginal'; });
  // The launch side of the upstream verdict is the head-end optic on an active plant and the OLT's
  // receiver on a PON; naming the wrong one is the mistake this sentence exists to prevent.
  const upstreamEnd = root && root.type === 'headend' ? 'head-end optic' : 'OLT receiver';
  if (upstreamFailures.length) {
    // The lowest ONT id, so the sentence does not depend on the order the plant was built in.
    const worst = upstreamFailures.reduce(function (a, b) { return String(b.ont) < String(a.ont) ? b : a; });
    signalErrors.push(upstreamFailures.length + ' of ' + upstreamBudgeted.length + ' ' + endNoun +
      (upstreamBudgeted.length === 1 ? '' : 's') + ' ' + (upstreamFailures.length === 1 ? 'fails' : 'fail') +
      ' upstream at the ' + upstreamEnd + ' - ' + (worst.name || worst.ont) + ': ' +
      worst.result.reasons.join('; '));
  }
  if (upstreamMarginals.length) {
    const tightest = upstreamMarginals.reduce(function (a, b) {
      const diff = b.result.headroomDb - a.result.headroomDb;
      if (diff !== 0) return diff < 0 ? b : a;
      return String(b.ont) < String(a.ont) ? b : a;
    });
    signalWarnings.push(upstreamMarginals.length + ' of ' + upstreamBudgeted.length + ' ' + endNoun +
      (upstreamBudgeted.length === 1 ? '' : 's') + ' ' + (upstreamMarginals.length === 1 ? 'is' : 'are') +
      ' marginal upstream - ' + (tightest.name || tightest.ont) + ': headroom ' + tightest.result.headroomDb +
      ' dB against the ' + tightest.result.marginDb + ' dB margin, ' + tightest.result.classHeadroomDb +
      ' dB of budget left');
  }

  out.push('<h2>Checks</h2>');
  const planErrors = check.errors.concat(signalErrors);
  const planWarnings = check.warnings.concat(signalWarnings);
  if (!planErrors.length && !planWarnings.length) {
    out.push('<p class="muted">No errors and no warnings.</p>');
  } else {
    if (planErrors.length) {
      out.push('<ul class="err">' + planErrors.map(function (e) { return '<li>' + escapeHtml(e) + '</li>'; }).join('') + '</ul>');
    }
    if (planWarnings.length) {
      out.push('<ul class="warn">' + planWarnings.map(function (w) { return '<li>' + escapeHtml(w) + '</li>'; }).join('') + '</ul>');
    }
  }

  out.push('<h2>Cable to buy</h2>');
  if (bomError) {
    out.push('<p class="err">Cable to buy unavailable: ' + escapeHtml(bomError) + '</p>');
  } else if (!bom.byCable.length) {
    out.push('<p class="muted">This project has no spans, so there is no cable to buy.</p>');
  } else {
    out.push(tableHtml(['Cable', 'Fibres', 'Design m', 'Drums', 'Buy m', 'Spare m'], bom.byCable.map(function (row) {
      return [row.model, { text: String(row.fiberCount), cls: 'num' }, { text: metres(row.designM), cls: 'num' },
        { text: String(row.drums), cls: 'num' }, { text: metres(row.purchaseM), cls: 'num' },
        { text: metres(row.spareM), cls: 'num' }];
    })));
    out.push('<h3>Per span</h3>');
    // Metres only: drums are rounded once per cable model, on the table above, so a drum count printed
    // here would contradict it (two short runs of one cable would each claim a drum of their own).
    out.push(tableHtml(['Span', 'From', 'To', 'Cable', 'Route m', 'Design m'], bom.lines.map(function (line) {
      return [line.span, line.from, line.to, line.cable, { text: metres(line.routeM), cls: 'num' },
        { text: metres(line.designM), cls: 'num' }];
    })));
  }

  out.push('<h2>Splice schedule</h2>');
  if (!splice.points.length) {
    out.push('<p class="muted">No closure or splitter carries assigned strands yet.</p>');
  } else {
    for (const point of splice.points) {
      out.push('<h3>' + escapeHtml(point.name) + ' <span class="muted">(' + escapeHtml(point.type) +
        (point.ratio ? ' 1:' + point.ratio : '') + ', ' +
        point.spans.length + ' cable(s), ' + point.rows.length + ' strand(s))</span></h3>');
      out.push(tableHtml(['Span', 'Strand', 'Address', 'Colour', 'Joints / port'], point.rows.map(function (row) {
        // `label` is the cable-qualified tray address (`C02/T01-F06` on a bundled span); it equals
        // `address` on a single-cable span, so the sheet reads the same as before there.
        return [row.span, { text: String(row.strand), cls: 'num' }, row.label,
          // `colourLabel` carries the TIA-598 marking on a repeated position (13-24 a black tracer,
          // 25-36 a double one), so a 24-fibre tray does not print its first and thirteenth fibre as
          // two `blue`s. A row on the base twelve has no label and prints the base colour as before.
          { html: '<span class="swatch" style="background:' + escapeHtml(row.hex) + '"></span>' + escapeHtml(row.colourLabel || row.colour) },
          spliceTarget(row, point)];
      })));
    }
  }

  out.push('<footer>Generated by Glassforge ' + escapeHtml(engine.version) + ' on ' +
    new Date().toISOString().slice(0, 10) + '. A plan is only as good as the measured lengths it carries.</footer>');
  out.push('</body></html>');

  const html = out.join('\n');
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(html)
  });
  res.end(req.method === 'HEAD' ? undefined : html);
}

function withDerived(project, registry) {
  const check = engine.project.check(project, registry);
  return Object.assign({}, project, {
    derived: {
      summary: engine.project.summary(project, registry),
      stats: engine.network.stats(project, registry),
      errors: check.errors,
      warnings: check.warnings
    }
  });
}

function createServer(opts) {
  const o = opts || {};
  const ctx = {
    registry: o.registry || engine.createRegistry(o.partsDir),
    dataRoot: o.dataRoot || store.dataDir()
  };

  const server = http.createServer(function (req, res) {
    handle(req, res, ctx).catch(function (err) {
      const status = err && err.status ? err.status : 500;
      if (status >= 500) console.error('glassforge: ' + (err && err.stack ? err.stack : err));
      // A 413 leaves the caller mid-upload by definition: the body that was refused may still be
      // arriving. `readBody` keeps discarding it, and the `Connection: close` here tells the client
      // this connection is done - so the refusal is read rather than lost to a reset.
      fail(req, res, status, err && err.message ? err.message : 'internal error', undefined,
        status === 413 ? { Connection: 'close' } : undefined);
    });
  });

  server.registry = ctx.registry;
  server.dataRoot = ctx.dataRoot;
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8000);
  const host = process.env.HOST || '127.0.0.1';
  const server = createServer({});
  const health = server.registry.validate();
  if (!health.ok) {
    console.error('glassforge: the parts catalogue does not validate — fix these before serving:');
    for (const problem of health.problems) {
      console.error('  parts/' + (problem.kind || '?') + '/' + (problem.model || '?') + ': ' + (problem.errors || []).join('; '));
    }
    process.exitCode = 1;
  }
  server.listen(port, host, function () {
    const counts = server.registry.counts();
    console.log('glassforge ' + engine.version + ' on http://' + host + ':' + port +
      ' — ' + counts.total + ' parts (' + counts.byKind.cable + ' cables, ' + counts.byKind.splitter + ' splitters, ' +
      counts.byKind.olt + ' OLTs, ' + counts.byKind.ont + ' ONTs)');
  });
  const shutdown = function () { server.close(function () { process.exit(0); }); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createServer: createServer, handle: handle };
