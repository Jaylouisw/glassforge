# Glossary

The vocabulary Glassforge uses. Terms are defined as the code defines them; where the code and this file
disagree, the code is the truth and this file is a bug.

## Networks and plant

**ODN** — optical distribution network. Everything between the active equipment at the head end and the
customer's ONT: cable, closures, splices, connectors, splitters.

**Plant** — the tree the engine designs: nodes joined by spans, each node a type (`olt`, `headend`,
`splitter`, `closure`, `ont`).

**Customer end** — the `ont` node where a drop terminates, and a leaf: the model is an ONT on a PON
and a `transceiver` on an active network, but the node type is `ont` in both. A span that leaves one is
a contradiction, refused by name (SPEC §1), because a plant drawn *through* a customer is where a
chained ninth customer on a 1:8 spends one port while nine budgets answer `ok` (gh#308).

**Span** — one cable run between two nodes, with a `lengthM` and a `purpose`: `feeder`, `distribution`,
`drop`, `splitter-tail` (a 1 m tail into a splitter site), `tree` (an auto-design tree edge),
`home-run` (one active cable per customer) or `link` (a leg of a site-to-site circuit, from
`engine/link.js`).

**Bundles** — how many cables run one span. A span is one route, not always one cable: when the
fibres it carries do not fit the largest cable in the ladder, auto-design sets `bundles` to the number
of cables needed (160 fibres over a 144-fibre ladder is two), and the cable purchase and the strand
ledger count every one of them. Absent means one; `0` and fractions are a contradiction, refused by
the validator and by the BOM by span and by field.

Bundling buys **distribution or feeder cable, never a drop rung**. Drop cable is the last leg: one
cable, at or below `DROP_CABLE_MAX_M` (300 m, `engine/cable-class.ts`), at whatever fibre count its rung
carries (`g657a2-drop-4` is a drop rung too — "at most two fibres" described the catalogue, not the
rule). A span that cannot be built that way goes **up the ladder** to the smallest cable that carries
it (a 4-fibre 100 m span on the default ladder is `g652d-loose-12`, not a refusal), and is refused by
name only when the ladder has nothing bigger than its drop rung, or when a drop leg is over 300 m —
the `dropClassRefusals` check in `engine/design.js` reads both shapes off the plant and names the
rung to add.

**Head end** — where the provider's signal starts. `olt` for a PON, `headend` for an active
point-to-point or active-over-tree design. The root node type selects the budget that is applied.

**Splitter site** — a closure that holds a splitter, reached by a 1 m **splitter tail** so a feeder
cable passing three sites is not mistaken for three cascaded splitters.

**Splitter ports** — a cassette's output count is its ratio: a 1:8 PLC has eight. A splitter **node**
may echo that figure as `ratio` (a `null`, or no key, means "not set"), and a node whose figure
disagrees with its part is a contradiction refused by name rather than ignored — nothing on the path
reads the node, so the alternative is a file that says 1:16 budgeted as 1:8 (SPEC §1). A port is one
fibre, so ports are counted **per site** in fibres: one per ONT below that splitter, one per downstream
splitter (where the count stops, so a downstream splitter costs its parent one port however many ONTs
sit behind it — the cascade rule one level down). Counting cabled branches instead read a site whose
customers share one distribution cable — eight ONTs on one span — as "1 of 8 used". More fibres than
ports is a contradiction (an error, not a warning): a ninth customer on a 1:8 is a fibre with nowhere
to go, whether it arrives on its own drop or as another strand of the cable the other eight share. A
strand listed on a cable with no ONT behind it is spare and spends no port. `capacity().splitterPorts`
reports each site as `{ node, name, model, ratio, portsUsed, overbooked }`, and the overbooked ones
also appear in `problems`, which `validate` turns into errors.

**Cascade** — the end-to-end split ratio of the deepest root-to-leaf path: the ratios of the
splitters on that one path multiplied together, so two 1:8 splitters in line read as
`splitterCascade: 64`. It is not the product of every splitter in the plant — six 1:8 splitters on six
separate branches are six 1:8 paths, not 1:262144 — and it is not a count of splitters. On a plant's
`capacity()` result the exposed field is **`splitterCascade`**; `maxCascade` is the local
variable inside `engine/network.js` that computes it and is not part of any returned object. Report
`splitterCascade`, read `maxCascade` only if you are editing that file.

## Money and cable

**Fibre-metres** — length × fibre count. The design objective: cable is priced roughly with fibre count,
so 24 fibres × 1 km is not the same purchase as 24 runs of 1 fibre × 1 km.

**Cable-to-buy** — every span resolved onto a purchasable cable part, with the drum lengths and the
total metres.

**Cost** — the money objective auto-design ranks by when the caller supplies a `costs` model. Cable is
priced on the **purchased** metres (`purchaseM`: the drums the BOM buys, rounded once per model), not on
`designM`, because the metres nobody sells are metres somebody pays for; `splice`, `closure` and
`splitter` are per-unit prices. `metrics.costBreakdown` reports the four terms and their sum, so a
ranked-by-money verdict is reviewable like a budget.

**Splice schedule** — the sheet a crew works from: every strand arriving on each cable, its TIA-598
address and colour, and how it is terminated (`via`): `splice` at a closure, naming the strand on the
other side (`splicedTo`); `parked` when it arrives and leaves on no cable; `splitter-input` and
`splitter-port` (with a 1-based `port`) at a splitter, where nothing is joined across the split —
the feeder fibre terminates on the splitter and the fibres below it leave from numbered ports. The
numbering is the cassette's ratio, not the length of the list: a 1:8 with a stocked 12-fibre cable
off it prints `P1`–`P8` and parks the four spare fibres, because a ninth port is a port the device
does not have — at a splitter `parked` is a fibre on the cable that terminates on nothing there
(gh#786). Built from the same `span.strands` the strand ledger counts, and walked in **fibre order**:
a span whose `strands` array lists `[12, 3, 1]` prints `T01-F01`, `T01-F03`, `T01-F12` and puts `P1` on
the lowest fibre, never on the first index the array happens to hold, so the splitter and the closure
at the two ends of one span print that cable's rows in one order (gh#791).

**Splice event** — one splice on the path the light takes, which is what a budget charges: a strand
crosses a joint once, however many strands the cable carries (SPEC §3 says a closure node is one
splice). The crew's count at the same joint is one splice per strand — `splicesPerJoint`, default
`fibres` — and a link reports the two separately as `legs[].spliceEvents` (the event) and
`legs[].splices` (the crew's count, which `bom.splices` sums). Charging the crew's count as loss put
24 splices on one joint of a 24-fibre leg.

**Strand address** — a strand named the way the tray is: `T03-F07` is tube 3, fibre 7 (`fiber.addressFor`,
`fiber.parseAddress`). The tube size is the **cable's** `fibersPerTube` (1..24, validated), so the same
strand index has a different address in a 24-per-tube ribbon than in a 12-per-tube loose tube, and
`network.spliceTable` derives each row's address from the span's own cable. A span naming an unknown
cable model is addressed at the standard twelve rather than dropped from the sheet, and its rows report
`cable: null` rather than inventing cable 1.

On a span with `bundles > 1` the strand index runs across the whole bundle while a tray does not, so
each splice row is scoped to its cable: `cable` (1-based within the bundle), `strandInCable` (1-based
within that cable) and `label`, the cable-qualified tray address (`C02/T01-F06`). `address` stays the
bare tray label (`T01-F06`) for `fiber.parseAddress` and the ledger, while `label` is what the printed
schedule shows; on a single-cable span the two are equal. An index past `fibersPerCable × bundles` is
refused by name (`strand index 25 is outside a 2 x 12-fibre bundle (24 fibres)`), never labelled a cable
that does not exist.

**Drop cable** — the last-leg product, which the catalogue marks with `use: ["drop"]` rather than by its
fibre count: `g657a2-drop-1`, `-2` and `-4` all ship, and a drop rung is taken at any count it carries,
only at or below `DROP_CABLE_MAX_M` (300 m). The rung must be in the caller's ladder: `DEFAULT_LADDER`
lists the 1- and 2-fibre rungs and not `g657a2-drop-4`, so a four-fibre short span is 12-fibre loose tube
until that rung is stocked (open in gh#155). Anything longer goes to the ladder's 12-fibre floor whatever
the fibre count. That is the **chooser**; a span whose cable was picked by hand never reaches it, so
`network.validate` warns for a saved span over the limit rather than refusing it (SPEC §5).

**Part** — a catalogue entry under `parts/<kind>/<model>.json`, carrying its figures, a `sourceUrl` and
`notes` saying where each figure came from.

## Routing

**Street graph** — the imported geometry (KML, KMZ or a plain edge list) that fibres are routed along.

**Snap** — projecting a property or a site onto the nearest point of the nearest street edge, splitting
that edge at the projection so the connection is real.

**Join tolerance** — the distance within which two vertices are treated as the same junction: 1.5 m
(`DEFAULT_JOIN_M`), because a line drawn in one program and a line drawn in another rarely shares an
endpoint exactly. It merges coincident geometry and that is all it does: a side street drawn *from* a
point on the main road shares no vertex with it, so the tolerance alone leaves the graph in two
components and every property on the side street is unreachable. `street.planarize` is what splits the
main road under the side street’s endpoint, and `street.buildGraph` calls it — see **Planarise** and
ADR 0002.

**Crossing (X-junction)** — two lines that intersect between their own vertices. It becomes a node on
both, because two roads at grade meet; a grade-separated crossing has to be offset in the import, since
the geometry carries no level.

**Planarise** — make every place one line meets another a vertex on both: vertices that fall inside an
edge, then transversal crossings. Until a graph is planarised, a road drawn across another is a second
component and everything on it is "not on the street network".

**routeMethod** — how a run's length was measured: `street-graph (N edges, X km)` when it
walked the geometry, `straight-line x<routeFactor>` when no network was supplied (`straight-line x1.2`
at the default factor, `straight-line x1.35` at 1.35 — the number is the factor, not the letter `N`). A
street-routed design never reports a straight line without saying so, and every `runs[]` entry carries
the same string as its own `method`.

**Route factor** — the multiplier applied to straight-line distance when there is no geometry to walk.

**Diversity** — for a two-site link, how much of the second leg shares geometry with the first, reported
in metres and naming every shared segment, plus the **shared joints**: interior vertices both legs pass
through (`sharedNodes`, by coordinate). Edge-disjoint legs can still meet in one chamber, and 0 m shared
with a shared joint is not a diverse pair - `achieved` requires an empty joint list. A third-party
segment is a leased circuit: it carries a stated length and loss, and stays out of the cable-to-buy.
`method` is the string that says how the pair was found: `suurballe` (the minimum-cost edge-disjoint
pair, the answer whenever the graph has one), `fewest-shared-metres` (no disjoint pair, but a second
distinct route, so the second leg is the one that shares the least), `coincident` (both sites snapped to one node —
**Coincident pair**, below), `shortest-path` (a `protection: "single"` request, which builds the first
route and no second), `straight-line` (no graph supplied) and `single-route` (no disjoint pair and no
distinct second route at all: the corridor is one leg, `sharedM` is `null` — one leg has no
second leg to share with, and it is bought once — gh#497).
`protection.method` mirrors `diversity.method` on the circuit.

**Coincident pair** — both sites snap to one node of the network: two buildings across a street whose
drops land in the same chamber. There is no duct run between them, so the link has **one** leg
(`routedM: 0`, `ownM` the two drops), `diversity.method` is `"coincident"`, `legs` is 1 and `achieved`
is false. The chamber is the joint the two drops splice in, so the cable is the two drops, bought once.

## Links and circuits

**Circuit** — a site-to-site link (`link.design`, `POST /api/design/link`): two sites, an optic at each
end, no splitter and no ONT. Deliberately not a plant: two paths between the same pair of nodes is a
cycle, and a plant is a tree. The response says `mode: "link"`.

**Leg** — one of the circuit's routes between the sites, `legs[].id` `"a"` or `"b"` (labelled
`A-leg` / `B-leg`). Each leg is budgeted on its own with `budget.pointToPoint`, so a circuit whose legs
are asymmetric gets two verdicts, never an average. A leased segment is assigned to a leg with
`leg: "a" | "b" | "both"`. A coincident pair has one leg, `"a"`.

**Attached lease** — a third-party segment whose leg the circuit actually built (`attached: true`).
Only an attached lease is charged to a leg's budget, counted in `lengthM` and in `thirdParty.totalM`,
and costed. A segment on an unbuilt leg — the B-leg of a `single`-protection circuit, or of one the
graph only gave one route — is `attached: false` and summed in the `unattached*` fields, because no
budget crosses it and nobody buys it.

**Protection** — whether the circuit is protected: `protection.requested` is `"diverse"` (default) or
`"single"`, and `protection.legs` is how many legs the circuit **built** - the graph's pair under
`diverse`, exactly one under `single` - so 1 means unprotected and, on a `single` request, says nothing
about the duct: asked for one leg on the grid that gives two edge-disjoint legs under the default, the
sentence claimed "the graph offers a single route" until gh#118. `diversity.sentence` names what decided
a one-leg circuit - the `"single"` request, a coincident pair, a graph the router could only draw
one route on, or no graph at all. `protection.achieved` is true only when `diversity.sharedM` is 0 (no duct and no site drop is
on both legs), no leased segment is assigned to `both` legs, and `diversity.sharedNodes` is empty — zero
shared metres with one chamber on both legs is not a protected pair (see **Diversity**).

**Attenuator (pad)** — an inline loss fitted because the receiver is *too loud*: `attenuator` on a
budget result, `null` when the receiver is at or below its overload point. `overDb` is how far above
overload the receiver lands with the transmitter at `atTxDbm`, the top of its launch window unless the
request pinned `txDbm`; `padDb` the smallest whole-dB pad that clears it; and `maxPadDb` the most the
design margin and the class budget can absorb, because a pad is ODN loss like any other.

**Launch-window pad** — the pad a design needs when the receiver is inside its overload point at the
bottom of the transmitter’s window and over it at the top: `launchWindowPad` on a budget result, the
same `{ overDb, padDb, maxPadDb, atTxDbm, fits }` object as `attenuator` and never set with it. The
band is ordinary — a C+ card’s +3..+7 dBm window against a −8 dBm ONT overload puts every ODN
between 11 and 15 dB in it — so the verdict is not moved and the design says so in `warnings`, in
the printed plan and in a synthesised plan’s `metrics.launchWindowOnts`. Whether the band should
fail is open in issue #5 (the launch-window verdict).

**`routedM` / `ownM` / `lengthM`** — the same leg measured three ways, because they answer three
different questions: `routedM` is what the graph measured between the two snapped site nodes;
`spurM` is the site-to-edge drops; `ownM` is `routedM + spurM` — the cable you buy, and what the BOM
carries; `lengthM` is `ownM + leasedM`, everything the light travels along. A leased segment that
rides a built leg moves `lengthM` and the budget, never `ownM` and never `bom.cableM`; a lease on a leg
the circuit did not build moves none of them.

## Design and refusal

**Demand** — the address list a design is synthesised from (CSV or JSON, header by name, latitude and
longitude required).

**Synthesis** — choosing a topology (PON, active over tree, active home run) and producing the plant,
the budgets and the bill of materials for a demand.

**Refusal** — an explicit rejection that names the address or the row responsible. The alternative — a
straight line drawn to a property that has no route — is never acceptable.

**Near-miss field** — a key on a budget design, a cable calculation, a link request or a stored node or
span that the engine does not read but that names one it does:
`splitter` for `splitters`, `margin` for `marginDb`, `headend` for `headEnd`, one letter out, two
letters the wrong way round (`marignDb`), or another word for the same field: `fibers` or `fibres`
for a span's `strands`, `cableModel` for its `cable`, because every cable publishes `fiberCount` and
`fibersPerTube`, so that is the spelling a caller has in front of them. The synonym fires only when
the field it names is in the list being checked: `fibres` on a budget design, whose fields have no
`strands`, is a caller's own key and still passes, and singular `fiber`/`fibre` stays out because on
a span it is as likely a count or a glass grade (gh#678).
`designFields.assertKnownFields` (`engine/design-fields.ts`) refuses it before any loss is computed
and names the field that was meant, because a silently ignored key removes the loss it names: a 1:8
splitter sent as `splitter` budgeted a 15 km GPON B+ ODN at 4.3 dB instead of 14.8 dB, and the
verdict was computed on fibre that will not light. A key that is not a near miss — `name`, `notes`, a
caller's own bookkeeping — is still ignored, because refusing it would refuse a caller who is not
wrong — with one exception a reader cannot guess, because it is a figure the engine can check rather
than a spelling: a splitter node's `ratio` is read and compared with its part's, so `ratio: 16` beside
a 1:8 cassette is refused (SPEC §1). The same rule guards the cable calculation's options, the bill of
materials', the design's own top-level options and its `costs` price list (a `spliter` there is
refused by name, gh#765), and the site-to-site link's options (`engine/link.js`
`LINK_OPTION_FIELDS`), each against its own list — and, since gh#667, the fields a **node and a span**
carry (`engine/network.js` `NODE_FIELDS`, `SPAN_FIELDS`, refused by `network.validate`), so `bundle`
for `bundles` is refused on the way into a stored project, not only on a design — and, since gh#914, the
**envelope** of the two endpoints a demand arrives in: `POST /api/import/demand` reads its rows under
`demand` or the aliases `csv` and `text`, and `POST /api/design/synthesise` reads `demand` and
`applyToProject`, so a body sent as `{"demnd": …}` is answered
`POST /api/import/demand does not read the field "demnd" - did you mean "demand"? …` rather than the
`demand is required` that blamed the caller for a field the body held. Over HTTP it is a `400` from
`POST /api/design/budget`, `/api/design/length`, `/api/design/synthesise`, `/api/design/link` and
`/api/import/demand`, and `400 the design does not validate` from `PUT /api/projects/:id`.
