# The parts catalogue

One JSON file per part: `parts/<kind>/<model>.json`. The `model` field must equal the filename, and
the `kind` must equal the directory. Adding a part is a file, not a code change.

`node scripts/audit-parts.js` prints what loaded and what the validator thinks; `npm test` refuses an
invalid part.

## Common fields

| Field | Required | Meaning |
|---|---|---|
| `kind` | yes | `cable`, `splitter`, `olt`, `ont`, `transceiver`, `closure`, `connector`, `splice` |
| `model` | yes | lowercase slug, unique, equal to the filename |
| `label` | yes | what a user picks from a list |
| `vendor` | no | `generic` for a standards-derived part |
| `tags` | no | free-text search terms |
| `sourceUrl` | see below | where the figures came from |
| `notes` | no | the caveat a reader needs (e.g. "typical, not a datasheet") |

`sourceUrl` is **required** for `cable`, `splitter`, `olt`, `ont` and `transceiver`: those carry the
figures a verdict depends on. It is optional for `closure`, `connector` and `splice`, but a part without one should say
in `notes` where its number came from.

## cable

```json
{
  "kind": "cable", "model": "g652d-loose-24", "label": "Prysmian UCFIBRE stranded loose tube 24F (SM2D), G.652.D",
  "fiberCount": 24, "fibersPerTube": 12, "construction": "loose-tube",
  "fiberStandard": "G.652.D", "use": ["feeder", "distribution"], "drumM": 2000,
  "attenuationDbPerKm": { "1270": 0.47, "1310": 0.35, "1330": 0.40, "1490": 0.22, "1550": 0.21 }
}
```

- `fiberCount` 1..3456; `fibersPerTube` 1..24 (12 for a standard loose tube, 12 per ribbon).
- `attenuationDbPerKm`: any of `1270`, `1310`, `1330`, `1490`, `1550` (at least one), each in (0, 2] dB/km;
  `1270`/`1330` are the O-band pair a single-fibre BiDi circuit budgets at. **A window with
  no figure is a window the engine refuses to budget**, by design.
- `use`: `feeder`, `distribution`, `drop`, `indoor`.
- `construction`: `loose-tube`, `ribbon`, `tight-buffer`.
- `drumM` is **optional**, an integer 1..10000 metres: the drum the BOM rounds this model up to. A part
  that states none leaves the engine's own `drumM` option (default 2000 m) to be used, and the BOM row
  still reports a `drumM`, so the row alone cannot tell a stated drum from the fallback. `0` is not a
  part field — the validator refuses it; a cut reel is the caller's `drumM: 0` option.

## splitter

```json
{
  "kind": "splitter", "model": "plc-1x8-sca", "label": "PLC 1x8 SC/APC",
  "ratio": 8, "splitLossDb": 9.03, "excessLossDb": 1.47,
  "termination": "spliced", "technology": "plc"
}
```

- `ratio` must be a power of two from 2 to 128.
- `splitLossDb` defaults to `10 × log10(ratio)`; if given and more than 0.15 dB from that, the
  validator warns — the split is physics, the excess is the part.
- `excessLossDb` is required, 0..3.
- `uniformityDb` is optional, a number in [0, 4] dB: the datasheet's maximum difference between the
  splitter's output ports. It is recorded, not charged — the loss a budget applies is `splitLossDb`
  alone, so two 1:8 cassettes that differ only in `uniformityDb` (0.2 against 2.0) design the same
  ODN — and a part that states none is valid. Out of range it is an error:
  `uniformityDb must be a number in [0, 4]`.
- `termination`: `spliced` (cassette arrives with pigtails to splice, costs one splice) or
  `connectorised` (costs two connectors). This changes the budget by ~0.5–0.6 dB, so it is not a
  cosmetic field.

## olt

```json
{
  "kind": "olt", "model": "gpon-c-plus-8", "label": "GPON OLT class C+, 8 ports",
  "pon": "gpon", "class": "C+",
  "txPowerDbmMin": 3, "txPowerDbmMax": 7,
  "rxSensitivityDbm": -32, "rxOverloadDbm": -12,
  "budgetDb": 32, "ports": 8, "maxSplitRatio": 128
}
```

