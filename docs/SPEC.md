# The model

What a design *is* in Glassforge, and which decisions the engine makes for you. Read this before
changing behaviour; the tests assert what is written here.

## 1. The plant is a tree, and its head-end decides the technology

```js
{
  name: 'Barrio Norte',
  nodes: [
    { id: 'n1', type: 'olt',      model: 'gpon-c-plus-8',  name: 'OLT',     lat: 51.5,  lon: -0.1 },
    { id: 'n2', type: 'closure',  model: 'mufa-inline-24', name: 'Mufa 1',  lat: 51.5005, lon: -0.1 },
    { id: 'n3', type: 'splitter', model: 'plc-1x8-sca',    name: 'SPL 1:8', lat: 51.501, lon: -0.1 },
    { id: 'n4', type: 'ont',      model: 'gpon-ont-4ge',   name: 'Casa 30', lat: 51.5015, lon: -0.1 }
  ],
  spans: [
    { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-24', lengthM: 1200 },
    { id: 's2', from: 'n2', to: 'n3', cable: 'g652d-loose-12', lengthM: 150 },
    { id: 's3', from: 'n3', to: 'n4', cable: 'g657a2-drop-1',  lengthM: 45 }
  ]
}
```

A plant has exactly one **root**, and the root's type is the technology:

| Root | Technology | Customer end | Budget used |
|---|---|---|---|
| `olt` | PON | `ont` model | class budget (`opticalBudget`) |
| `headend` | active optical | `transceiver` model | the optic pair's launch − sensitivity (`pointToPoint`) |

A PON may contain splitters; an active plant may not. Both are the same node types otherwise — a
closure is a closure, a drop is a drop — which is what makes the cable side of the planner shared
between the two.

Rules the engine enforces:

- **Exactly one root** (`olt` or `headend`, never both). Every ONT has exactly one path back to it.
- **Every span names a cable model and a measured length in metres.** A span with no length is
  refused, because the bill of materials is a number somebody spends money against.
