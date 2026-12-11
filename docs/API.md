# HTTP API

Everything the UI does goes through these endpoints, so anything the UI can do can be scripted.
All responses are JSON unless noted. Errors are `{ "error": "..." }` with `400` (bad input), `404`
(unknown thing) or `405` (wrong method); a `500` means the server broke, not that your design is wrong.
A body over the limit is a **`413` naming the limit** — 2 MiB (`2097152` bytes) for a project write,
`/api/projects/:id/budget`, `/api/design/budget` or `/api/design/length`, and 25 MiB for the five
endpoints that carry a demand list or a street/duct graph: `/api/design/synthesise`, `/api/design/link`,
`/api/import/demand`, `/api/import/network` and `/api/import/kml`. It is answered with `Connection: close`
**once the body has finished arriving** — the server keeps reading the rest and throws it away, because a
refusal written while megabytes of the upload are still in flight closes the socket with data in its
receive buffer, and the kernel answers the remainder with RST: the caller then discards the 413 it was
just sent and reports `ECONNRESET`. Wait for the answer; do not half-close the request.

A `405` names the path and the methods it does answer, and carries them in `Allow` — `GET
/api/design/synthesise` is refused with `405 … it answers POST`, never `404`, because the endpoint
exists. `404` is for a path that is not an endpoint at all, and an action that is not one of a
project's (`/api/projects/:id/nope`) is one of those. `HEAD` follows `GET` — the same status and
headers with no body. `OPTIONS` is refused like any other method a path does not answer: a `405`
carrying the same `Allow` (`OPTIONS /api/health` answers `405` with `Allow: GET, HEAD`), and an
unknown path is still the `404` above, whatever method it is asked with. It is not a discovery
endpoint — there is no CORS preflight to serve, because the UI and the API are one origin — so the
probe that learns a path's method list is the `Allow` header on the `405`.

The server binds `127.0.0.1:8000` by default (`HOST`, `PORT`), and stores projects under `GF_DATA`
(default `data/`).

## Health

<!-- health:start -->
```
GET /api/health
→ { ok: true, name: "glassforge", version: "0.4.0",
    parts: { total: 369, byKind: { cable: 95, splitter: 33, olt: 63, ont: 50, transceiver: 62,
                                   closure: 31, connector: 30, splice: 5 } },
    projects: 0, uptimeS: 3 }
```
<!-- health:end -->

`version` is `package.json`'s. `parts.total` and `parts.byKind` are the catalogue on disk, so they
change whenever a part is added — and the block above is **generated, not hand-maintained**:
`node scripts/count-parts.js` writes it between the markers, and `--check` (in `npm test` and in CI)
fails when it disagrees with the catalogue. That is the same rule as README's count line, for the same
reason: a parts PR regenerated README's line and left this block at the previous total, over and over,
until a docs fire found it again. Never edit the numbers by hand; run the script.

`projects` and `uptimeS` belong to the running process, not to the catalogue, and are illustrative
only — a fresh server answers `projects: 0, uptimeS: 0`. To see the live body:

```
GF_DATA=/tmp/gf-port node server/index.js &
curl -s http://127.0.0.1:8000/api/health
```

## Parts

```
GET /api/parts                  → { counts, parts: { cable: [...], splitter: [...] } }
GET /api/parts?kind=splitter&q=1x8
GET /api/parts/:kind/:model     → one spec
```

`/api/parts` sends a **content-derived ETag** and honours `If-None-Match` (→ `304`) and
`Accept-Encoding: gzip`. The ETag is a hash of the body it just produced, so two consecutive identical
requests agree — an ETag that changes every request revalidates nothing. That is asserted in
`test/api-http.test.js`.

## Projects

```
GET    /api/projects               → { projects: [{ id, name, updatedAt, nodes, spans, onts }] }
POST   /api/projects { name, olt? }→ 201, the new project (`olt` is a model string, see below)
GET    /api/projects/:id           → project + derived { summary, stats, errors, warnings }
PUT    /api/projects/:id { ... }   → merge the body in, validate the whole project (400 + errors);
                                     `id`/`createdAt`/`updatedAt`/`version` are the server's,
                                     refused when a body value disagrees with the stored one
DELETE /api/projects/:id
POST   /api/projects/:id/ops       → apply one edit (below)
POST   /api/projects/:id/undo      → take back the last edit
```

`:id` is the project's **file name** without its `.json`, and that is the only rule: the store
addresses a project by the name of the file it lives in, so a plant a copy in the file manager saved
as `Barrio Norte.json` is `/api/projects/Barrio%20Norte`, and a two-letter name is a project too. The
id is percent-encoded in the URL, and every door that takes one opens the file the picker drew -
`/bom`, `/strands`, `/budget`, `/ops`, `/undo` and `/print/project/:id` alike.

A value that is not one file name is a `404 invalid project id "<id>"`: a control character, a
backslash, the characters Windows refuses (`< > : " | ? *`), a leading or trailing space or dot, a
reserved device name (`CON`, `PRN`, `AUX`, `NUL`, `COM1`...`LPT9`) and a name over 200 characters. A
`/` is a path separator once the path is decoded, so `%2F` is read as a path rather than as part of an
id; `#`, `%` and `+` are legal names and are the caller's to encode. A directory entry whose name
breaks the same rule is not listed by `GET /api/projects` - a row every endpoint would refuse is not
drawn - and a name that passes it with no file behind it is `404 no project with id "<id>"`.

`.` and `..` are the two names in that rule a URL cannot deliver. The store refuses both, but the URL
parser resolves a dot segment before routing, so `/api/projects/.` arrives as `/api/projects/` and
answers `404 no such endpoint: /api/projects/` - `..` arrives as `/api/`, and `Barrio%20Norte/.` as
`/api/projects/Barrio%20Norte/`. `%2E` and `%2E%2E` are resolved the same way; only a double-encoded
`%252E` survives, as the literal id `%2E`, which is an ordinary name. A dot segment is a URL to fix,
not a project to name - it is never answered `invalid project id ".."`, which is the store's sentence
for a caller of `readProject`, not the HTTP surface's - and `test/project-id-file-name.test.js` drives
both answers.

Measured on the real server with `Barrio Norte.json` and `ab.json` on disk:

```
$ curl -s http://127.0.0.1:8000/api/projects | head -c 130
{"projects":[{"id":"ab","name":"Short name","updatedAt":"2026-12-08T00:00:00.000Z","nodes":3,"spans":2,"onts":1},{"id":"Barrio Nor
$ curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8000/api/projects/Barrio%20Norte
200
$ curl -s http://127.0.0.1:8000/api/projects/a%5Cb
{"error":"invalid project id \"a\\b\""}
$ curl -s http://127.0.0.1:8000/api/projects/CON
{"error":"invalid project id \"CON\""}
$ curl -s http://127.0.0.1:8000/api/projects/missing-one
{"error":"no project with id \"missing-one\""}
```

A create reads `name` and `olt` only - it builds the project itself - so a body that also carries
`nodes`, `spans`, `plant`, `history`, `id`, `version`, `createdAt`, `updatedAt` or `derived` is refused
with `400` naming those keys. `plant` is the same two lists under the name the design path uses:
`POST /api/design/synthesise` returns one and `replacePlant` takes one, so a caller who designs and
then creates the project holds exactly this object. A `201` for a plant the create dropped read as a
project that is saved and is empty; send the plant to `PUT /api/projects/:id` as `nodes` and
`spans` (the whole project is validated) or one edit at a time to `/ops`.

`olt` is the **model string** itself, not the `{ "model": ... }` object every other door names a
part with: a design's `olt` (and its active `headEnd`) and an `/ops` node all take `{ "model": ... }`,
and a create is the one field written the other way - `{"name":"Site A","olt":"gpon-b-plus-8"}`. A caller
who follows the habit is refused by the shape rather than by the catalogue - `the create field "olt" is
the model string itself - the id of the part to plant as the root - and this body carries an object with
model "gpon-b-plus-8". Send "olt": "gpon-b-plus-8" beside "name"; the { "model": ... } shape is how a
design and an /ops node name a part, not how a create reads it.` The lookup used to read the object as a
key and answer `no olt part with model "[object Object]"`, a value nobody typed, and a list was
stringified into a real model name. A present empty or blank string is refused too, because a `201`
with nothing planted surfaces on the next budget as `exactly one olt or headend node is required, found
0`: omit `olt`, or send `null`, for a project with no root yet. `test/api-create-olt-shape.test.js`
drives the object, the list, the number, the empty string and the working string.

`name` is the project's title: the string `GET /api/projects` draws and the printed plan heads its page
with. A create may omit it, and an empty string is read as an untouched field - both answer `201` with
`"name":"Untitled project"`. A present name that is not a string is refused by shape (`the project name
must be a string, got an object`), and one made only of spaces is refused by value: it is a string, and
every surface reads it as empty - the picker draws a row with no text and the printed plan titles itself
from the raw name.

```
$ curl -s -X POST http://127.0.0.1:8000/api/projects -d '{"name":"   "}'
{"error":"the project name is \"   \", which has no non-space character - a name is what the project list and the printed plan show, so a project saved with it is a row with no text and a page titled \"    - plan\". Send a name with at least one non-space character, or omit the field"}
```

The same value is refused by the other two doors that write a saved project's name: `PUT {"name":"  "}`
answers `400 the design does not validate` with that sentence in `errors` (`network.validate` runs the
rule at the merge), and an `/ops` `rename` answers the sentence directly. `rename` reads the empty string
as no name (`400 rename needs a name`) rather than defaulting it the way the create does. A **node's**
`name` is a label on the drawing and keeps the looser rule - a demand list's label column may be spaces.

