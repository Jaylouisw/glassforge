# Glassforge

**An open-source fibre network planner — PON and active optical.** Draw a fibre route, document every
splice, check the optical power budget, and get the cable to buy. Or paste a list of addresses and let
it design the topology: PON with splitters, or active Ethernet over a shared cable tree. One project,
on your own machine, with no account and no subscription.

[![CI](https://github.com/jaylouisw/glassforge/actions/workflows/ci.yml/badge.svg)](https://github.com/jaylouisw/glassforge/actions/workflows/ci.yml)

It is the open counterpart to the hosted FTTH planners: the same three artefacts a fibre deployment
actually runs on — the **route**, the **splice diagram**, and the **optical budget** — built as a
zero-dependency Node app you can run on a laptop in a site office.

```bash
git clone https://github.com/jaylouisw/glassforge.git
cd glassforge
node server/index.js          # then open http://127.0.0.1:8000
```

Node 18 or newer. Nothing has to be installed to run it, because it has no runtime dependencies: the
server is Node's own `http`, `fs`, `path`, `zlib` and `crypto` (no framework); the UI is one HTML file
and seven scripts (`app.js`, `scene.js`, `signal.js`, `auto.js`, `dom.js`, `palette.js`, `splice.js`)
served as committed `.js` — `auto.js` and `signal.js` are compiled in place from `auto.ts` and
`signal.ts` — plus `fiber.js`, which comes from the engine so the canvas colours a strand from the table
the budget addressed it with; and the engine is CommonJS. New modules are TypeScript — `engine/geo.ts`
compiles in place to `engine/geo.js`, and `engine/`, `web/` and `scripts/` all carry `.ts` sources
beside the legacy `.js` ones — with the emitted `.js` committed, so a clone still starts with no build
— see
[ADR 0004](docs/adr/0004-typescript-hybrid-and-no-any.md) and [Development](#development).

<!-- parts:start -->
**363 parts across 8 kinds** — 94 cables, 33 splitters, 63 OLTs, 50 ONTs, 59 transceiver, 31 closures, 28 connectors, 5 splices.
<!-- parts:end -->

## What it does today

| Piece | Behaviour |
|---|---|
| **Plant** | A tree with one head-end: OLT → feeder → closures and splitters → drop → ONT for a PON, or head-end → cable tree → ONTs for active Ethernet. Duplicate ids, unknown models, over-split PONs and unmeasured spans are refused; a dangling node is a warning, not a wall. |
| **Optical budget** | Worst-case loss both ways: fibre by the metre, splices, connectors, splitters. Two verdicts — receiver headroom against a design margin, and the plant's own budget (a PON class, or the optic pair's launch-minus-sensitivity for an active link). |
| **Auto-design** | Paste addresses plus a head-end and it builds PON (at each splitter ratio), active-over-a-tree and active home-run, validates and budgets every one, and ranks them by fibre-metres or by your cost model. Winners are applicable to the project in one undoable step. |
| **Street routing** | Import the street or duct network (KML, KMZ or a JSON edge list) and every run is measured along it and drawn along it: snaps each property to the nearest edge, routes the union of shortest paths, keeps the polyline on the span. Anything the network cannot reach is refused by address, not connected by a straight line. |
| **Site-to-site links** | Two sites, an optic at each end, both legs routed along the imported duct graph: edge-disjoint A/B legs where the graph allows it, the shared metres named where it does not, one budget verdict per leg, and leased segments costed and budgeted but never bought as cable. |
| **Cable to buy** | Route length + 3% overlength + 30 m per splice and 20 m per closure **declared on a span** (a closure node is a budget splice, not a reserve), itemised, rounded up to whole drums **per cable model**. |
| **Splice diagram** | TIA-598 colours and `T03-F07` addresses, from the same table the engine uses, with per-span strand usage and overbooking detection. |
| **KML / KMZ import** | Bring in a route drawn in Google Earth. Reports routes, points, duplicates skipped, and what it did not understand. |
| **Plan export** | Print the plan, the cable to buy, the splice schedule and the checks from `/print/project/:id` — the browser's Print / Save as PDF is the whole PDF path. A PNG of the drawing exports at 2× with its metres-per-pixel figure printed on it. |
| **Projects** | Saved as JSON under `data/`, with 50 steps of undo. Nothing leaves the machine. |

## Design from a list of addresses

```bash
curl -s http://127.0.0.1:8000/api/design/synthesise -H 'Content-Type: application/json' -d '{
  "demand": "label,lat,lon\nCasa 1,51.5000,-0.1000\nCasa 2,51.5005,-0.0998\nCasa 3,51.5010,-0.0996",
  "headEnd": { "lat": 51.4985, "lon": -0.1004, "name": "PoP" }
}'
```

It returns every candidate with its metrics and the reason it lost, the winner's plant and runs, and a
`rationale` quoting the numbers the ranking used. That request, run against this build, returns:

```
Chosen: PON 1:8 with 1 splitter site(s): 3 ONT(s), 413.1 m of cable (3399.6 fibre-metres),
        1 splitter(s), 3 closure(s), worst headroom 21.53 dB, 3 of 3 failing upstream.
Rejected PON 1:16 with 1 splitter site(s): feasible but needs 413.1 m of cable and 3399.6
        fibre-metres (1x)
Rejected Active Ethernet over a shared cable tree, 1 Gb/s 1G-LX-10KM: feasible but needs 343.5 m
        of cable and 3404 fibre-metres (1x)
Rejected Active Ethernet, one cable per customer, 1 Gb/s 1G-LX-10KM: feasible but needs 814.5 m
        of cable and 5030 fibre-metres (1.48x)
5 further ratio/optic variant(s) scored worse or were infeasible; every one is in the candidate
        table with its numbers.
```

Three addresses barely justify a splitter: the PON wins by 4.4 fibre-metres — 3399.6 against 3404 —
although it lays 413.1 m of cable to the active tree's 343.5 m, because a shared feeder carries one fibre
per house where the active tree carries a pair to each. The chosen line also says `3 of 3 failing
upstream`, which is the return link being budgeted rather than a stale sample: Casa 1's ONT launches at
+0.5 dBm into an 11.52 dB ODN and lands at -11.02 dBm, about a decibel past the C+ OLT's -12 dBm upstream
overload point, so the budget's reason names the 6 dB inline pad that clears it. A candidate is refused
and ranked on its downstream verdict; the upstream verdict is reported beside it, which is the open
decision in [#6](https://github.com/jaylouisw/glassforge/issues/6). Every number above is that same
request — nothing in this sample is illustrative.

Supply a street or duct network and the runs are **routed along it**; without one they are
straight-line × `routeFactor` (default 1.2). Every response says which it used (`routeMethod`), and
each run carries its `route` polyline when it was routed. Details, algorithms and the modelling
choices: [docs/AUTO-DESIGN.md](docs/AUTO-DESIGN.md).

## What it does not do yet

Being explicit, because a planner that quietly lacks a feature is worse than one that says so:

- **No basemap.** The canvas projects your coordinates and keeps the aspect ratio, but there are no
  street or satellite tiles: an offline-capable tile layer is a separate decision (and a cache).
- **No map download.** Street routing works on geometry you import; the server makes no outbound
  requests, so there is no built-in OSM/Google fetch.
- **No geocoding.** Addresses need coordinates in the input, for the same reason.
- **No active-equipment sizing.** Active designs count fibres and optics, not switch ports or uplinks.
- **No accounts, roles or multi-user editing.** One machine, one user, one file per project.
- **No OLT integration.** SmartOLT-style ONU synchronisation is not implemented and is not faked.
- **No server-rendered PDF or PNG file.** The plan prints from the browser (Save as PDF) and a snapshot PNG comes from the canvas at 2×; there is no export worker and no PDF library.
- **No field app.** A phone can open the UI, but there is no offline field mode.

## How it is put together

```
engine/     the planning model: fibre colours, parts registry, budget, lengths, plant, KML,
            projects, geometry, the demand list, auto-design, street routing and site-to-site links
parts/      the catalogue, one JSON file per part (add a model = drop a file, no code change)
server/     HTTP surface and project storage: Node's http, fs, path, zlib and crypto — no framework
web/        the UI: index.html, app.js, scene.js, signal.js, auto.js, dom.js, palette.js, splice.js,
            style.css — no framework and no bundler; auto.js and signal.js are compiled in place from
            their .ts sources, the rest is served verbatim
test/       one suite per behaviour, discovered by scripts/run-tests.js
scripts/    the guards and probes — syntax check, Node 18 surface, part counts, catalogue audit,
            HTTP smoke test, repo state — run by npm and CI, never a dependency
docs/       SPEC.md (the model), AUTO-DESIGN.md (topology synthesis), OPTICAL.md (the numbers),
            PARTS.md, FIBRE-COLOURS.md, API.md, adr/ (the decisions behind them) and agents/ (the
            tracker, the triage labels and the domain-doc contract)
```

The engine has no HTTP and no sockets in it: `server/` is the only thing that knows what a port is.
Two places in `engine/` do touch the outside world, both deliberately: `engine/parts.js` reads the
catalogue off disk (`fs.readdirSync`/`readFileSync` over `parts/`, in `loadSpecs`), and
`engine/project.js` timestamps each undo step with `new Date()` (a `clock` argument can be passed in,
which is what the tests do). Everything else is a pure function of its arguments, which is what lets
the whole planning model be exercised in milliseconds.

Read [docs/SPEC.md](docs/SPEC.md) before changing behaviour, [docs/AUTO-DESIGN.md](docs/AUTO-DESIGN.md)
before touching the synthesiser, and [docs/OPTICAL.md](docs/OPTICAL.md) before changing a loss figure.

## The parts catalogue

A part is a JSON file:

```json
{
  "kind": "splitter",
  "model": "plc-1x8-sca",
  "label": "PLC 1x8 SC/APC",
  "ratio": 8,
  "splitLossDb": 9.03,
  "excessLossDb": 1.47,
  "termination": "spliced",
  "sourceUrl": "https://www.itu.int/rec/T-REC-G.671/en"
}
```

Two rules the validator enforces, because they are the difference between a planner and a drawing
tool:

1. **A missing figure stays missing.** A cable with no attenuation published at 1490 nm cannot be
   budgeted at 1490 nm — the engine refuses rather than assuming free glass.
2. **A number from a datasheet says where it came from.** Cables, splitters, OLTs, ONTs and
   transceivers carry `sourceUrl`. The figures shipped here are the standards' limits and typical
   insertion losses, and every one of them says so; replace them with the datasheet of the part you
   actually buy.

Adding a part is dropping a file in `parts/<kind>/` and running `node scripts/count-parts.js`. See
[docs/PARTS.md](docs/PARTS.md) for the field list per kind.

## Development

```bash
npm install              # devDependencies only: typescript and @types/node, nothing at runtime
npm test                 # part counts, control bytes, Node 18 surface, every suite
npm run build            # tsc in place: x.ts -> x.js (engine/, server/, web/, scripts/); commit the emitted .js
node scripts/smoke-http.js
node scripts/audit-parts.js
node scripts/syntax-check.js
```

`npm test` is `node scripts/run-tests.js` plus the guards that catch the failures a green suite
cannot: a control byte inside a regex, an API that does not exist on Node 18, a README count that has
drifted from the catalogue.

`npm run build` is the gate the TypeScript modules live behind, and it is not an engine-only step: the
compiler's includes are `engine/`, `server/`, `web/` and `scripts/`, so `web/auto.ts`, `web/signal.ts`
and `scripts/repo-state.ts` are emitted by the same pass as `engine/geo.ts`. `allowJs` is off, so a new
module is a `.ts` file beside the legacy `.js` ones, and the compiled output is committed — CI fails when
the committed `.js` disagrees with its source, so build before pushing and commit the emitted file.
`any` is refused outright (`node scripts/check-no-any.js`): use `unknown` and narrow it, as
`engine/geo.ts` does.

Development happens on [GitHub](https://github.com/jaylouisw/glassforge):
one issue ↔ one pull request, and the CI matrix has to be green before it merges.
See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

MIT. See [LICENSE](LICENSE).