- **A span may also declare `splices` and `closures`** — a count, or a list counted by its
  length. The bill of materials reserves 30 m per splice and 20 m per closure (the defaults;
  `spliceReserveM` and `closureReserveM` change the rate) for those declared counts, and only those:
  a `closure` *node* on the path charges the budget one splice (§3) and buys no cable reserve. A
  joint declared on a span is a real thing to draw, so it is neither refused nor budgeted — its loss
  is in no verdict — and `validate` warns once per span, quoting the cable the count buys and the
  closure node that would charge it: `span "s1" declares 1 splice and 1 closure - the bill of
  materials reserves cable for them (30 m per splice and 20 m per closure by default), but the
  optical budget charges a splice only for a closure node on the path and the splice sheet has a row
  only at a node, so the cable is bought and their loss is in no verdict: draw the joint as a
  closure node, or drop the count`. Measured on a plant that is the 1200 m `g652d-loose-12` feeder
  from the OLT into a closure plus the 45 m `g657a2-drop-1` drop from that closure to the ONT
  (`gpon-c-plus-8` / `gpon-ont-4ge`): the BOM buys 1282.35 m (the feeder's 1200 × 1.03 = 1236 and the
  drop's 45 × 1.03 = 46.35) and the ODN is **0.974 dB** (fibre 1200 × 0.22 = 0.264 plus the drop's
  45 × 0.22 = 0.0099, the closure node's one splice 0.10, the OLT and ONT connectors 0.60); with one
  splice and one closure declared the feeder buys 1286 m and the drop 46.35 m, and the ODN is the same
  0.974 dB, because the declared counts are priced and not budgeted.
- **Nodes and spans have unique ids.** The project layer generates `n1`, `n2`, `s1`, …; the API
  accepts supplied ids and refuses duplicates.
- **A cycle or an extra span is a warning, not a refusal.** You may be mid-drawing. A *contradiction*
  (two OLTs, an unknown splitter model, a split ratio over the class limit, more strands on a span than
  its cable carries - §6, a closure fanning more customers than its feeder carries - §8) is an error.
- **A splitter has as many branches as it has ports.** The port count is the part's ratio, counted per
  site: a downstream splitter costs its parent one port, and a ninth drop on a 1:8 is a contradiction,
  because the OLT-level checks (deepest cascade, total ONTs) cannot see it — nine ONTs behind one 1:8
  is a cascade of 8, well inside any `maxSplitRatio`.
- **A splitter node's `ratio` is the part's figure, or the plant is refused.** A splitter node may
  echo the number `capacity().splitterPorts` prints — `ratio: 8` beside `plc-1x8-sca` — and `null`
  (or no key at all) is this model's spelling of "not set". Any other value is a contradiction refused
  by name: `node "n2" carries "ratio" 16, but plc-1x8-sca is 1:8 - the plant names the part, and the
  ratio the part publishes is what the cascade limit, the split loss and the splice sheet ports are
  read from. A disagreeing ratio would be ignored and the part budgeted instead, so it is refused
  rather than dropped: a splitter with a different ratio is a different model`. Nothing on the path
  reads the node's figure — `capacity()`, `designForOnt` and the splice sheet all read the part — so
  the choice is to say so or to budget a file that names 1:16 as 1:8, and a 1:16 cassette is 3.01 dB
  more split loss (10 × log10 16 against 10 × log10 8) with twice the ports at every site. The
  comparison is against the number the part publishes, not the figure it denotes: `"8"` beside a 1:8
  is refused too, so a template that always emits the key writes a number, and a `ratio` on any other
  node type is ignored because nothing reads it (gh#915).
- **A customer end is a leaf.** The drop reaches the customer and stops, so a span that *leaves* an ONT
  is a contradiction refused by name — the span to move, and the closure or splitter the far customer
  has to hang from. A plant drawn *through* a customer hides everything beyond it from every count
  built on an end: a chained ninth customer on a 1:8 spends one port, and nine budgets answer `ok`
  for light that never leaves the first house (gh#308).

Why a tree and not a general graph: every number the planner produces — budget, splice diagram, cable
order — is derived from the path between the OLT and one ONT. A general graph would let two of those
three describe different networks.

## 2. Auto-design

`design.synthesise(demand, opts, registry)` builds PON, active-tree and active-home-run candidates from
a list of coordinates, validates and budgets each, and ranks the survivors by fibre-metres (or by a
supplied cost model). Every build is a tree over a **routing provider**:

- **straight line** — minimum spanning tree over `distance × routeFactor`;
- **street graph** — `opts.network` (KML, polylines or `{ edges }`): each terminal is snapped to the
  nearest edge, the tree is the union of shortest paths from the root, and every span carries its
  street geometry as `route`.

The provider is named in `routeMethod`, and a terminal the graph cannot reach within `maxSnapM` makes
that candidate infeasible with the address named. The algorithms, the clustering, the cable taper and
the modelling choices are in [AUTO-DESIGN.md](AUTO-DESIGN.md). Nothing in it is random, so the same
demand always produces the same design.

## 3. A path becomes a budget

`network.designForOnt(plant, ontId, registry)` traces the path and applies these modelling choices:

| Element on the path | What it costs in the budget |
|---|---|
| A span | fibre loss = `attenuation(wavelength) × lengthM / 1000` from **its own cable spec** |
| A `closure` node | **one splice** (a through-splice as the thread passes) |
| A `splitter` node whose part spec has `termination: "spliced"` | splitter insertion loss + **one splice** on the input side |
| A `splitter` node whose part spec has `termination: "connectorised"` | splitter insertion loss + **two connectors** |
| The OLT port | **one connector** |
| The ONT | **one connector** |

That table is the whole model, and it is deliberately explicit: a design whose splitters are
connectorised is 0.5 dB worse than the same design spliced (two connectors at 0.3 dB against one
fusion splice at 0.1 dB), and the planner should say so rather than average it away.

## 4. Two verdicts, not one

A design passes only if **both** hold:

1. **Receiver headroom.** `rxPower − sensitivity ≥ marginDb` (default 3 dB), and `rxPower` is not above
   the receiver's overload point. Overload is the failure more power cannot fix, so the result also
   reports the inline pad that clears it (`attenuator: { overDb, padDb, maxPadDb, atTxDbm, fits }`, or
   `null` when the receiver is at or below its overload point) — sized at the transmitter's strongest
   launch (`atTxDbm`), because one pad has to hold a module that may run hot — and because a pad is
   ODN loss, `maxPadDb` is the point where the margin and the class budget run out.

   Overload is judged at the **minimum** launch — the worst-case loss the class verdict is built on —
   so a receiver that is over its limit only at the top of the transmitter’s window is not an overload
   failure: it reports `attenuator: null`, plus `launchWindowPad` (the same object, sized at
   `txPowerDbmMax`) and a line in `warnings` naming the launch that overdrives it. Every surface
   repeats that warning. Whether the band should fail is open in issue #5 (the launch-window verdict);
   today the engine reports it and leaves the verdict where this section puts it.
2. **The plant's own budget.** For a PON, `ODN loss ≤ class budget` (GPON B+ 28 dB, C+ 32, C++ 35;
   XG-PON N1 29, N2 31, E1 33, E2 35; XGS-PON N1 29, N2 31, E1 33, E2 35). For an active link,
   `ODN loss ≤ launch(min) − sensitivity` for the optic pair, and the route must be inside the optic's
   reach — a link can be 3 dB inside its budget and still be 60 km down a 10 km optic.

They fail independently. A link can hear fine and still be outside what the OLT vendor supports —
`test/budget-optics.test.js` has exactly that case. Verdicts are `ok`, `marginal` (passes, but with
under 2 dB above the margin or under 1 dB of class headroom) and `fail`.

A `marginal` result carries `marginalReason`: one sentence naming the figure that is tight — the slack
above the design margin, the class headroom, or both — and `null` for `ok` and `fail`, because a failure
is named by `reasons` and must not be softened into a marginal.

Every budget returns its `breakdown`: one line per fibre span, splice group, connector group and
splitter, each with a `db` value. A verdict without its arithmetic is not reviewable.

## 5. Length is not the line on the map

```
design length = route + overlength% + (splices × 30 m) + (closures × 20 m) + extra reserve
purchase      = ceil(design length / drum) × drum
```

- Overlength defaults to **3%**: cable is pulled around bends, up poles and into trays, and a
  straight-line measurement is always short.
- A **splice reserve** of 30 m per splice and a **closure reserve** of 20 m per closure are the
  lengths that have to reach the tray and come back out.
- **Drums are rounded once per cable model**, on the total. Rounding per span buys a spare drum for
  every short run on the map.
- **The drum is the cable's own when the part states one** (`parts/cable/*.json` `drumM`): a
  1-fibre flat drop ships on 800 m (the self-supporting fig-8 drop on 640 m), trunk on 2 km.
  `drumM` is optional, and a row may state none — every ADSS aerial row, both G.654.E rows
  (`g654e-txf-12` and `g654e-pureadvance-125`), the `g657a2-indoor` rungs from 24 fibres up (24, 36,
  48 and 72 today), the `g657a2-universal` 96 and 144, and the two `g657b3-indoor` rows do, each
  one's `notes` saying why — in which case the engine
  falls back to its own `drumM` option,
  **2000 m** by default. The per-model BOM row reports the figure it used as `drumM` and nothing
  else, so a 2000 m row cannot tell a stated drum from the fallback: pass `drumM` to the BOM if the
  reel matters, and enter the reel actually ordered. A drum length assumed from the trunk ladder buys
  drop cable on a drum nobody sells it on.

The BOM is per cable model, with `designM`, `drumM`, `drums`, `purchaseM` and `spareM`, plus a
per-span line so the total can be traced back to the map. The per-span line carries **metres only**:
a drum count per span would contradict the model total it sits under, which is the rounding rule
above stated as a shape.

**A span the BOM cannot price is a warning at save, not a silent zero.** Two spans are unsellable:
one whose pulled route rounds to `0.00 m` at the two decimals every figure is quoted in, and one whose
`lengthM × bundles` is `Infinity` although both fields are finite. Both are `network.validate`
**warnings**, so a plant that is still being drawn saves — the write answers `200` with the warning in
`derived.warnings` — and both are refused by `GET /api/projects/:id/bom` and named in the printed
plan's cable section (`Cable to buy unavailable: …`), so the project page cannot call healthy a plant
no purchase surface will price. One predicate decides each pair — `network.routeRoundsAwayM` and
`network.routeOverflowsM` — which is why the warning and the refusal describe the same span (gh#743,
gh#1072).

Driven on a two-node plant with one 0.004 m span, the save carries:

```
span "s1" measures 0.004 m, which rounds to 0.00 m - a span this short is saved, because a plant is
often mid-draw, but the bill of materials and the printed plan quote a route at 2 decimal places and
refuse one that rounds away, so this plant cannot be bought until the span measures at least 0.01 m:
measure the route, or delete the span
```

and `/bom` answers `400` in the BOM's own words: `span "s1" measures 0.004 m, which rounds to 0.00 m -
a span that cannot be measured is not a purchase of 0 m: measure the route before building a BOM`. The
same span with `lengthM: 1e308` over `bundles: 100000` saves with:

```
span "s1" runs 100000 cable(s) over 1e+308 m, so its route is beyond what the bill of materials can
price: the product overflows to Infinity, and a purchase order cannot carry it - a plant is saved
with a positive length, but this one cannot be bought until the span measures a route a double can
hold: correct the length or the bundles count, or delete the span
```

and `/bom` refuses it as `span "s1" runs 100000 cable(s) over 1e+308 m, so its route is beyond what this
bill of materials can price: the product overflows to Infinity, and a purchase order cannot carry it`.
`NaN` is not an overflow: it is a length that is not a finite number, refused by
`measuredLengthProblem` (§8) before any product is taken, and an unreadable `lengthM` or `bundles` is
that refusal too.

A span is one route, not always one cable. `spans[].bundles` is how many cables run it — auto-design
sets it above one when the span's fibres do not fit the largest cable in the ladder — and the purchase
and the strand ledger both count every cable, while `routeM` stays the measured route.

The ladder is the caller's list, so its ceiling is a real limit rather than a bug: when no rung in it
carries a span, `cableFor` answers with the largest one and the span is bought as parallel cables — a
216-strand trunk over a ladder topping at 144 is `2 x g652d-loose-144`, 288 fibres of cable for 216
live strands. The design does not refuse that candidate (a bundle is a legitimate purchase) and it no
longer passes over it in silence: one sentence per plant names the widest bundled span, the ladder's
largest cable and the rung to add, and supplying that rung removes both the bundle and the sentence.
Every candidate carries its own `warnings`; a candidate that lost while buying parallel cables is
named in the run's `notes`, because the winner's sentence is the only one in `best.warnings`.

Bundles multiply a **distribution or feeder** cable; a drop rung is not bundled. Drop cable is the last
leg — one cable, at or below `DROP_CABLE_MAX_M` (300 m) — and the fibre count is the rung's: a drop rung is
taken at any count it carries, because "at most two fibres" was only true while the catalogue stopped at
`g657a2-drop-2` (gh#144), and `g657a2-drop-4` now feeds a four-port tap. A span that cannot be built that
way is not bundled out of drop cable: it goes **up the ladder** to the smallest cable that carries it — a
4-fibre 100 m span on the default ladder, which names no four-fibre drop rung, selects `g652d-loose-12`, not
a refusal — and the candidate is refused by name only when the ladder has nothing bigger than its drop rung
(so the extra fibres would have to be bundled out of drop cable) or when a drop leg runs over
`DROP_CABLE_MAX_M`. `dropClassRefusals` reads those two shapes back off the plant, and the reason names the
span, the figure that left the class and the rung to add — e.g. `the cable ladder names no cable that
carries 12 fibres: g657a2-drop-2 is a 2-fibre drop cable, and a span is not built by bundling drop cable -
f-root-site-1 needs 12 fibres over 454.9 m; add a distribution cable at 12 fibres or more to the ladder`.

The chooser is auto-design's, so the rule has a second reader on a plant somebody typed in: a cable
picked by hand never passes through it, and `network.validate` **warns** instead of refusing —
`span "s2" is 300.1 m of g657a2-drop-2, a 2-fibre drop cable - drop cable is the last leg, one cable at
most 300 m, so the bill of materials prices this run on a product that is not pulled that far; use a
distribution cable of 12 fibres or more`. It names the span, the figure, the cable and the remedy, and
it stays a warning because a long rural drop is real and the bill of materials still prices it: 1000 m
of `g657a2-drop-1` validates with no errors and is bought. 300 m exactly is inside the rule; a
`g652d-loose-12` span of any length is not this check's business. `DROP_CABLE_MAX_M` and "is this a
drop" are one definition in `engine/cable-class.ts` — `engine/design.js` re-exports the figure for
`cableForSpan` and `dropClassRefusals`, and `engine/network.js` reads it for the warning, so the
chooser and the validator cannot drift apart on the number.

## 6. Strands are addressed the way the tray is

`fiber.addressFor(31)` → `{ tube: 3, fiber: 7, label: 'T03-F07', fiberColor: red, tubeColor: green }`,
because that is what is written on the tray in a closure. `fiber.parseAddress` accepts `T03-F07`,
`t3f7`, `3-7`, `3/7` and a bare strand index.

How many fibres a tube holds is a property of the **cable** (`fibersPerTube`, validated 1..24), not a
fixed twelve, and the address follows the cable the strand is in: `network.spliceTable` addresses every
row from the span's own cable part, so strand 25 is `T02-F01` in a 24-per-tube ribbon and `T03-F01` in
a 12-per-tube loose tube - two cables of different tube sizes spliced at one closure get one address
each, which is what the crew reads off the two trays. A span naming a cable the catalogue does not hold
falls back to the standard twelve rather than hiding the strand from the sheet.

A span with `bundles > 1` numbers its strands **continuously across the bundle** — 1…`fibersPerCable ×
bundles` — but a tray is per cable, so `network.spliceTable` scopes each row to the cable the strand is
in. Every row carries `cable` (1-based within the bundle), `strandInCable` (1-based within that cable)
and a cable-qualified `label`: strand 18 of `2 x g652d-loose-12` is `cable: 2`, `strandInCable: 6`,
bare `address: 'T01-F06'` and `label: 'C02/T01-F06'`. `address` stays the bare tray label because
`fiber.parseAddress` and the ledger read it; `label` is what the printed schedule shows, and on a
single-cable span the two are equal. An index past `fibersPerCable × bundles` is refused by name
(`strand index 25 is outside a 2 x 12-fibre bundle (24 fibres)`) rather than labelled cable 3 of 2. An
unknown cable model reports `cable: null` — the figure stays missing rather than guessing cable 1 — and
the row keeps the standard-twelve tray. `fiber.bundleAddressFor` is the one function the closure
sheet, the splitter tail and the web thread diagram all call, and the printed schedule shows the row's
`label`; `test/strand-bundle-address.test.js` is the sheet and `test/print-bundled-address.test.js` the
printed page.

`spans[].strands` lists the strand indices **in use** on that span. The ledger reports used, spare and
utilisation per span, and an overbooked span is **refused**, not coloured: 14 strands assigned to a
12-fibre cable is a real drum somebody cannot splice, so `network.validate` returns it as an error
(`span "s1" uses 14 strands of a 12-fibre cable`) and the save gate answers `400 the edit would leave
the plant invalid: span "s1" uses 14 strands of a 12-fibre cable`. The refusal reuses the ledger row's
own `error` sentence, so the tab and the save cannot disagree about what is overbooked;
`test/strand-overbooking-gate.test.js` is that refusal.

An absent `strands` array means *nothing in use* — spare capacity, not zero capacity. A value that is
present and not a list — `"1,2"`, `2`, `{}`, `null` — is **refused** by span and by value, because
every reader walks the list as one (`"1,2"` read as zero in the strands tab and as three in a design
run): `span "s1" has an invalid strands list "1,2" - strands is a list of the strand numbers in use,
and a value that is not a list is refused rather than read as no strands`. `PUT` answers
`400 the design does not validate` and `/ops` answers `400 the edit would leave the plant invalid:`
with that sentence.

The order of the array is not an order. Every sheet Glassforge prints walks a span's strands **ascending
by strand index** (`carriedStrands` in `engine/network.js`), so `strands: [12, 3, 1]` is the same span as
`[1, 3, 12]`: the splitter prints `T01-F01`, `T01-F03`, `T01-F12` and a closure prints that cable's
rows in the same order, while the splitter's ports run `P1` on the lowest fibre rather than `P1` on the
first index the array happens to hold (gh#791). `validate` neither refuses nor warns about the order - the indices are a
set - but a port number only means something when the sheet numbers it in the cable's own order: the
same ascending strand index `fiber.bundleAddressFor` writes into the tray label.

## 7. Projects and undo

`engine/project.js` is pure data in, pure data out: `apply(project, op)` returns `{ project }` — a
**new** project, with the input it was given left untouched — and a refused edit returns `{ error }`
with a reason and no project. Unwrap the field, not the return: `applied.project` is the state and
`applied.error` is the refusal, which is how the `/ops` handler in `server/index.js` tells them apart.

History keeps the last **50** states. `undo(project)` pops one and returns `{ project, undone }`, the
`undone` entry being the history step it took back (`null` when there was nothing left to undo, and
the project comes back unchanged), so the fifty-first edit is the one that becomes permanent. The
server persists projects as JSON under `GF_DATA/projects/<id>.json`, written to a temp file and
renamed.

## 8. What the engine refuses to guess

- A cable with no attenuation figure at the requested wavelength → **error**, never zero.
- A GPON OLT with an XGS-PON ONT → **error** from the budget, not from `network.validate`, which
  checks plant structure and capacity and says nothing about PON family. The refusal is
  `budget.opticalBudget`'s: `the OLT is gpon and the ONT is xgs-pon - they cannot share a PON`
  (`engine/budget.js`, the `olt.pon !== ont.pon` guard at the top of `opticalBudget` - named by symbol
  rather than by line, because a line number rots on the next edit that moves it). A plant that mixes
  them validates clean and fails at budget time.
- Two optics of different rates or wavelengths → **error**; they cannot form a link.
- A splitter in an active plant, or a transceiver at the customer end of a PON → **error**.
- An unknown part model → **error** naming the models that do exist, up to eight of them in plain
  string order (`g652d-loose-144` sorts before `g652d-loose-24`), then `, ...` when the catalogue holds
  more. `require('./engine/parts').createRegistry().get('cable', 'nope-9000')` answers
  `unknown cable model "nope-9000" - known models: atlas-lite-airblown-12, atlas-lite-airblown-24,
  g652d-adss-12, g652d-adss-144, g652d-adss-192, g652d-adss-216, g652d-adss-24, g652d-adss-288, ...`
  — the list is the catalogue's, so it moves when a cable is added: the eight are the first eight in
  string order, the duct `atlas-lite-airblown-*` rungs sort ahead of the aerial `g652d-adss-*` ones and
  those ahead of the loose-tube `g652d-loose-*` ones, and a cable that sorts inside the eight pushes the
  eighth out rather than being appended — `g652d-adss-192` did exactly that when it landed, sorting
  between `-144` and `-216` and pushing `g652d-adss-36` out of this quote. The quote is a snapshot of
  the catalogue, not a rule: re-run the call above to read today's eight. No catalogue total is
  written here on purpose — the next cable moves it, and `node scripts/count-parts.js` prints it (the
  same total decides whether the `, ...` appears at all). An empty catalogue for that kind says so
  instead: `unknown cable model "nope" - the cable catalogue is empty`.
- A split ratio beyond the OLT's `maxSplitRatio` → **error**.
- **A plant that spends more PON ports than its OLT has → error.** A port is one fibre leaving the
  OLT, and it ends on a splitter's input or on a customer fed straight from the OLT: a second splitter
  fed by the first one's output rides its parent's port, and a customer behind a splitter or an
  enclosure is that node's output. `capacity().ponPorts` counts it, and nine splitter sites on an
  eight-port `gpon-c-plus-8` answer `the plant needs 9 PON port(s) - 9 splitter sites, one fibre each -
  but gpon-c-plus-8 has 8: ...`, with nine home-run ONTs reading `9 customers fed straight from the
  OLT` in place of the first term (gh#636, gh#1087). Before both fixes the save gate accepted a plant
  whose fibre landed on no port, while `engine/design.js` refused the same topology by name.
- **A closure that fans more customers than its feeder carries → error.** A box is not a splitter: a
  `nap-16` with sixteen drops and no `splitter` node on its path needs sixteen fibres from the OLT, and
  a 12-fibre feeder cannot carry them however the chassis is drawn. `capacity()` adds the fibres on the
  cable that enters the box (× `bundles`, and across both cables when two enter it) and refuses K drops
  on fewer than K fibres: `closure "NAP 1" (nap) fans 16 customers onto a 12-fibre feeder
  (g652d-loose-12) with no splitter on the path: 16 drops need 16 fibres from the OLT and the cable
  carries 12, so the plant cannot be built as drawn - draw the splitter as its own node on a short tail
  from this closure, so one fibre serves the branch, or feed the box from a cable with at least 16
  fibres` (gh#1102). The gate is the fibre count, not the presence of a box: twelve drops on a 12-fibre
  feeder are twelve direct fibres and validate clean, and a box behind a splitter is the cassette's
  outputs, counted at that site. **The count does not stop at the next box.** A downstream box is
  transparent to the fibre count: its drops are fibres of their own the whole way back, so they load
  the feeder of every box above them and not only the one they land on. OLT → 200 m of
  `g657a2-drop-4` → Box A → 150 m of `g652d-loose-12` → Box B → twelve 40 m drops answers `closure
  "Box A" (A) fans 12 customers onto a 4-fibre feeder (g657a2-drop-4) with no splitter on the path:
  12 drops need 12 fibres from the OLT and the cable carries 4, ...` although Box A holds no drop of
  its own, where the same chain on a 12-fibre spine validates clean; a splitter still ends the walk,
  because its outputs share the one fibre that feeds it (gh#1138). Like the two rules above it is a
  `capacity.problems` entry, so a `PUT` answers `400 the design does not validate`.
- **A span's `lengthM` is refused by the value that arrived**, and missing is only one of the states.
  A key absent, `null` or `0` is `span "s1" has no measured length - measure the route in metres`;
  `"300"` is `span "s1" has measured length "300", which is not a number of metres - the quotes are
  the fault, not a missing route`; `-5` is `span "s1" has measured length -5 - a route runs forward
  from where it starts, so a negative is not a distance in metres`; a boolean, object or list is
  `... which is not a number of metres - a length is a number, and this is not one`; and `NaN` or
  `Infinity` is `... which is not a finite number of metres - a length is a finite distance`.
  One helper writes the sentence for the three readers that run on a stored file —
  `network.measuredLengthProblem`, used by `network.validate` (the project page and a `PUT`),
  `length.billOfMaterials` and the `/bom` pre-scan in `server/index.js` — so the `PUT`'s `400 the
  design does not validate`, the `/bom` `400` and the printed plan cannot describe one span
  differently. Zero counts as missing because a span that covers no ground cannot be priced, and
  `"300"` is a route in metres sent as text rather than a route nobody measured: answering it with
  "no measured length" told the caller to measure a route they had already drawn (gh#517). The edit
  that writes the span refuses the same values before anything is stored, in its own words
  (`engine/project.js`, `add-span`): `span.lengthM is required - the measured route in metres, which
  the bill of materials prices` when the key is absent, and `span.lengthM must be a positive number
  of metres, got -5` for every value that is present and unreadable.
- **A node or span field the model does not read is refused by name when it is a near miss of one it
  does.** `span "s1" carries a field "bundle" this model does not read - did you mean "bundles"? A
  field the engine ignores is a setting that never arrives, so it is refused rather than stored; a span
  carries id, from, to, cable, lengthM, strands, splices, closures, bundles, dropReserveM, purpose,
  route, feedsOnts, feedsSplitters.` A span holding `bundle: 3` validated clean while `/bom` bought one
  cable of the three the caller asked for (gh#667). The two field lists live beside `validate` in
  `engine/network.js` (`NODE_FIELDS`, `SPAN_FIELDS`), so every writer refuses the same key: `PUT`
  answers `400 the design does not validate`, `/ops` refuses its own copy of it in its own words, and a
  hand-edited project file is reported under `derived.errors` by `GET /api/projects/:id`. The gate is
  narrow on purpose — a key with no suggestion (`siteNote`) is stored, because a project file may carry
  bookkeeping the model does not read — and it guards the write, not the read: `/bom` still prices a
  hand-edited file that holds the key. A key need not be a spelling slip to be one of these:
  `fibers`/`fibres` resolve to a span's `strands` and `cableModel` to its `cable`, because the
  catalogue's own `fiberCount` and `fibersPerTube` teach the wrong word, and the synonym is consulted
  only when the field it names is in the list being checked (a budget design has no `strands`, so it
  still ignores `fibres`, and singular `fiber`/`fibre` passes as a count or a glass grade) (gh#678).
  `test/validate-near-miss-field.test.js` is that gate.
- **A design field carried inside a span is refused, spelled right or not.** A design charges its
  `splices`, `connectors`, `splitters` and `thirdParty` once for the whole path and a design span is
  `{ cable, lengthM }`, while a **plant** span carries its own `splices` and `closures` (§5) - so a span
  lifted out of a saved project parses, budgets and reads complete with the loss it names left out of
  the verdict: 9 km between two 10G-LR optics with `"splices": 8` and `"connectors": 2` on the span
  budgeted ODN 3.15 dB and `marginal`, where the same counts beside the design budget 4.55 dB and
  `fail` (gh#784). `designFields.assertDesignFieldsNotOnSpans` (`engine/design-fields.ts`) refuses it
  from both `opticalBudget` and `pointToPoint` with one wording - `the PON budget reads "splices" at the
  design level, not on a span (design.spans[0] carries it as 8)` - a near miss there (`splice`) is
  refused with the field it meant and where it belongs, and a copied plant span's bookkeeping (`id`,
  `from`, `to`, `purpose`, `strands`, `bundles`, `closures`) is still ignored, because a closure count
  is a cable reserve and not a figure a budget reads at either level.

- **A count on a design list entry is refused by entry and key.** `spans`, `splices`, `splitters` and
  `thirdParty` are each read once along the path, so "two of these" is two entries: a `count` (or `qty`,
  `quantity`) on an entry was dropped without a word, and one entry with `count: 2` answered the 1:64
  path (ODN 25.90 dB) where two entries answer 1:4096 and 46.40 dB — a whole splitter missing from the
  figure. `count: 1` still passes, because it agrees with the single entry it describes, and a link's
  lease is refused through `thirdParty` in its own words (`a leased segment is one element of the ODN
  path`). The field that means "several cables on this run" is a **plant** span's `bundles`, never a
  budget entry's `count` (gh#943).

The rule behind all of those: a planner that invents a plausible number produces a design that fails on
site, weeks later, where the cost is a crew and a drum of cable rather than a stack trace.

## 9. A link is a circuit, not a plant

A site-to-site link has two sites, an optic at each end, and (normally) two legs that must not share
duct. It is deliberately **not** modelled as a plant: two paths between the same pair of nodes is a
cycle, and §1 says a plant is a tree with one head-end. `link.design` returns a circuit instead:

- **every leg is measured on the supplied graph** (`street.diversePaths`), never by a straight line
  while a graph is present, and each leg keeps its street geometry as `route`;
- **a coincident pair has one leg.** When both sites snap to the same node of the graph — two buildings
  across one street, their drops landing in the same chamber - there is no duct between them to route,
  so `street.diversePaths` is not called (its refusal of two identical points is a guard on its own
  API, not a verdict on this link). The design is `legs: [{ "id": "a" }]` with `routedM: 0`,
  `diversity.method: "coincident"` and `achieved: false`; the chamber is the joint, so the two drops
  splice there (`splices: 2`, one closure) and `ownM` is the two drops;
- **the pair is the minimum-cost edge-disjoint pair** the graph allows (Suurballe); when it allows
  none but a second distinct route exists, the second leg is the path that shares the fewest metres —
  with every shared segment reported and its metres, because "diverse except 180 m at the building
  entry" is the true answer — and when the graph offers only one route the circuit is **one** leg
  (`diversity.method: "single-route"`, `sharedM: null`), not that route bought twice;
- **a shared joint is reported beside the shared metres.** Edge-disjoint legs can still meet in one
  chamber — two ducts on either side of one manhole, or a side street drawn from the middle of the
  main road, which `planarize` correctly turns into a junction — and one excavation there takes out
  both legs. `diversity.sharedNodes` names those interior vertices (the two sites are excluded) and a
  protected pair that still has one is **not** `achieved`, however clean the metre count reads;
- **each leg is budgeted separately** by `budget.pointToPoint`: reach, loss budget and overload are
  three verdicts per leg, and a reason is prefixed with the leg it belongs to;
- **a leased segment is fibre somebody else owns**: its stated length and loss are charged to the
  budget of the leg it rides and to the cost, and it never appears in the cable metres. A segment
  assigned to a leg the design did not build is reported as unattached (`attached: false`, summed in
  the `unattached*` fields), charged to nothing and bought by nobody — the light never enters it. A
  leased loss that is missing is an error, not a zero — §8 applies to rented fibre exactly as it
  applies to bought fibre.

A cable is bought for every leg the design built, because a protected circuit is two fibre paths; a
coincident pair built one leg, and is quoted one cable. Nothing here changes the PON or active-tree
paths: they share `computeOdn`, so a loss is computed once, in one place.