The two values that paragraph leaves out are `null` and `""`, because a create reads both as an
untouched field (it defaults them) and `rename` refuses both. A **merge stores the value it is sent**,
so neither is "absent" at `PUT`: `{"name":null}` and `{"name":""}` are refused by name before the
merge (`engine/project.js`'s `mergeNameProblem`), the empty string with the same "has no non-space
character" sentence the other doors use. The picker draws `project.name` with no fallback to the id
(`web/app.js`), so a stored `null` or `""` was a row with no text:

```
$ curl -s -X PUT http://127.0.0.1:8000/api/projects/ab -d '{"name":null}'
{"error":"the project name must be a string, got null - the PUT merge stores the value it is sent, and a stored null is a project the picker draws as a row with no text; send a name, or omit the field to keep the one the project has"}
```

Omit `name` to keep the stored one - that is the ordinary merge, and it still answers 200.

A key outside that list stays ignored (`notes`, a client's own bookkeeping) - unless it is a
**near miss** of one of the two fields the create reads. `nmae`, `Name` and `oltt` are one keystroke
from `name` and `olt`, and a project built from one is a project the caller cannot see or correct on
the next `GET`, so such a key is refused by name rather than dropped - the same matcher the budget,
length, design and link options use (`engine/design-fields.js`'s `suggestField`):

```
$ curl -s -X POST http://127.0.0.1:8000/api/projects -d '{"nmae":"Barrio Norte"}'
{"error":"POST /api/projects does not read the field \"nmae\" - did you mean \"name\"? A create reads \"name\" (and \"olt\", which plants the root node) and stores nothing else, so the \"nmae\" in this body would be dropped: a project created from a typo is one the caller cannot see or correct on the next GET."}
```

`{"name":"Barrio Norte","notes":"phase 1"}` still answers `201`: a key that suggests nothing is
bookkeeping, not a typo.

A `PUT` is a **merge**, not a replace: the body is merged key by key into the saved project, the result
is validated as a whole, and only then written, so `PUT {"name":"beta"}` renames the project and keeps
its plant, and a key the body omits keeps its stored value. The one key that merge would store and
nothing would apply is `plant` — the word this API uses for a plant, and the word the create above
sends the caller here with — so it is refused by name before the merge, in its `Plant` and `plants`
spellings too:

```
$ curl -s -X PUT http://127.0.0.1:8000/api/projects/ab \
    -d '{"plant":{"nodes":[{"id":"olt","type":"olt","model":"gpon-c-plus-8"}],"spans":[]}}'
{"error":"this body carries a whole plant under \"plant\", and the write reads \"nodes\" and \"spans\" - a \"plant\" key is stored as a field nothing reads, so the plant in this request would be saved beside the one already on the project and never applied, and the PUT would answer 200 for a plant it did not save. Send { \"nodes\": [...], \"spans\": [...] } instead"}
```

That refusal is the `200` beside a plant that did not change, caught before it happens; `nodes` and
`spans` are the same plant sent the way the write reads it, and answer `200` with the derived summary.

A key that is a **near miss** of one of the two fields the merge reads — `name` and `history` — is
refused by name before anything is written, not merged. The merge writes every key the body carries, so
`{"nmae":"Site A"}` was stored as a field nothing applies and the `PUT` answered `200` for a rename
that did not happen: the create door's defect (gh#755) one door over, on a project the caller already
has, where a name that did not change is harder to notice (gh#761). `engine/project.js`'s
`mergeFieldProblem` is the same `suggestField` matcher the create, the budget, the cable calculation and
the BOM use, and it is asked before the merge:

```
$ curl -s -X PUT http://127.0.0.1:8000/api/projects/ab -d '{"nmae":"Site A"}'
{"error":"the PUT merge does not read the field \"nmae\" - did you mean \"name\"? A merge writes every key in the body into the project file, so a near miss is stored as a field nothing applies and the PUT answers 200 for an edit that did not happen. The fields this write reads are \"name\" and \"history\", beside \"nodes\" and \"spans\" (the plant) and \"derived\", which GET returns and a round trip carries back - send the spelling it meant."}
```

`Name` and `histor` are the same refusal. The list is deliberately two fields: `notes` is one
substitution from `nodes`, so matching the plant fields would refuse a bookkeeping key the API promises
to keep, and a `derived` that `GET` returns still round-trips. Beside the four stamped fields below,
everything else a `PUT` carries — a rename spelled right, a note — is merged.

The four fields the **server stamps** are the exception, because none of them is a setting: `id` is the
file name and the URL that reads the project, `createdAt` and `version` are written by `createProject`
and carried forward unchanged by every later write (`apply`, `undo`, `replacePlant`), and `updatedAt`
is overwritten by the write that stores the project. A body value that **disagrees** with the stored
one is a `400` naming the field, quoting what the body sent beside what the project holds
(`engine/project.js`'s `stampedFieldProblem`, asked before the merge); a value **equal** to the stored
one is the GET-modify-PUT round trip — `GET` returns all four, so the round trip carries them back —
and is accepted. The comparison is strict, so `{"version":"1"}` is a disagreement with the number
`1`. Both were previously `200`s: `createdAt` and `version` were stored and carried forward for good,
`id` and `updatedAt` were silently dropped — the "a field nothing applies" answer the three guards
above exist to refuse (gh#1107).

```
$ curl -s -X PUT http://127.0.0.1:8000/api/projects/ab -d '{"createdAt":"1999-01-01T00:00:00.000Z"}'
{"error":"the PUT merge does not read \"createdAt\": the creation time is stamped when the project is first saved and every write carries the stored one forward, so a body value would record a creation time that never happened, permanently. This body sends \"1999-01-01T00:00:00.000Z\" and the stored project holds \"2026-12-10T16:26:34.862Z\" - send the stored value back (the GET-modify-PUT round trip), or omit \"createdAt\" to keep it."}
$ curl -s -X PUT http://127.0.0.1:8000/api/projects/ab -d '{"version":"1"}'
{"error":"the PUT merge does not read \"version\": the schema marker is assigned by the server and every write carries the stored one forward, so a value no reader can compare would outlive the request. This body sends \"1\" and the stored project holds 1 - send the stored value back (the GET-modify-PUT round trip), or omit \"version\" to keep it."}
```

Sending the whole `GET` body back is that round trip and answers `200` with the stamps intact;
`{"name":"beta"}` beside them renames and keeps them.

A project file that does not hold a project — `null` from an interrupted save, or a JSON array from a
tool that exported a list — is a `404` naming the file and what it holds, never a `500`:

```
the project file "x.json" does not hold a project - a project is a JSON object with an id, nodes and
spans, and this file holds an array
```

A project file is user work, so the answer is the sentence a person can act on: the detail, `/bom`,
`/ops` and `/print/project/:id` all carry it, `GET /api/projects` lists the file as
`(unreadable) <id>.json` with that sentence instead of a project row with no name, and
`DELETE /api/projects/:id` still removes it — deleting the file is one of the two ways to fix it.

Operations for `/ops`:

```json
{ "op": "add-node",    "node": { "type": "closure", "model": "nap-8", "lat": 51.5, "lon": -0.1 } }
{ "op": "add-span",    "span": { "from": "n1", "to": "n2", "cable": "g652d-loose-12", "lengthM": 240 } }
{ "op": "update-node", "id": "n2", "patch": { "name": "NAP 12" } }
{ "op": "move-node",   "id": "n2", "lat": 51.5001, "lon": -0.0999 }
{ "op": "remove-node", "id": "n2" }
{ "op": "remove-span", "id": "s1" }
{ "op": "rename",      "name": "Barrio Norte phase 2" }
```

A refused operation returns `400` with the reason and leaves the saved project untouched.

A node is placed at `lat` **and** `lon`, or at neither: `null` on both is the legitimate "not placed on a
map yet" state, and half a pair would be drawn at the centre of the canvas rather than where the node is.
The edit enforces the pair where the value is still visible, so each of these is a `400` on the edit
itself, not an error surfaced by the next `GET`:

- `lng` is refused by name rather than dropped: `node.lng is not a field this model reads - did you mean
  "lon"?` A node is placed at `lat` and `lon`; a longitude under the key most map libraries use was
  stored as a node with no longitude and answered `200`.
- one axis without the other — `add-node` with `lat` alone or `lon` alone, and an `update-node` or
  `move-node` that sets one axis of a node it already holds. The sentence names the node when there is
  one: `node "n5" is placed with a latitude and no longitude - lat and lon are one placement (null on
  both means "not on a map yet"), so a node is placed at both or neither, and half a pair is drawn at
  the centre of the canvas`. An `add-node` carrying half a pair has no node to name yet and answers the
  same sentence under the subject `node` alone — `node is placed with a longitude and no latitude - …`
  (gh#687: the clause used to open `move-node is placed …`, an operation that stands nowhere).
  `{ "lat": null, "lon": null }` is still how a node is taken off the map.
- a coordinate that is not a number in range: `lat: "51.5"` → `node.lat must be a number between -90 and
  90, got "51.5"`; `lat: 91` → `... got 91`. `move-node` applies the same rule to both axes (`move-node.lat
  must be a number between -90 and 90, got 999`).
- `PUT` and a hand-edited file reach the same rule through `network.validate`, so a project stored with
  `lat` and `lon: null` is refused with the "a node is at both or neither" sentence; `null` on both is
  not a coordinate error.

A node's or a span's **field** is held to the same rule: a key that is a near miss of one the model
reads is refused by name, with the fields the entry does carry listed at the end of the sentence, as
`/ops` already did for its own copy of the key:

```
$ curl -s -X PUT http://127.0.0.1:8000/api/projects/<id> -H 'Content-Type: application/json' \
    -d '{"name":"probe","nodes":[{"id":"o1","type":"olt","model":"gpon-b-plus-8","lat":51.5,"lon":-0.1},{"id":"n1","type":"closure","model":"nap-8","lat":51.5005,"lon":-0.0998}],"spans":[{"id":"s1","from":"o1","to":"n1","cable":"g652d-loose-12","lengthM":240,"bundle":3}]}'
HTTP 400
{"error":"the design does not validate","errors":["span \"s1\" carries a field \"bundle\" this model does not read - did you mean \"bundles\"? A field the engine ignores is a setting that never arrives, so it is refused rather than stored; a span carries id, from, to, cable, lengthM, strands, splices, closures, bundles, dropReserveM, purpose, route, feedsOnts, feedsSplitters."]}
```

Before gh#667 the two write doors disagreed: `/ops` answered `400` for `bundle` and `PUT` stored it,
and `/bom` bought one cable of the three the caller asked for. Only a near miss is refused — `siteNote`
suggests nothing, so a project file keeps it.

`fibers` is the near miss the catalogue itself teaches, because every cable publishes `fiberCount` and
`fibersPerTube`: a span carrying `fibers: [1, 2]` — or `fibres`, or `cableModel` for `cable` — is
refused with `did you mean "strands"?` / `did you mean "cable"?` on both doors instead of being stored
and read by nothing (a `PUT` stored it, so the strand ledger read `0 of 4 used` with two strands
assigned). The synonym is consulted after the exact match and only when the field it names is in the
list being checked, so a budget design, whose fields include no `strands`, still ignores `fibres`, and
singular `fiber`/`fibre` still passes as a caller's own key (gh#678).

`summary.capacity` carries the OLT's limits (`ports`, `maxSplitRatio`, `splitterCascade`,
`theoreticalMaxOnts`, `ponPorts`) and, per splitter site, `splitterPorts: [{ node, name, model,
ratio, portsUsed, overbooked }]` — the ratio is the cassette's output count and `portsUsed` is the
fibres leaving that site: one per ONT below the splitter, one per downstream splitter (whose own
ports are counted at its own site). Counting cables instead of fibres read eight customers sharing
one distribution cable as one port used. `ponPorts` is the fibres the plant needs out of the OLT
itself — one per splitter site and one per customer fed straight from the OLT, a cascade riding its
parent's port and a customer behind a splitter or an enclosure not a port of its own. An overbooked
site, a `ponPorts` overrun and a closure that fans more customers than its feeder carries all appear in
`capacity.problems`, which is what turns a `PUT` into a `400`: nine splitter sites on an eight-port
`gpon-c-plus-8` answer `the plant needs 9 PON port(s) - 9 splitter sites, one fibre each - but
gpon-c-plus-8 has 8: ...` (gh#636), nine ONTs each on its own span from the OLT the same sentence with
`9 customers fed straight from the OLT` (gh#1087), and a `nap-16` with sixteen drops behind a 12-fibre
feeder and no splitter on the path answers `closure "NAP 1" (nap) fans 16 customers onto a 12-fibre
feeder (g652d-loose-12) with no splitter on the path: 16 drops need 16 fibres from the OLT and the
cable carries 12, ...` (gh#1102). A box fed by a cable that carries its drops - sixteen drops on a
24-fibre feeder, twelve on twelve - is a chassis question, not a plant that cannot be built, and
validates clean. A downstream box does not hide its drops from the feeder above it: those twelve drops
behind a second box still need twelve fibres in every cable on the chain, so the same pair on a
4-fibre spine is refused and names the box above (`closure "Box A" ... fans 12 customers onto a
4-fibre feeder`) even though that box holds no drop of its own (gh#1138).

## Auto-design

```
POST /api/design/synthesise
  { demand, headEnd: { lat, lon, name? }, technology?, routeFactor?, marginDb?,
    network?, maxSnapM?, joinToleranceM?, ladder?, overlengthPct?, kmeansIterations?,
    pon?: { ratios, olt, ont, maxDropM },
    active?: { headEndOptic, cpeOptic, optics: [{ headEndOptic, cpeOptic }] },
    costs?, includeAllPlants?, applyToProject? }
  → { ok, demand, headEnd, objective, routeMethod, technology, best, candidates, plant, runs,
      rationale, notes, applied? }

POST /api/import/network
  body: KML text, a KMZ buffer, or { edges: [{ coords }] }
  → { stats: { nodes, edges, duplicates, lengthM, lengthKm }, edges: [{ id, lengthM, coords }] }

POST /api/import/demand
  { demand: "label,lat,lon\n..." }            (or an array of rows)
  → { points, rejected, duplicates, droppedDuplicates, meta, bbox }
```

`stats.duplicates` counts edge additions that were the same drawing as an edge already in the graph and
were merged into it — a road drawn whole plus the halves, or one KMZ exported twice — so a caller
comparing what it sent with the graph it got back can see where a segment went. A normal import answers
`duplicates: 0`; the field is always present. Nothing is lost silently: the same road drawn whole plus
its two halves answers `edges: 2, duplicates: 2`.

`demand` is CSV text or an array of `{ label?, address?, lat, lon }`. Rows without coordinates are
refused by row number — geocoding is off by default — and the answer carries that parse's summary
beside the design: `demand` is `{ points, rejected, duplicates, droppedDuplicates, meta, bbox }`, where
`points` is the **count** of usable points the design was built from (a number, not the point array
`POST /api/import/demand` returns), with every refused row as `{ row, reason, text }` and `row` the
1-based line of the input, header included. `duplicates` is how many points were folded into an earlier
one at the same coordinate, and `droppedDuplicates` names each of them rather than only counting them:
`{ row, label, address, lat, lon, keptRow, keptLabel }`, where `row`/`keptRow` are input lines (the
header's own line, which is 1 unless an Excel `sep=<char>` directive sits above it) and
`label`/`keptLabel` are the dropped point and the one it was folded into — a count is not a
name. Both shapes come back from `POST /api/import/demand` too, with `points` as the array of point rows.
A file whose lines 3 and 4 are missing a cell still answers a design for the one point that parsed
(`demand.points: 1`) with both refusals named; one where nothing parsed is a `400 no usable demand
points: 2 row(s) rejected (latitude or longitude is empty)`, never an empty plant. `headEnd` is the site
the request named, echoed unchanged.

An Excel export may open with a `sep=<char>` line — the list separator its locale wrote the file
with, `sep=;` where the reader otherwise expects a comma. It is metadata for the reader, not a row:
the importer takes it as the delimiter and drops it, then counts rows by **file line**, so in such a
file the header is line 2 and the first data row line 3, and a refusal still names the line a planner
scrolls to (`row: 4` for the second data row). Only the four separators a spreadsheet writes (`,`,
`;`, `|` and a tab) are directives, and a line that merely begins like one (`sep=;extra`) is still the
header it appears to be, refused by the columns it names; a directive with nothing below it is a
`400` saying the directive names the separator, not the columns. `meta.delimiter` is the
separator the file declared or the header named (`"tab"` for a tab), `meta.header` the header's
columns, and `meta.assumedHeader` is true only when the first line names no coordinate column and
reads as data, in which case the columns are assumed to be `label, lat, lon`.

`bbox` is the smallest box covering the points. Its longitude side crosses the antimeridian when the
points straddle 180 deg: **`minLon > maxLon` means the box runs east from `minLon`, through 180, to
`maxLon`**, so its width is `lonDelta(minLon, maxLon)` and membership is
`lonDelta(minLon, lon) <= lonDelta(minLon, maxLon)` rather than a raw `min <= lon <= max`. Two houses at
179.9 and -179.9 are a 0.2 deg box, not a 359.8 deg one; a box that does not cross keeps
`minLon <= maxLon` exactly as before. No endpoint returns a centre: `engine.demand.prepare` computes
one, but it is not on the wire, so a caller that wants it averages `points` from
`POST /api/import/demand` itself.
`network` switches the router from the straight-line factor to a street/duct graph;
`/api/import/network` builds that graph and hands it back so the caller can preview it (and send it as
`network` unchanged). `applyToProject` replaces the project's plant in one operation (one undo step)
*after* validating it; without it, the design is returned and nothing is written. Candidates that fail
are returned with `feasible: false` and their reasons, never dropped. A candidate carries a `plant`
only when it won, or when `includeAllPlants` is `true`: a request that answers **nine** candidates (the
defaults) carries one `plant` between them, and nine with the flag. It is a boolean, so absent or `null`
means the winner alone, and a value of another type - the string `"false"` included - is a `400` naming
the flag rather than a truthy setting; the top-level `plant` is the winner either way. `best` is the
winner's label, settings, metrics, `feasible` and `warnings` - not its plant - so a script that wants the
plant a losing candidate would have built sets the flag; the design tests use it for exactly that.
Every candidate carries `budgets`, one row per ONT (`{ ont, name, verdict, marginalReason, headroomDb,
rxPowerDbm, launchWindowPad, upstreamVerdict, upstreamRxPowerDbm, error }`) and its own `warnings` (the
array the winner's copy is taken from), and `metrics.marginalOnts` counts the ONTs that pass only
marginally; the chosen design's `warnings` names the tightest one once for the whole plant. Both
directions are budgeted: `verdict` is downstream (OLT → ONT, 1490 nm), the `upstream*` columns are the
ONT into the OLT at 1310 nm, and `metrics.upstreamFailOnts` counts the rows that fail there — reported
in the winner's `warnings`, but it does not move `feasible`, which is still the downstream verdict —
see [AUTO-DESIGN.md](AUTO-DESIGN.md#reading-a-result).
With `costs`, `objective` is `cost` and every candidate's `metrics.cost` prices the drums the BOM buys
(`purchaseM`) plus the priced splices, closures and splitters, with the terms in
`metrics.costBreakdown: { cable, splices, closures, splitters, total }`; without `costs`, both are
`null`.

`costs` is a price list, and a term it leaves unsaid is **refused by name**, never charged as zero:
`cablePerM` has to name every cable model the design builds with, and `splice`, `closure` and
`splitter` have to be present whenever a candidate builds that term. A demand priced on one cable model
is a `400` naming the models it is missing:

```
$ curl -s -X POST http://127.0.0.1:8000/api/design/synthesise -H 'Content-Type: application/json' \
    -d '{"demand":"label,lat,lon\nCasa 1,51.5000,-0.1000\nCasa 2,51.5005,-0.0998",
         "headEnd":{"lat":51.4985,"lon":-0.1004}, "costs":{"cablePerM":{"g652d-loose-12":2}}}'
HTTP 400
{"error":"costs.cablePerM has no price for g657a2-drop-1, g657a2-drop-2 - a money objective that treats an unpriced cable as free ranks the wrong design; price every cable the design builds with, or omit costs to rank by fibre-metres"}
```

With every cable priced but no labour terms, the refusal names `costs.closure, costs.splice and
costs.splitter are not priced, and a design here builds them - a money objective that charges an
unsaid term as 0 quotes a total short of what the design costs, so price the term or write 0 to say it
costs nothing; omit costs to rank by fibre-metres`. `0` is a figure the ranking can use — it says the
term is free — and a term a candidate never builds needs no price at all, so an `active` request on a
model with no `splitter` entry answers `200` while the same body with `"technology":"pon"` is the
`costs.splitter is not priced` refusal. See [AUTO-DESIGN.md](AUTO-DESIGN.md#why-fibre-metres-not-metres).

Before a price is read, the block itself is guarded: a key that is not one of `cablePerM`, `splice`,
`closure` and `splitter` and names one of them is a `400` naming the key that arrived and the one it
meant, never the unpriced-term refusal above:

```
$ curl -s -X POST http://127.0.0.1:8000/api/design/synthesise -H 'Content-Type: application/json' \
    -d '{"demand":"label,lat,lon\nCasa 1,51.5000,-0.1000\nCasa 2,51.5005,-0.0998",
         "headEnd":{"lat":51.4985,"lon":-0.1004}, "costs":{"cablePerM":{"g652d-loose-12":2},"spliter":40}}'
HTTP 400
{"error":"the costs block does not read the price \"spliter\" - did you mean \"splitter\"? A price the money objective does not read is a term it charges as zero or refuses as unpriced, so a total it ranks on is short by a figure the caller did state - and a term this design does not build today would be lost in silence the day one does. Fields it reads: cablePerM, splice, closure, splitter"}
```

A key that is not a near miss — a caller's own bookkeeping entry — still passes with a `200`, because a
price list a caller cannot annotate is not a price list. The guard runs before the missing-cable and
missing-term refusals, so the typo is named even when the rest of the price list is also incomplete.

`ladder` and `overlengthPct` are the two knobs that change what is bought rather than where it goes: the
ladder is the cable list every span is chosen from, and `overlengthPct` (default 3) is the BOM slack quoted
on every route. A present-but-unreadable value is a `400`, never a default, because either one silently
reshapes the whole plan: the same eight-house estate quotes 707.3 m of design length at the default and
755.4 m at `{"overlengthPct":10}` (707.3 / 1.03 x 1.10 = 755.4), while `{"overlengthPct":"ten"}` is
`the design reads "overlengthPct" as a percentage of design length and got "ten" (a string)` and
`{"ladder":["nope"]}` names the cable models the catalogue has.

Supplying no `ladder` — or `[]` — is the documented way to ask for the default (`omit it (or pass []) for
the default`, the ladder refusal's own sentence), and the answer names the ladder it bought from rather
than leaving the substitution silent: `notes` carries `No cable ladder supplied: spans are bought from
the default cable ladder g652d-loose-144, g652d-loose-96, g652d-loose-48, g652d-loose-24,
g652d-loose-12, g657a2-drop-2, g657a2-drop-1.` A ladder the caller named gets no such note: the
sentence exists so a BOM bought on the default can be told from one bought on the caller's list.

A ladder that stops below a span's fibre count is a purchase shape, not a silent one: the span is
built as `bundles` parallel cables, and the design says so once per plant, naming the widest such span
and the rung to add — `21 spans carry more strands than the cable ladder's largest cable,
g652d-loose-144 (144 fibres), so they are bought as parallel cables - the widest, s-root-d1, carries
216 strands as 2 x g652d-loose-144; supply a rung of at least 216 fibres in `ladder` to pull it as one
cable`. Every candidate carries that sentence in its own `warnings`; a candidate that lost while
buying parallel cables also appears in `notes` (`<label>: <sentence>`), because `best.warnings` holds
the winner's only. Supplying the rung removes the bundle and the sentence together.

`pon.maxDropM` (default 500, metres) is the longest run from a splitter site to a house, and it is
enforced twice: the clusterer groups houses within it as the crow flies, and when `network` is supplied
the built tree is measured too - the distribution legs plus the house's own drop spur - so a house the
streets put further out refuses the candidate by name (`1 drop(s) are further than pon.maxDropM 500 m
along the street: "E" (d2) 821.9 m from its splitter site - the limit follows the route when a network
is supplied`). Without a graph the straight-line distance the clusterer measured *is* the length the
design quotes, so a cluster inside the limit is not re-judged. A candidate refused this way carries
`feasible: false` and the sentence in `reasons`; when no candidate meets the limit the run is `ok: false`,
and where a tighter ratio does meet it that candidate wins instead (gh#810).

`kmeansIterations` (default 8, a whole number ≥ 1) is the number of Lloyd passes the PON clusterer runs
after the merge has decided how many splitter sites the demand needs. The count comes from the merge
(see [AUTO-DESIGN.md](AUTO-DESIGN.md#pon)), so extra passes move each site inside its cluster rather than
adding or removing sites. It still changes the plant, not a label: on the thirteen-house L the design
tests use, one pass leaves the 1:8 candidate on 15,204 fibre-metres and eight passes reach 13,555 on the
same two sites. Zero or fewer is refused because the assignment never runs: the candidate
would carry no ONT and win the ranking on 0 fibre-metres (`... and the candidate is a plant with no ONT,
ranked feasible on 0 fibre-metres`). A fraction is refused too - the loop runs `iteration < maxIterations`,
so 1.5 would mean two passes nobody chose - and `"3"`, `null`, `true` are refused by name rather than
defaulted, like every other present-but-unreadable option. See
[AUTO-DESIGN.md](AUTO-DESIGN.md#pon).

`pon` and `active` are blocks of named options, and a block of another shape is a `400` rather than a
substitution. The blocks are merged into the defaults, so a value the design cannot read used to be
*replaced* and the search then ran on options nobody named: `{"pon":"gpon"}` answers `the design reads
"pon" as an object of ratios, olt, ont, maxDropM and got "gpon"`, and `{"pon":{"ratios":"16"}}` is refused
rather than iterated by character - a string is iterated, so `"16"` would try 1:1 and 1:6 and then answer
"no candidate topology could be built", the estate blamed for a missing pair of brackets. A near-miss key
inside a block is refused the same way (`{"pon":{"ratio":[8]}}` names `ratios`). The mirror case - the
option spelled correctly one level too high - is refused rather than run at the default: a top-level key
that is exactly (case-insensitively) a field of a block (`ratios`, `olt`, `ont`, `maxDropM` of `pon`;
`headEndOptic`, `cpeOptic`, `optics` of `active`) is a `400` naming the block, quoting the value it
carried and listing the block's fields. `{"pon":{"ratios":[16]}}` searches one ratio; the same key at
the top level used to search all three, so the plan that came back was built on settings nobody sent
and nothing in it said so, which is why `{"ratios":[16]}` now answers `the design reads "ratios" inside
its "pon" block, and this body carries the same key at the top level (an array), where the design reads
nothing: send "pon": { "ratios": ... } beside the other top-level options. A correctly spelled option
one level high is not a setting - the default runs, the answer looks complete, and nothing in it says the
value the caller sent was dropped - so it is refused rather than skipped. The "pon" block reads ratios,
olt, ont, maxDropM.` (gh#749) A case slip is quoted back as well (`"MaxDropM" at the top level`), and a
key the design does read at the top level is not touched. `active.optics` is a list
of `{ headEndOptic, cpeOptic }` pairs, and an end may be named once for the whole block instead:
`{"technology":"active","active":{"headEndOptic":"sfp-1g-lx-10km","optics":[{"cpeOptic":"sfp-1g-lx-10km"}]}}`
builds the 1G plant (541.4 m). An entry that names an end nowhere is refused, because that end used to be
filled from the default and the ONTs then failed as "the optics run at different rates". Only the block
the chosen `technology` reads is validated: a `pon` block beside `technology: "active"` is not a setting,
and it is neither read nor refused.
See [AUTO-DESIGN.md](AUTO-DESIGN.md).

## Site-to-site links

```
POST /api/design/link
  { sites: { a: { name?, lat, lon }, b: { name?, lat, lon } },   (or a?/b?, or from?/to?)
    optics: { a: transceiver model, b: transceiver model },       (or opticA?/opticB?, or optic?)
    network?: KML text | [polylines] | { edges: [{ coords }] },
    protection?: "diverse" (default) | "single",
    direction?: "down" (default) | "up",
    thirdParty?: [{ provider, lengthM, lossDb, leg?: "a"|"b"|"both", cost?, reference? }],
    connectorModel?, spliceModel?, allowanceDb?, marginDb?, txDbm?,
    fibres?, cable?, ladder?, connectors?, splices?, splicesPerJoint?, closure?,
    overlengthPct?, routeFactor?, splitters? (read only to be refused), maxSnapM?, joinToleranceM? }
  → { ok, mode: "link", technology, routeMethod, network, sites, protection, legs, paths, runs,
      diversity, thirdParty, bom, verdict, upstreamVerdict, reasons, warnings, notes }
```

`sites` and `optics` are the shape a caller should send, and each has shorthands the engine reads, so a
body written the other way is not refused for its wrapper: the two sites may be top-level `a`/`b` or
`from`/`to`, and the optics may be `opticA`/`opticB` or one model for both ends as `optic`. They are
alternatives, and the precedence is fixed in `engine/link.js`: a present `sites` is used whole
(`o.sites || { a: o.a || o.from, b: o.b || o.to }`), so a body carrying both `sites` and `from`/`to`
designs the `sites` pair, and each end comes from `optics.a`, then `opticA`, then the shared `optic`
(`endOptic`). Measured on a 1 Gb/s circuit, `{"optics":{"a":"sfp-1g-lx-10km","b":"sfp-1g-lx-10km"},
"opticA":"sfp-plus-10g-lr-10km"}` answers `ok` - the pair in `optics` wins - while
`{"optic":"sfp-1g-lx-10km","opticA":"sfp-plus-10g-lr-10km"}` with no `optics` refuses with `the optics
run at different rates (10000 and 1000 Mb/s) - they cannot form a link`, because `opticA` named site A
and the shared `optic` named site B. All five site spellings and all four optic spellings are on
`LINK_OPTION_FIELDS`, so a near miss of one is the 400 below (`"opticsA" … did you mean "opticA"?`,
`"site" … did you mean "sites"?`) rather than a key the link never reads - and that 400 prints them:
`Fields it reads: sites, a, from, b, to, optics, optic, opticA, opticB, fibres, …`.

A body that names no optic at all is refused, and the sentence names the three ways to name one:
`a link needs an optic at each end, and this body named none - send "optics": { "a": "<model>", "b":
"<model>" }, or one model for both ends as "optic": "<model>" (or "opticA" and "opticB" to name the
ends separately). A circuit is budgeted on its optics: reach, loss budget and the overload point are
theirs, so an engine-chosen pair would answer for a circuit the caller did not ask for.`

The options are read through a fixed list, and a **near miss is a 400 naming the field**. A key the
link does not read is not a setting it rejected - it is not a key at all, so the default ran and the
answer looked complete: on the grid in `test/link-design.test.js` (1164.22 m of leg) `{"overlengthpct":10}`
answered `designM` 1199.15 - the 3% default, **81.49 m of cable short** against the 1280.64 the caller's
10% buys - and `{"marignDb":10}` budgeted both legs at the 3 dB reserve, where 10 dB turns their 10.39
and 10.37 dB of headroom from `ok` into `marginal`. The rule is the budgets' rule (`LINK_OPTION_FIELDS`
in `engine/link.js`: case, singular/plural, a prefix, one letter wrong, a swapped pair) so a caller's
`name` and `notes` still pass; it names the option it read and the one that was meant.

`splitters` is the one option on that list the link **reads only to refuse**. A circuit is two optics
and fibre, and a splitter is a PON element, so a design carrying one is a contradiction, not a setting.
It is on `LINK_OPTION_FIELDS` so that a singular `splitter` is a near miss of it and named as one, and a
`splitters` key with content is a `400` - `{"splitters":[{"model":"plc-1x8-sca"}]}` answers `the link
design reads "splitters" and refuses it: a link is two optics and fibre, and a splitter is a PON
element, so this design puts 1 splitter (plc-1x8-sca) on a circuit that cannot be built. … Drop the key,
or budget the PON with POST /api/design/budget, which charges a splitter.` An absent key, `null` or `[]`
is "no splitter" and still designs. Measured on `main` at `5443234`, the same request answered `200`,
`ok: true`, with leg `odnLossDb` 1.067 dB and no splitter in the BOM: the 10.50 dB part was in neither
the loss nor the bill, which is why the key is refused now rather than dropped.

`overlengthPct` and `routeFactor` change what is bought and how it is measured rather than where the
cable runs. `overlengthPct` is the BOM slack over the routed legs: the default 3% on the grid in
`test/link-design.test.js` quotes `designM` 1199.15 over 1164.22 m of leg, and `{"overlengthPct":10}`
quotes 1280.64. `routeFactor` is the factor a circuit with **no** `network` is measured at, since there
is nothing to route along: two sites 415.3 m apart (0.006 deg of longitude at 51.5) are `cableM` 498.39 at
the default 1.2 and 830.65 at `2`, with `routeMethod` reading `straight-line x1.2` and
`straight-line x2`, and `notes` saying `No duct/street network supplied: lengths are straight-line x2
and no protected leg can be drawn without a graph`. A graph makes `routeFactor` inert - the legs are
measured on the streets - and that graph-less circuit builds **one** leg,
`protection.method: "straight-line"`, `diversity.sharedM: null`, with the sentence
`one straight-line leg: without a graph no protected pair can be drawn`.

Two named sites and an optic at each end, with **both legs routed along the supplied duct/street
graph** — there is no straight-line fallback while a graph is present. With `protection: "diverse"` the
legs are the minimum-cost edge-disjoint pair (Suurballe) where the graph allows one; where it allows
none but a second distinct route exists, the second leg is the path that shares the fewest metres and
`diversity.shared` names every shared segment with its metres. A graph with only one route between the
sites is **one** leg — `diversity.method: "single-route"` — and `diversity.sharedM` is `null` there,
because there is nothing to compare: one corridor is not bought twice. **0 m shared is not the
same claim as diverse**: two legs can share no duct at all and still pass through one chamber, so
`diversity.sharedNodes` lists every interior vertex on both legs as
`{ nodeId, lat, lon }` (`sharedNodeCount` repeats the length; the two sites are excluded, since every
leg starts and ends at them) and `protection.achieved` requires the list to be empty. The sentence
carries it in words - `no duct is shared, but both legs pass through 1 shared joint node
(51.500000,-0.099000): one failure in that chamber takes out both legs` - and names a chamber by
coordinate, because a vertex id is `planarize`'s numbering, not something on the drawing. Each leg carries its own `budget` from `budget.pointToPoint`, so reach, loss
budget and overload are three verdicts per leg. `direction` picks which half of the circuit
`budget` and `verdict` describe (default `"down"`, A launching into B); any value other than
`"up"`/`"down"` is a 400, because the two directions are different receivers at different
wavelengths and refusing beats reading a typo as `"down"`.
**A circuit is two links over that one path**, so each leg also carries `upstream` - a second
`pointToPoint` call with `direction: "up"`, always the B → A direction whatever `direction` asked for,
and the same object as `budget` when the caller asked for `"up"` - with its own `upstreamVerdict`;
the top-level `upstreamVerdict` is the worst of the legs, and it is `null` on a refusal, which routed
nothing and so measured neither direction. The half not asked for is **warned about, not gated**: a
failing `upstream` adds `A-leg: fails upstream over the same path - <reasons>`, naming the one pad
to buy when both directions ask for one, but `verdict` and `ok` stay the direction the caller asked
for - the same treatment auto-design gives `upstreamVerdict` / `metrics.upstreamFailOnts`, and
whether an upstream failure should refuse a circuit is open in #6 (the upstream verdict) / #5 (the
launch-window verdict). A mixed pair is not symmetric: `sfp-1g-lx-10km` at A and `sfp-1g-ex-40km` at
B over a 3.0 km duct read `ok` downstream at -12.65 dBm and `fail` upstream at -2.65 dBm, because
the EX launches its floor into the LX receiver's -3 dBm overload point: a 5 dB pad, not more reach.
`legs[].routedM` is the graph measurement,
`legs[].ownM` adds both site drops (the cable to buy) and `legs[].lengthM` adds leased segments.
`legs[].spliceEvents` is what the light crosses - one splice per joint on the leg, or the `splices`
option - and is what each leg's budget charges; `legs[].splices` is the crew's count, that number times
`splicesPerJoint` (default `fibres`), and `bom.splices` sums it. A 24-fibre leg through one joint is one
splice event and 24 splices to perform.
`closure` is the model the BOM orders, **one box per chamber**: a joint node is one hole in the ground,
so a chamber both legs pass through takes one closure, not two, and it is sized for every leg's splices
there (`splicesPerJoint` x the number of legs through it, 2 x 48 = 96 on a 48-fibre protected pair).
`bom.closures.count` is the number of distinct joint nodes and `bom.splices` remains the crew's total,
so the two now agree. It was also the one option this endpoint **echoed instead of read**:
`{"closure":"mufa-inline-99"}` answered `200`, `ok: true`, with a part nobody makes in
`bom.closures.model`, and a 48-fibre leg through one joint billed a 24-splice mufa in silence. A model
the closure catalogue does not have is now a `400` naming the models that exist; a closure too small
for the joint it holds — one leg's `splicesPerJoint`, times the legs spliced in that chamber — is a
`warnings` entry instead of a refusal, naming the inline closures that hold them (`closure
"mufa-inline-24" would carry 48 splices, capacity 24 … fosc-400a4-inline-48 (48)`), because the plant
reports the same overrun as a note and the larger closure is a substitution, not a redesign. A leg with
no interior joint buys no closure and is never challenged: 2 splices in a 24-splice mufa is silent.

`connectorModel`, `spliceModel` and `allowanceDb` are the parts and the slack a leg's budget charges,
and the link reads them exactly as `/api/design/budget` and a project's budget do: `connectorModel`
(default `sc-apc`) is the part each of a leg's two connectors is priced as, `spliceModel` (default
`fusion`) the part each splice event is charged at, and `allowanceDb` (default 0) is design slack
**added to** the ODN loss in both directions without touching the plant. They are read, not echoed.
Measured on a straight-line 1 Gb/s LX circuit - two sites 415.3 m apart, one leg of 498.39 m - the
A-leg's ODN is 0.774 dB, of which `2 x sc-apc connector` is 0.6 dB, and 0.674 dB at
`{"connectorModel":"lc-apc"}`. With `{"splices":2}` it is 0.974 dB at the default fusion splice and
1.374 dB at `{"spliceModel":"mechanical"}` (2 x 0.3 dB against 2 x 0.1, so the two splice events cost
0.4 dB more), and `{"allowanceDb":2}` answers `odnLossDb` 0.774 with `totalLossDb` 2.774 on the down
row and the up row alike. A model the catalogue does not carry is a `400` naming the models that exist
(`... and "nope" is not one - connector models: e2000-apc, ...`), and a negative allowance is refused
in the words of what it would mean - `A negative allowance claims the circuit loses less than its own
glass` - rather than quietly shortening the budget.

`txDbm` is the launch a leg is budgeted at - the same knob `/api/design/budget` and a project's budget
read - and the circuit is judged at it, because the overload point is a property of the light that
arrives. Absent, each leg is budgeted at the transmitting optic's floor launch; present and outside the
optic's window it is a **warning, not a refusal** - a module run hot is a pad, not a redesign, and
`legs[].budget.attenuator.padDb` prices it. On 1201.53 m of G.652.D between two 10GBASE-LR optics - the
default route factor over sites 1001.28 m apart - the floor launch answers ODN 1.021 dB, `rxPowerDbm`
-9.22 and `ok`; `{"txDbm":3}` answers `rxPowerDbm` 1.98 against the customer optic's +0.5 dBm overload,
`verdict: "fail"` and a 2 dB pad, with the out-of-window launch reported as `A-leg: requested transmit
power 3 dBm is outside the head-end optic sfp-plus-10g-lr-10km range -8.2..0.5 dBm`. A `txDbm` that
arrived as text is a `400` rather than a fall back to the floor: `{"txDbm":"3"}` is refused because a
launch the link cannot read answers the one case that cannot overload a receiver, which is not the case
the caller asked about.

`ladder` is the list of cable models a leg is bought from, and it is checked before anything is
routed: a bare model name, or a model the cable catalogue does not have, is a `400` naming `ladder`
and its position, never a silent fall back to the default ladder. The ladder is the BOM, and the
circuit it quotes is a purchase order, so a shape the engine cannot read is refused even when every
leg is short enough for drop cable.

Supplying no `ladder` (or `[]`) buys every leg from that same default ladder and states it in
`notes` — `No cable ladder supplied: each leg is bought from the default cable ladder
g652d-loose-144, …` — where a circuit priced on the default used to answer exactly like one priced on
a ladder the caller chose (gh#385). A named `ladder` carries no such note.

A leased segment that rides a leg this circuit built is charged to that leg's budget and to the cost,
and is never in `bom.cableM` (`bom.thirdParty.inCableBom === false`). A segment assigned to a leg that
was not built — `leg: "b"` under `protection: "single"`, on a circuit the graph only gave one route, or
on a request where routing failed — is still listed, with `attached: false`, and summed in
`unattachedM`, `unattachedLossDb` and `unattachedCost`; it is in none of `totalM`, `lossDb` or `cost`,
and a circuit that was built with one leg warns, naming the provider. The light never enters it, so it
is not a purchase. A segment on `leg: "both"` that is attached is one lease used twice: `onBothLegs`
says so and `totalM` counts it once. A site off the graph, a leg beyond the optic's reach or an overload
is `ok: false` with a reason naming the leg; a body without two sites, or a leased segment
with no `lossDb` or a `cost` that is not a non-negative number, is a 400. `cost` is optional and
unitless; absent means unpriced (`cost: null`, `costComplete: false`), `0` is a stated price, and a
present `cost` that arrived as text or negative is refused rather than read as unpriced.
See [AUTO-DESIGN.md](AUTO-DESIGN.md#site-to-site-links-dc-to-dc).

## Design calculations

```
POST /api/projects/:id/budget
  { ontId?, direction?, wavelength?, connectorModel?, spliceModel?, allowanceDb?, marginDb?, txDbm? }
  → { budgets: [ { ont, name, result } | { ont, name, error } ] }

GET  /api/projects/:id/bom       → { lines: [...per span], byCable: [...per model], spanCount }
                                   lines[]   { span, from, to, cable, fiberCount, bundles, routeM, designM }
                                   byCable[] { model, label, fiberCount, designM, lengths, drumM, drums, purchaseM, spareM }
GET  /api/projects/:id/strands   → { rows: [...per span], totalStrands, totalUsed, utilisation, overbooked }

POST /api/design/budget          { design: { olt, ont, spans, splitters, splices, connectors, ... } }
POST /api/design/length          { routeM, overlengthPct?, splices?, spliceReserveM?,
                                   closures?, closureReserveM?, dropReserveM?, drumM?,
                                   minimumPurchaseM? }
                                 or { points: [{lat, lon}, ...], ... }
GET  /api/design/splitter?ratio=8 → { ratio, idealSplitLossDb }
```

A span is one route but not always one cable: `bundles` is how many cables run it, and auto-design sets
it above one when the fibres a span carries do not fit the largest cable in the ladder. `routeM` stays
the measured route and `designM` is what is bought for **every** cable in the bundle, so a 1.2 km span
with `bundles: 2` prices 2.4 km of that cable. The strand page counts the same capacity: 18 strands on
a 2 × 12 span is three-quarters full, not overbooked.

**A design's span is `{ "cable", "lengthM" }`; the counts are the design's.** `splices`, `connectors`,
`splitters` and `thirdParty` are charged once for the whole path, so one carried *inside* a span is
refused even though it is spelled exactly right. That is the shape a span lifted out of a saved
project has, because a **plant** span carries its own `splices` and `closures` (SPEC §5):

```
$ curl -s -X POST http://127.0.0.1:8000/api/design/budget -H 'Content-Type: application/json' \
    -d '{"design":{"olt":{"model":"gpon-b-plus-8"},"ont":{"model":"gpon-ont-1ge"},"spans":[{"cable":"g652d-loose-12","lengthM":9000,"splices":8,"connectors":2}]}}'
HTTP 400
{"error":"the PON budget reads \"splices\" at the design level, not on a span (design.spans[0] carries it as 8) - a design's fibre is {\"cable\", \"lengthM\"} and its splice, connector, splitter and leased counts are charged once for the whole path, so a copy on the span is not read and the loss it names leaves the verdict without leaving the plan: measured on this engine, 9 km between two 10G-LR optics with \"splices\": 8 and \"connectors\": 2 on the span answers ODN 3.15 dB and `marginal`, where the same counts beside the design answer 4.55 dB and `fail`. Send it with the other design fields: {\"spans\": [{\"cable\": ..., \"lengthM\": ...}], \"splices\": ...}."}
```

The active path says the same in its own words (`the active budget reads ...`), and the refusal exists
because the copy really did move a verdict while reading as an answer: with the same glass and the two
counts on the span it budgeted ODN **3.15 dB, `marginal`**, and beside the design **4.55 dB, `fail`**
(gh#784) - one glass, two verdicts, and the span-level one signed the link off. A plant span's other
bookkeeping stays ignored: `id`, `from`, `to`, `purpose`, `strands`, `bundles` and `closures`, which is
a cable reserve and not a figure a budget reads at either level. A near miss inside a span is still a
near miss, and says where the field belongs: `the PON budget does not read the design field "splice" on
design.spans[0] - did you mean "splices", which belongs beside the other design fields rather than on a
span?`

A list entry is one element of the path, and a **count on one is refused, not ignored**. `spans`,
`splices`, `splitters` and `thirdParty` are each walked once along the ODN, so "there are two of these"
is two entries; a `count` (or `qty`/`quantity`) on an entry used to be dropped without a word, and the
loss it named left the verdict while the answer still read complete:

```
$ curl -s -X POST http://127.0.0.1:8000/api/design/budget -H 'Content-Type: application/json' \
    -d '{"design":{"olt":{"model":"gpon-c-plus-8"},"ont":{"model":"gpon-ont-4ge"},"wavelength":1490,"spans":[{"cable":"g652d-loose-12","lengthM":20000}],"splices":10,"splitters":[{"model":"plc-1x64-sca","count":2}]}}'
HTTP 400
{"error":"design.splitters[0] carries \"count\": 2 - a budget list entry is one element of the ODN path and is read once, so a count on it is not read: write the entry once per element (two runs, joints, splitters or leases are two entries), or \"count\": 1 for the single entry this is. The loss a dropped count names leaves the path without appearing in any figure."}
```

The same plant written as two splitter entries answers ODN **46.40 dB**, cascade **1:4096** and `fail`,
where the one entry answers 25.90 dB and 1:64: the count named a second splitter the path never reached,
and 20.50 dB of loss plus a 1:64 of cascade were missing from the figure. `count: 1` still passes,
because it agrees with the single entry it describes — the rule an agreeing `ratio` on a splitter entry
keeps — and a link's lease is refused by the same rule in its own words: `thirdParty[0] carries "count":
2 - a leased segment is one element of the ODN path and is read once, so a count on it is not read: ...`

The field that means "several cables on this run" is a **plant** span's `bundles`, not a budget
entry's `count`: a budget's `spans[]` entry is `{ cable, lengthM }`, and a copied plant span's `bundles`
is ignored — 2 km of `g652d-loose-12` answers ODN 0.44 dB with `bundles: 2` on the span and without it,
because the loss is charged once along the path.

`/api/projects/:id/budget` hands the body to `designForOnt` as its options, and **eight** keys are what
it reads: `ontId` narrows the answer to a single ONT, `direction` (default `down`) and `wavelength`
(1490 down, 1310 up) choose the receiver, `spliceModel` (default `fusion`) and `connectorModel`
(default `sc-apc`) set the loss each splice and each connector is charged at, `marginDb` (default 3) is
the reserve the verdict requires, `allowanceDb` (default 0) is extra design reserve **added to the
ODN loss**, and `txDbm` is the launch power to budget at (default: the transmitter's minimum).
Eight keys, and nothing else is read: a field the **plant** supplies is refused by name rather than
dropped (`engine/budget.js`'s `PLANT_SUPPLIED_FIELDS`, asked before any ONT is budgeted). `spans`,
`olt` and `ont` are the route `network.designForOnt` traces, the root node's own part and the ONT (or
transceiver) at the far end; `splices`, `connectors`, `splitters` and `thirdParty` come from the plant
the same way — a closure node is a splice, two connectors sit at the ONT and two more at each
connectorised splitter, and a project stores no leased fibre. A value on the body would be dropped and
every verdict computed without the loss it names, so it is a `400` (gh#1119 for the first three;
gh#858 and gh#963 for the rest):

```
$ curl -s -X POST http://127.0.0.1:8000/api/projects/ab/budget \
    -d '{"spans":[{"cable":"g652d-loose-12","lengthM":20000}]}'
{"error":"the project budget does not read \"spans\" - the spans it prices are the plant's own - each ONT's route to the OLT, measured on the nodes and spans the project holds, so a value in this body would be dropped and every verdict computed without the loss it names; POST /api/design/budget takes spans on a design; PUT /api/projects/:id (or an /ops edit) moves a route the plant holds"}
```

The dropped figure is a verdict: a plant of `gpon-b-plus-8` — 240 m of `g652d-loose-12` — `plc-1x8-sca`
— 60 m of `g657a2-drop-2` — `gpon-ont-1ge` answers ODN **11.266 dB** and `ok`, and posting that 20 km
feeder used to answer the same 11.266 dB; the same spans as a design answer **14.90 dB** (20 km × 0.22
= 4.40, the 1:8 at 10.50), so 4.40 dB of route was priced by nothing. The empty state still passes
(`{}` and `{"spans":[]}` are the ordinary request, and `{"olt":null}` is an untouched field), and a
near miss is named with the field it meant: `{"span": ...}`, `olts`, `onts` and the singular
`splitter` each answer `... did you mean "spans"` / `"olt"` / `"ont"` / `"splitters"? ...`.

`allowanceDb` is the one a planner reaches for on a project: it changes no plant, it makes the
verdict account for slack the route has not spent — the result echoes `marginDb`, and `totalLossDb`
carries the allowance (`odnLossDb` 11.86 + 2 for `{"allowanceDb":2}`). The worked example is a project
of one `gpon-b-plus-8`, one `plc-1x8-sca` splitter, one `gpon-ont-1ge` and 3 km of `g652d-loose-12`,
with a 1 m `g657a2-drop-1` drop, driven through `network.allOntBudgets` — the call the endpoint makes.
`test/api-doc-budget-example.test.js` re-drives it, so a figure that moves in a part file has to move
here too:

```
{}                            odnLossDb 11.86  totalLossDb 11.86  rxPowerDbm -10.36  headroomDb 16.64  classHeadroomDb 16.14  txDbm 1.5  sensitivityDbm -27  verdict ok
{"allowanceDb":2}             odnLossDb 11.86  totalLossDb 13.86  rxPowerDbm -12.36  headroomDb 14.64  classHeadroomDb 16.14  txDbm 1.5  sensitivityDbm -27  verdict ok
{"spliceModel":"mechanical"}  odnLossDb 12.06  totalLossDb 12.06  rxPowerDbm -10.56  headroomDb 16.44  classHeadroomDb 15.94  txDbm 1.5  sensitivityDbm -27  verdict ok
{"connectorModel":"lc-apc"}   odnLossDb 11.76  totalLossDb 11.76  rxPowerDbm -10.26  headroomDb 16.74  classHeadroomDb 16.24  txDbm 1.5  sensitivityDbm -27  verdict ok
{"txDbm":7}                   odnLossDb 11.86  totalLossDb 11.86  rxPowerDbm -4.86  headroomDb 22.14  classHeadroomDb 16.14  txDbm 7  sensitivityDbm -27  verdict fail  attenuator.padDb 4
```

`{}` is -10.36 dBm at the launch the budget defaults to — the transmitter's minimum, +1.5 dBm — and
`headroomDb` is that receive power less the receiver's sensitivity: -10.36 - (-27) = 16.64. The
`gpon-ont-1ge` receiver is -27 dBm, not the -30 dBm of a `gpon-ont-4ge`, which is what an example that
names no ONT left a reader to guess. `marginDb` is compared against headroom rather than subtracted
from it: a 3 dB margin on that answer still leaves 16.64 dB of headroom, 13.64 dB of it spare, and the
row reports the larger figure, not the net. `{"spliceModel":"mechanical"}` adds 0.2 dB at the
splitter's splice (0.3 dB a splice against fusion's 0.1), and `{"connectorModel":"lc-apc"}` takes
0.05 dB off each of the two connectors.
`txDbm` is the same launch the design budget reads, and it moves the verdict because the overload point is judged at it:
the same project's `{}` is -10.36 dBm at +1.5 dBm, inside the ONT's -8 dBm overload point, while
`{"txDbm":7}` answers `rxPowerDbm` -4.86 and `fail` - 3.14 dB over that point, so `attenuator.padDb` is
4. A launch the budget cannot read is not a launch: it is refused rather than dropped.

`wavelength` is checked against `direction`, because the ODN loss is wavelength-specific and a pair no
PON carries quotes a loss the link never sees: a PON transmits downstream at 1490 nm (1550 for an RF
overlay) and upstream at 1310 nm, so `{"direction":"up","wavelength":"1550"}` is a `400` -
`upstream is budgeted at 1310 nm, not 1550 nm …` - and not an upstream verdict computed at 1550 nm.
The difference is a verdict: the same 16 km GPON B+ plant through a 1:64 is `fail` upstream at 1310 nm
(headroom 1.40 dB) and would have been `marginal` at 1550 nm (3.64 dB). A wavelength the budget cannot
read (`""`, `0`, `"1550 "`) is refused by the same check instead of falling through to the default, and
the check runs once per request, so an impossible pair is one 400 rather than a 200 whose every row
repeats it. An **active** plant is not bound by that rule: it is budgeted at the window of the optic
transmitting in the direction asked for - the head-end optic downstream, the customer optic upstream -
and its pair is tested cross-handed, each receiver on the other end's transmit window. A duplex pair
therefore prices both passes at its one window, while a single-fibre (BiDi) pair prices the same strand
at 1310 nm one way and 1490 nm the other (gh#1006). A `wavelength` that is not the transmitting optic's
is not a `400` on this path, because the check above is an OLT's: the mismatch reaches the rows, as a
per-ONT `error` naming the rule - `a 1310 nm optic cannot be budgeted at 1550 nm - a link is budgeted
at the wavelength it transmits on`.

`direction`, `marginDb`, `allowanceDb` and `txDbm` are checked once, before any ONT is budgeted: a value
that is present and unusable is a `400` naming the field (`{"allowanceDb":-1}`, `{"marginDb":"3"}`,
`{"direction":"sideways"}`, `{"txDbm":"7"}`), never a `200` whose every row repeats the same complaint.
A launch outside the module's own window is not a mistake - it is budgeted and answered with a warning
naming the range - so only a value that is not a number is refused.
`spliceModel` and `connectorModel` are looked up per ONT instead, so an unknown model answers a row `{ ont, name, error }`
naming the models that exist — the catalogue's list, quoted here in its own string order: `unknown splice model "nope" - known models: fibrlok-2529, fibrlok-2529-as, fusion, fusion-ribbon, mechanical`. That list grows when a splice row is added — it read `fusion, mechanical` until the Fibrlok and ribbon rungs landed — so a parts PR has to move this sentence with the catalogue it quotes, the same rule SPEC §8 states for a cable's known-models list. The row is a per-ONT `error` rather than a plant-level refusal, because a missing figure stays missing and the rest of the plant is still budgeted.

`/api/design/budget` runs the **PON** budget and nothing else: it calls `budget.opticalBudget`, so
`design.olt.model` is required. A design with no OLT model — including a point-to-point body of
`{ headEnd, cpe }` — is a `400` naming the missing field (`{"error":"design.olt.model is required"}`),
not a `500` and not a link budget. Point-to-point is `POST /api/design/link` (§ Site-to-site links),
which calls `budget.pointToPoint` per leg; there is no endpoint that budgets `headEnd`/`cpe` from a
hand-written body.

The design object is read through a fixed list of fields, and a **near miss is refused**. A key the
engine does not read is a typo, and it is the worst kind: it removes the loss it names without removing
a number from the plan. A 1:8 splitter sent as `splitter` (singular) budgeted a 15 km GPON B+ ODN at
4.3 dB instead of 14.8 dB and answered `200`.

```
$ curl -s -X POST http://127.0.0.1:8000/api/design/budget -H 'Content-Type: application/json' \
    -d '{"design":{"olt":{"model":"gpon-b-plus-8"},"ont":{"model":"gpon-ont-1ge"},
         "spans":[{"lengthM":1200,"cable":"g652d-loose-12"}],"splices":2,
         "splitter":{"model":"plc-1x8-sca"}}}'
HTTP 400
{"error":"the PON budget does not read the design field \"splitter\" - did you mean \"splitters\"? A field the engine ignores loses the loss it names without saying so, so a near miss is refused rather than skipped. Fields it reads: direction, wavelength, olt, ont, spans, splices, spliceModel, connectors, connectorModel, splitters, thirdParty, allowanceDb, marginDb, txDbm"}
```

The refusal is deliberately narrow: it fires on a case difference, a word that names the same field
(`fibers` for a span's `strands`), a singular/plural, a prefix of a real field (`margin` for
`marginDb`), one letter wrong, or a swapped adjacent pair (`marignDb` for `marginDb` — one keystroke
is one edit), and names the field that was meant. Every
other key is still ignored — `name`, `notes` or a caller's own bookkeeping passes through untouched,
because a guard that refused every unknown key would refuse a caller who is not wrong.
`budget.pointToPoint`, the **active** budget, refuses the same way against its own list (`headEnd`,
`cpe`, `spans`, `splices`, `spliceModel`, `connectors`, `connectorModel`, `splitters`, `thirdParty`,
`allowanceDb`, `marginDb`, `wavelength`, `direction`, `txDbm`). `splitters` is on that list because the
active budget really does meet the key - to refuse it - so a singular `splitter` is a near miss of
`splitters` and names it rather than suggesting nothing: `budget.pointToPoint({ headEnd: { model:
"sfp-plus-10g-lr-10km" }, cpe: { model: "sfp-plus-10g-lr-10km" }, splitter: { model: "plc-1x8-sca" }
})` answers `the active budget does not read the design field "splitter" - did you mean "splitters"?
… Fields it reads: direction, wavelength, headEnd, cpe, spans, splices, spliceModel, connectors,
connectorModel, splitters, thirdParty, allowanceDb, marginDb, txDbm`. No endpoint hands a caller's body
to it, since `/api/design/link` builds that design from its own named options, so over the HTTP surface
the near-miss refusal is the PON budget's; the link's own option list is guarded separately (§
Site-to-site links).

A `splitters` key with content is refused outright - not read, and not dropped from the loss and the
bill: `the active budget does not read "splitters": an active link is two optics and fibre, and a
splitter is a PON element, so this design puts 1 splitter (plc-1x8-sca) on a network that cannot be
built. … Remove the splitters, or budget the PON they belong to with opticalBudget.` An absent key,
`null` or `[]` is "no splitter" and budgets normally, so a form that always sends `splitters: []` is
not wrong - it is how the PON budget and the active budget share one form.

`/api/design/length` reads nine options — `routeM`, `overlengthPct`, `splices`, `spliceReserveM`,
`closures`, `closureReserveM`, `dropReserveM`, `drumM`, `minimumPurchaseM` — and refuses a near miss
of one by the same rule, because its answer is a purchase order. `{"routeM":1000,"drumm":500}` answered
`200` with `drumM: 2000, drums: 1`: 2000 m bought where 3 × 500 m was asked. `{"overlengthpct":10}`
answered `designM` 1030 — the 3% default — instead of 1100, so 70 m of overlength were missing from the
order, and a singular `{"closure":2}` dropped both 20 m closure reserves. Each is now a `400` naming the
field that was meant — `the cable calculation does not read the option "drumm" - did you mean "drumM"? …`
— on both forms of the endpoint, since the drawn route ends in the same calculation. The guard is as
narrow here as it is on a budget: `name`, `notes` and the route form's own `points` pass through, and a
correctly spelled option still answers.

An **answer key is not an option**, and that is the one caller this endpoint meets twice: a client that
posts a response back to the endpoint. The response is meant to be re-postable — `spliceReserveM` and
`drumM` are echoed as rates so it can be — but eight of its keys are answers rather than options,
and one of them, `drums`, is a single edit from the option `drumM` — which is how the calculation came to
refuse its own figure (gh#313). So
`overlengthM`, `spliceReserveTotalM`, `closureReserveTotalM`, `designM`, `drums`, `purchaseM`,
`spareM` and `lines` are skipped by the near-miss search (a typo is a name the calculation never answers
under) and checked instead: a re-sent answer whose figures agree with the input is accepted — the whole
response can be posted back and answers `200` with the same figures — and one that disagrees is a `400`
carrying both numbers, which is what a stale answer beside a changed `overlengthPct` needs to hear:

```
$ curl -s -X POST http://127.0.0.1:8000/api/design/length -H 'Content-Type: application/json' \
    -d '{"routeM":5000,"drumM":2000,"overlengthPct":10,"designM":5150}'
HTTP 400
{"error":"an answer is not an option: the cable calculation prices 5500 m here, and the request carried 5150 m under \"designM\". A re-sent answer is accepted only where its figures agree with the input, so drop \"designM\" and let the calculation price it"}
```

Agreement is exact rather than approximate: `{"routeM":1000,"overlengthM":30.4}` is refused because the 3%
overlength prices 30 m and a figure that merely rounds to the same number is a different request, while
`{"routeM":1000,"overlengthM":30}` answers `200`. An answer key on its own is still not a request —
`{"drums":3}` is `routeM is required - the measured route in metres, which the bill of materials prices`.
`test/length-answer-round-trip.test.js` is that round trip, both ways.

A budget `result` carries: `verdict` (`ok`/`marginal`/`fail`), `reasons`, `warnings` (sentences that
do not move the verdict; the launch-window band
[OPTICAL.md](OPTICAL.md#the-band-between-the-two-launches) describes is the one an ordinary estate
carries), `rxPowerDbm`, `headroomDb`, `odnLossDb`, `budgetDb`, `classHeadroomDb`, `cascadeRatio`,
`wavelength`, `direction`, `marginalReason`, `attenuator`, `launchWindowPad` and `breakdown` (one line per
loss element). See [SPEC.md](SPEC.md) §2–4.

`marginalReason` is the sentence a `marginal` verdict used to lack: it names the figure that is tight and
only that figure — `headroom 3.22 dB is only 0.22 dB above the 3 dB design margin (sensitivity -27 dBm)`,
`only 0.62 dB of the GPON B+ budget of 28 dB is left`, or both, joined with `, and `. It is `null` for
`ok` (nothing to explain) and for `fail` (its `reasons` name the fault and the fix, and a failure dressed
as marginal would soften a refusal).

`attenuator` is `null` when the receiver is at or below its overload point, and otherwise
`{ overDb, padDb, maxPadDb, atTxDbm, fits }` — how far above overload the receiver lands with the
transmitter at `atTxDbm` (its `txPowerDbmMax` unless the request pinned `txDbm`), the smallest whole-dB
inline pad that clears it, the most pad the margin and class budget can absorb, and whether `padDb`
is achievable. A pad is fitted once, so it is sized for the strongest launch the transmitter can
present, not the weakest. The overload reason quotes the pad and its launch, so `reasons` alone is
enough to act on.

`launchWindowPad` is the other half: when the receiver is inside its overload point at the floor of the
transmitter’s window but over it at the ceiling, `attenuator` is `null` and this carries the pad the band
needs, in the same shape, sized at the top of the window. The two are never both set, the verdict is not
moved by it, and `warnings` says which launch overdrives the receiver — see
[OPTICAL.md](OPTICAL.md#the-band-between-the-two-launches).

## Printed plan and PNG

```
GET /print/project/:id      → text/html: the plan, the cable to buy, the splice schedule, the checks
```

This is the page a crew takes to site. It carries the drawing with a **scale bar and its `1 px = … m`
figure** on a plant with at least one placed node, the validation errors and warnings as they stand,
the cable-to-buy table (per model and per span), and a splice schedule for every closure and
splitter **whose touching spans carry `strands`**:
one row for each assigned strand on each touching cable, the engine's TIA-598 address and colour
(cable-qualified, `C02/T01-F06`, on a bundled span — SPEC §6; positions that repeat a colour print
their marking, `T01-F13 blue with black tracer`), and how it is terminated — the strand it is spliced
to at a closure, `parked` when it arrives on one cable and leaves on none, or `splitter input` /
`splitter port P<n>` at a splitter, whose rows are never spliced across the split and whose ports run
to the cassette's ratio, not to the number of strands the outgoing cable lists: a 1:8 with a stocked
12-fibre trunk prints `P1`–`P8` and parks the four spare fibres (gh#786). Rows and ports are in
**fibre order**, not the order the span's `strands` array lists: `[12, 3, 1]` prints `T01-F01`,
`T01-F03`, `T01-F12`, with `splitter port P1` on the lowest fibre, so the splitter and the closure at
two ends of one span print the same order (gh#791). A row is a fibre somebody assigned, so a span
that carries no `strands` prints no row and a plant with none of them prints `No closure or splitter
carries assigned strands yet.` where the sheet would be: the schedule is a wiring plan, and a fibre
nobody assigned has no splice or port to state — inventing one would put a joint in the crew's hands
that the design never made. Strands arrive with an auto-designed plant, and on a hand-drawn one from
`PUT` / `/ops` (`span.strands`); the canvas has no strand editor of its own, so a plant drawn there
prints the empty line until one is sent. The browser's own **Print → Save as PDF** is the
PDF path; nothing is rendered into a PDF on the server and no library is loaded.

The scale bar is conditional, because a bar needs an extent to measure. A node is placed at `lat` and
`lon` or at neither, and the project `POST /api/projects` creates has one OLT with `lat: null, lon:
null`; a plant with nothing placed draws no bar and prints `scale unavailable: no placed nodes`
instead of the 25 m "one place" scale `scene.project` hands the canvas. A node with no coordinates
is left off the drawing - not drawn at the centre of the sheet, where that fallback would put it -
and named in a sentence beneath it, up to eight names and then `and N more`:

```
1 node has no coordinates and is not on the drawing: Mufa (n2). A node is drawn once it has a
latitude and a longitude.
10 nodes have no coordinates and are not on the drawing: Box 2 (n2), Box 3 (n3), Box 4 (n4),
Box 5 (n5), Box 6 (n6), Box 7 (n7), Box 8 (n8), Box 9 (n9), and 2 more. A node is drawn once it has
a latitude and a longitude.
```

A span with an unplaced end is not drawn either, so the sheet never shows a cable to a point it
cannot place (gh#1144, gh#1145).

The **Checks** section opens its budget warnings with one plant-level sentence about the OLT's launch
window, built by `budget.launchWindowNote` — the same sentence a synthesised design puts in its
`warnings`, so the page a crew signs off and the report that chose the design cannot disagree about it.
It states the share of the estate in the band and the pad to buy, once, and the per-ONT warnings stay
underneath it because a warning names the ONT it is about. A PON is two passes over one ODN, and a pad
is loss in both directions, so the size the note names is the larger of the two and its `padBinds`
says which direction set it. Measured on a C+ OLT with a 1:8 cassette 200 m away and two ONTs on
30 m drops - ODN 11.251 dB downstream, 11.281 dB upstream - the line reads:

```
2 of 2 ONTs are inside the overload point only at the bottom of the OLT gpon-c-plus-8 launch window:
worst 3.75 dB over at the 7 dBm top, but the upstream direction is already over the OLT receiver's
overload point at the floor launch, so one pad in this ODN serves both receivers and this plant takes
the larger: 6 dB
```

The note's fields come from that pad - `padDb 6`, `overDb 5.72`, `atTxDbm 5`, `maxPadDb 18` and
`padBinds: "up"` - while the sentence itself keeps the band's own overshoot (3.75 dB at the 7 dBm
top). This plant is not `ok` on both verdicts, and the page does not say it is: the downstream band
is the 4 dB the top of the OLT window asks for, but the upstream pass puts the OLT receiver at
-10.78 dBm against its -12 dBm overload point even at the ONT's +0.5 dBm floor launch, so the same
Checks section opens with an error - `2 of 2 ONTs fail upstream at the OLT receiver - Casa 1: ...
fit a 6 dB inline pad ...` - and the two sentences name one pad, not two. Fitting the 4 dB the
downstream band alone asks for leaves the OLT receiver 2 dB over at the top of the ONT's window.

One pad at the OLT is only the right purchase when every ONT in the band needs the same size. A band
that needs a 4 dB pad on one drop and a 2 dB pad on another, or an estate with only part of its ONTs in
the band, is answered with `a pad at each of the 2 affected ONTs carries the design to full launch
(1 x 4 dB, 1 x 2 dB)` and, where the rest of the estate is clear, `and the other 1 cannot share a pad on
the feeder`: one pad at the feeder is one size, so it would spend the other ONTs' margin to fix these.
A plant clear of the band prints no such line at all.

Everything the page prints is HTML-escaped, and the page contains no `<script>` and no remote
`src`/`href`, so it renders on a machine with no network. An unknown id answers a **404 HTML page**.
A project whose cable models cannot be priced still prints: the cable section names the error
(`Cable to buy unavailable: …`) instead of the page turning into a 500.

The PNG of the drawing is made in the browser from the same SVG the canvas shows, at 2× (1800 × 1120
device pixels for the 900 × 560 canvas). Its metres-per-pixel figure comes from `scene.exportPlan` —
`metresPerPixel / zoom`, so 0.5 m/px on screen is 0.25 m per exported pixel at 2× — and that
arithmetic is asserted in `test/print-export.test.js`, not checked by eye.


## Import

```
POST /api/import/kml      body: KML text, or a KMZ buffer with Content-Type: application/vnd.google-earth.kmz
  → { name, routes: [{ name, points, lengthM, ends, dropped }], points: [{ name, lat, lon }],
      skipped: [...], duplicates, droppedCoordinates, routeM, unsupported }
```

Tuples are separated by whitespace and their fields by commas, so **a space after a comma belongs
to the comma**: `-0.1000, 51.5000, 0` is the one tuple a `lon, lat, alt` export sent, not three
fragments. The join stops at a tuple's three fields - `-0.1,51.5, -0.2,51.6` is two pairs that
state no altitude, not one pair with `-0.2` for an altitude - and never takes in a bare `,`, so a
coordinate the file really lost is still the gap below.

A `lon,lat[,alt]` tuple whose longitude or latitude cell is blank, non-numeric or out of range is
**never read as 0** — 0 is a legal longitude, so a missing cell would otherwise import as a phantom
bend on the Greenwich meridian and a route length nobody can defend. What happens to the geometry
depends on where the tuple was:

- **lost at either end** — the route is trimmed to the points it still has and quotes their length,
  **while at least two survive**. Nothing is joined, so this is a shortening the caller can see:
  `routes[].dropped` says how many tuples that route lost, and `droppedCoordinates` counts them for
  the whole file.
- **too few points survive** — trimming a `LineString` below two readable coordinates (or a
  `Polygon` below three) leaves nothing to measure, so the geometry is refused and reported as
  `unsupported` in `skipped`, named by the first rejected tuple with the axis that failed and its
  range: `a LineString whose coordinate 2 of 2 ("-0.1,91,0") is not a lon,lat pair: its latitude 91
  is outside -90..90 - 1 of its 2 coordinates is readable, and a line needs two` (a `Polygon` reads
  `... and a polygon needs three`). The count alone is the whole sentence only when no tuple was
  present to reject - a one-point `<coordinates>` is `a LineString with fewer than two readable
  coordinates` - because a coordinate that is on the line with the wrong value must not read as a
  missing one. `droppedCoordinates` counts the tuple either way.
- **lost between two readable ones** — the `LineString` is **refused, not joined**. Keeping the points
  either side would draw one straight run over the bend the file put at the missing tuple and stop the
  vertex there being a node, so a property beside it would be routed from somewhere it is not. The
  line appears in `skipped` with its name and the reason, which names the tuple **as the text the file
  wrote**: a gap left as a bare comma quotes the comma
  (`a LineString whose coordinate 2 of 4 (",") is not a lon,lat pair - keeping the points either side
  would join the street across the gap and measure a route that is not there`, the fixture in
  `test/kml-coordinate-gap.test.js`), and one with a blank cell quotes the whole tuple
  (`"-0.1004,,0"`). The reader splits on whitespace, so no tuple it judges is empty and the quoted
  text is never `""`: what it names is the gap, and where. The file's other routes still import.
- **a `Point` whose own tuple is unreadable** (KML gives a Point one coordinate) — refused by name
  rather than moved to a later tuple in the same element.

A placemark that lost its only coordinate is reported as `unsupported`, not as an empty route, and a
route is never quoted at a length that includes a bend it does not have.

Nothing is written: the caller decides which routes and points become spans and nodes.

## Static

```
GET /            → web/index.html
GET /fiber.js    → engine/fiber.js, so the UI colours a strand from the engine's own table
GET /<file>      → web/<file>, from a whitelist of extensions
```

No authentication, by design — see [SECURITY.md](../SECURITY.md).