The example is `parts/olt/gpon-c-plus-8.json`, field for field: `test/parts-doc-examples.test.js`
parses every ```json block on this page and fails when a figure disagrees with the part it names, which
is how the -30/-8 class B+ pair above was caught still sitting here after the part was corrected.

- `pon`: `gpon`, `xg-pon`, `xgs-pon`. `class` must have a published budget; `budgetDb` that differs by
  more than 0.5 dB from the published figure warns.
- `ports` and `maxSplitRatio` are what the capacity check uses, and `ports` bounds the plant three
  ways: an ONT count beyond `ports × maxSplitRatio` is an error, a splitter cascade beyond
  `maxSplitRatio` is too, and so is **a plant that spends more PON ports than the OLT has**. A PON
  port is one fibre leaving the OLT, and it ends on a splitter's input or on a customer fed straight
  from the OLT; a second splitter fed by the first one's output rides its parent's port, and a
  customer behind a splitter or an enclosure is that node's output rather than a port. `capacity()`
  reports the figure as `ponPorts`, and more of them than `ports` is a `capacity.problems` entry - an
  error, so the save is refused. Measured on an eight-port `gpon-c-plus-8`: nine splitter sites answer
  `the plant needs 9 PON port(s) - 9 splitter sites, one fibre each - but gpon-c-plus-8 has 8: ...`,
  and nine ONTs each on its own span from the OLT the same sentence with
  `9 customers fed straight from the OLT` (gh#636, gh#1087).

## ont

```json
{
  "kind": "ont", "model": "gpon-ont-4ge", "label": "GPON ONT class C+ 4x GE",
  "pon": "gpon", "txPowerDbmMin": 0.5, "txPowerDbmMax": 5,
  "rxSensitivityDbm": -30, "rxOverloadDbm": -8, "ports": { "ge": 4 }
}
```

`pon` must match the OLT's, or the engine refuses the pair. Sensitivity must be below overload.

## transceiver

An optic: the two ends of an active (point-to-point) link. This is what an active design is budgeted
against, instead of a PON class.

```json
{
  "kind": "transceiver", "model": "sfp-plus-10g-lr-10km", "label": "SFP+ 10GBASE-LR 10 km",
  "speedMbps": 10000, "wavelengthNm": 1310, "reachM": 10000,
  "txPowerDbmMin": -8.2, "txPowerDbmMax": 0.5,
  "rxSensitivityDbm": -14.4, "rxOverloadDbm": 0.5,
  "polish": "upc"
}
```

The window is **one of two shapes, never both**:

- duplex - `wavelengthNm`, launched and heard both ways (the example above);
- single-fibre (BiDi) - `txWavelengthNm` and `rxWavelengthNm` instead, never beside `wavelengthNm`.
  1000BASE-BX10-U transmits 1310 nm and receives 1490 nm, its `-D` partner does the reverse, and both
  ride one strand. A single-fibre row writes `txWavelengthNm: 1310` and `rxWavelengthNm: 1490` in
  place of `wavelengthNm: 1310`.

Each window that is present must be in [1260, 1675], and the validator refuses both shapes in one row
(`wavelengthNm and txWavelengthNm/rxWavelengthNm are two shapes for one fact - publish wavelengthNm
for a duplex optic, or the pair for a single-fibre one, never both`), a `txWavelengthNm` with no
`rxWavelengthNm` (`rxWavelengthNm is required beside txWavelengthNm - a single-fibre optic hears on the
window its partner launches at`), a pair naming one window twice (`... are the same 1310 nm window -
that is a duplex optic, so publish wavelengthNm instead`), and a row with no window at all
(`wavelengthNm is required (or txWavelengthNm and rxWavelengthNm for a single-fibre optic) - a link is
budgeted at the window it launches on`).

- `speedMbps` any positive whole number up to 1,600,000 Mb/s, so 40G, 200G and 800G rows are as
  valid as 1G; the catalogue ships 1000, 10000, 25000, 40000, 50000, 100000, 200000, 400000 and
  800000 today. `reachM` up to 200 km.
- The link budget is `txPowerDbmMin − rxSensitivityDbm` (10GBASE-LR: 6.2 dB), and the route is checked
  against the **shorter** of the two optics' `reachM`. Sensitivity must be below overload.
- Both ends must run at the same rate, or `budget.pointToPoint` refuses the pair (`the optics run at
  different rates (1000 and 10000 Mb/s) - they cannot form a link`).
- Both ends must **pair**, and the test is cross-handed: each receiver on the other end's transmit
  window (`a.tx === b.rx` and `b.tx === a.rx`). Two duplex optics pair when their `wavelengthNm` agree;
  a `-U` with a `-D` pairs; two `-U` rows are refused by name (`the optics cannot hear each other: ... -
  a link needs each receiver on the other end's transmit window`).
- A span is priced at the **transmitting** optic's window for the direction being budgeted - the head
  end downstream, the customer optic upstream - so a BiDi pair pays each window's own attenuation over
  the same strand. The two windows are the part's: the 10G/25G BX10 rows are O-band, 1270 nm one way and
  1330 nm the other (`1270`/`1330` are the O-band keys gh#1041 added), while the 1 Gb/s BX10 pair is
  1310/1490.

## closure

```json
{
  "kind": "closure", "model": "nap-8", "label": "NAP 8-port",
  "type": "nap", "ports": 9, "spliceCapacity": 24, "trays": 2
}
```

`type`: `nap`, `mufa`, `inline`, `handhole`, `cabinet`, `splitter-box`. A closure whose `ports` are
outnumbered by the cables running into it warns (the code compares cables into the node against
`ports`); `spliceCapacity` is what stops an over-stuffed tray. `ports` is therefore the number of
cables the box takes, never its drop-adapter count: a NAP sold as 8-port has 8 drop ports and the
feeder entry that reaches them, so it carries `ports: 9`, and the 16-port boxes carry 17.

## connector and splice

```json
{ "kind": "connector", "model": "sc-apc", "label": "SC/APC connector pair", "polish": "apc", "lossDb": 0.3, "maxLossDb": 0.5 }
{ "kind": "splice", "model": "fusion", "label": "Fusion splice", "lossDb": 0.1, "maxLossDb": 0.15 }
```

`polish`: `pc`, `upc`, `apc`. `lossDb` is what the engine charges per mating/splice; `maxLossDb` is the
acceptance limit a contract would use, kept for the report rather than the arithmetic.
