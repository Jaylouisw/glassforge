# The optical numbers

Every figure in the budget, where it comes from, and how it is used. If a number here disagrees with
a standard, the standard wins and this file is the bug.

## Fibre attenuation

The typical installed row the G.652.D and G.657.A2 parts carry **at the three PON windows** — the drop
and indoor families included, apart from the three G.657.B3 rows named below:

| Wavelength | G.652.D (dB/km used) | G.657.A2 (dB/km used) | Used for |
|---|---|---|---|
| 1310 nm | 0.35 dB/km | 0.35 dB/km | GPON upstream, XGS-PON upstream |
| 1490 nm | 0.22 dB/km | 0.22 dB/km | GPON downstream |
| 1550 nm | 0.21 dB/km | 0.21 dB/km | RF overlay / future |

These are **typical installed figures, not the recommendations' maxima**. ITU-T G.652 (characteristics
of a single-mode optical fibre) and G.657 (bend-insensitive fibre) put the limit at 0.40 dB/km across
1310-1625 nm and 0.30 dB/km across 1530-1565 nm, and G.657.A2 publishes the same attenuation maxima as
G.652.D. 1490 nm is interpolated between those two published windows: no ITU-T recommendation publishes
a 1490 nm attenuation figure of its own, so 0.22 dB/km is a working number, not a citation. The
standards-derived rows say exactly this in their `notes` and point `sourceUrl` at the recommendation; a
vendor row points at the datasheet it was digitised from. Either way, a real construction-grade budget
should use the test report that ships with the drum.

The engine reads the figure **per cable part and per wavelength**. A cable that publishes no figure at
the wavelength being budgeted is an error — treating it as zero-loss glass produces a design that
says "OK" and does not light.

Every G.652.D, G.657.A2 and G.657.A1 row also publishes the **O-band pair**, `1270` at 0.47 dB/km and
`1330` at 0.40 dB/km. Those are a standard's ceiling, not a typical, so they are described with the
other departures below rather than in this table.

### Where the catalogue departs from that row

Not every shipped row is a typical, and the difference is what the sheet prints rather than a view
this file takes. The duct micro-cables carry a **maximum after cabling**, because a blown cable takes a
hard bend at a chamber and the figure being bought is the sheet's promise; the three G.657.B3 rows
carry the sheet's **maximum** because it prints no typical at all; and each of the two ultra-low-loss
G.654.E rungs carries one window:

| Parts | Fibre | 1310 nm | 1490 nm | 1550 nm | Kind of figure |
|---|---|---|---|---|---|
| `atlas-lite-airblown-12`, `-24` | G.657.A2 | 0.35 | 0.26 | 0.23 | datasheet maximum after cabling |
| `mainframe-blown-48`, `-96` | G.657.A1 | 0.36 | 0.26 | 0.22 | datasheet maximum after cabling |
| `g657b3-drop-1` | G.657.B3 | 0.35 | 0.25 | 0.22 | datasheet maximum, no typical printed |
| `g657b3-indoor-1`, `-2` | G.657.B3 | 0.40 | 0.34 | 0.30 | datasheet maximum, 1490 interpolated |
| `g654e-txf-12` | G.654.E | — | — | 0.17 | fibre-specification maximum |
| `g654e-pureadvance-125` | G.654.E | — | — | 0.16 | fibre-specification maximum |

Neither blown family's sheet prints a 1490 nm figure, so the catalogue interpolates one between the
two published maxima and says so in the row's `notes`: `atlas-lite-airblown-*` carries
`0.23 + (0.35 − 0.23) × 60/240 = 0.26`, and `mainframe-blown-*` carries
`0.22 + (0.36 − 0.22) × 60/240 = 0.255`, rounded up to 0.26 so a PON downstream errs high. Neither
is a vendor measurement.

`g657b3-indoor-*` interpolates the same way, but between the sheet's own maxima rather than two
recommendation windows: 3M prints 0.4 dB/km at 1383 nm and 0.3 at 1550 nm and no 1490 nm figure, so
the row carries `0.4 − (1490 − 1383) / (1550 − 1383) × 0.1 = 0.336`, rounded to 0.34.
`g657b3-drop-1` needs no interpolation: 3M publishes 0.25 dB/km at 1490 nm, a 1490 figure the sheet
prints where the rows above are inferred, and the budget charges it accordingly — 100 m of it answers
`odnLossDb` 0.025 at 1490 nm where the same 100 m of `g657a2-drop-1` answers 0.022 (0.1 km × 0.22),
and 100 m of `g657b3-indoor-1` answers 0.034. The three figures are 0.003 dB and 0.012 dB apart, well
inside the 3 dB design margin; these rows are bought for their bend radius, not for their loss.

`g654e-txf-12` publishes **one** window, and that is the point rather than an omission: G.654.E's
cable cutoff is at or below 1520 nm, so 1310 and 1490 nm do not propagate in it. Asking for either is
refused by name rather than budgeted on invented glass — `cable "g654e-txf-12" publishes no
attenuation at 1490 nm (it publishes 1550 nm) - refusing to assume a fibre loss` — so a PON downstream
budget on that rung is a refusal, not a zero-loss answer.

The second G.654.E row, `g654e-pureadvance-125`, is the same shape at a lower figure: Sumitomo's
PureAdvance-125 record publishes one **0.16 dB/km maximum at 1550 nm** (0.156 typical, which the row
does not budget), and the same two windows are refused with the same sentence carrying its own model
name. So a ladder that names either G.654.E rung is a ladder a PON cannot be budgeted on, and the
0.01 dB/km between them moves reach rather than shape: 80 km at 1550 nm answers ODN **13.6 dB** and
headroom **−3.6 dB** on `g654e-txf-12` against **12.8 dB** and **−2.8 dB** on
`g654e-pureadvance-125` — `budget.pointToPoint` with `qsfp-dd-400g-zr-80km` at both ends, 80 × 0.17
against 80 × 0.16 — and `fail` on both, because the optic class is the verdict at that length and not
the glass.

The **O-band** is the one departure every glass row shares a figure for and no sheet prints as a
typical. `1270` (0.47 dB/km) and `1330` (0.40 dB/km) are on all 57 G.652.D rows, all 29 G.657.A2
rows and all four G.657.A1 rows — 90 in total; the two G.654.E rungs and the three G.657.B3 rows are
the only cables without them. The count is the catalogue's — 57 + 29 + 4 = 90 of the 95 cables
`node scripts/count-parts.js` prints, grouped by `fiberStandard` — so a parts PR that adds a glass
row moves it. Three have landed since this sentence was last corrected (the 36F and 48F A2 flat
drops and the 120-fibre H07a D rung), so count it from the catalogue each time rather than carrying
the previous figure forward. They are **IEEE 802.3's worst-case cable ceiling** over 1260-1280 nm
and 1290-1360 nm, the table IEEE P802.3ca completed as Table 141-15, whose own footnote says the
values were calculated with ITU-T G.650.1's spectral model from a 0.4 dB/km fibre at 1310 nm and are
informative. They sit **above** the 0.35 dB/km the same rows print at 1310 nm on purpose, because
that model's fibre is 0.4 where these rows are 0.35: the direction is the safe one, so an O-band
circuit is under-budgeted and never over. A vendor sheet that prints the O-band for the product
actually bought replaces both keys — as does the OTDR trace of the drum.

Those two windows are what a single-fibre (BiDi) circuit budgets at, which is why the keys exist:
`sfp-plus-10g-bx10-u` transmits on 1270 nm and `-d` on 1330 nm, and before gh#1041 the catalogue
carried 1310/1490/1550 only, so such a row validated as a part and then threw `publishes no
attenuation at 1270 nm` on every span it rode.

## Splice and connector loss

| Splice model | Typical | Acceptance limit |
|---|---|---|
| `fusion` | 0.10 dB | 0.15 dB |
| `fusion-ribbon` | 0.05 dB | 0.15 dB |
| `mechanical` | 0.30 dB | 0.50 dB |
| `fibrlok-2529` | 0.10 dB | 0.50 dB |
| `fibrlok-2529-as` | 0.10 dB | 0.25 dB |

Splice figures are the values contracts commonly accept, not a standard's limit — with one row that
says so itself. `fusion-ribbon` is a **splicer datasheet average**, not a contract value: Fujikura's
90R mass-fusion data sheet prints `ITU-T G.652 splice loss: Avg. 0.05 dB` for a 12- or 16-fibre ribbon
fused in one pass, and prints no maximum at all, so 0.05 dB is what the machine averages across a
whole ribbon and not what an acceptance sheet will demand; the row keeps fusion's 0.15 dB ceiling for
the report and charges the 0.05. It exists because a ribbon plant makes ribbon joints: the catalogue
carries ribbon cable to 576 fibres (`g652d-ribbon-576`, the largest count a closure here can joint),
a mass-fusion splicer is what terminates it, and until this row a ribbon ring could only be priced
as single-fibre arc fusion. Driven on 25 km of `g652d-ribbon-432`, one spliced 1:64 PLC, four SC/APC
matings and twelve joints, `spliceModel: "fusion"` reads ODN 28.40 dB and headroom 4.60 dB
(**`marginal`**) where `fusion-ribbon` reads 27.80 dB and 5.20 dB (**`ok`**); forty joints in the
same route read 31.20 dB (**`fail`**) on `fusion` and 29.20 dB (**`marginal`**) on the ribbon row. A
contract that holds ribbon joints to 0.10 or 0.15 dB budgets with `fusion`, which stays the default.

`fusion` stays the default for a joint nobody has bought yet; `DEFAULT_SPLICE_MODEL` in
`engine/budget.js` reads `fusion` (0.10 dB), so a plant that has not bought a joint budgets the
arc-fusion figure, and `mechanical` is the row a hand-spliced plant names; the two `fibrlok-*` rows are
the product beside it, and they are the only rows here whose figures come from the joint's own product
sheet rather than from a contract. 3M's Fibrlok family sheet publishes a **mean** of `< 0.1 dB` for the
2529 (0.07 dB across 550 measured splices, 0.2 % of them above 0.5 dB) and **no maximum** at all, so
0.10 dB is the centre of that distribution and the 0.50 dB ceiling in the table is where the
distribution ends, not a guarantee — it is the same acceptance limit the generic row carries. The angle
version, `fibrlok-2529-as`, is the one hand splice with a published maximum, `< 0.25 dB` to IEC
61753-131-3, plus 65 dB typical reflectance against the flat part's 55 dB, which is why an RFoG or
video-overlay plant names it. The engine budgets `lossDb` only and never reads reflectance, so the two
Fibrlok rows budget identically: on 20 km of `g652d-loose-24`, one spliced 1:32 PLC, two SC/APC matings
and twenty joints, `mechanical` reads ODN 28.10 dB and headroom 4.90 dB (`marginal`) where either
Fibrlok row reads 24.10 dB and 8.90 dB (`ok`) — the 4.00 dB is 20 × (0.30 − 0.10), which takes a
hand-spliced plant from outside the ok band to inside it without moving a metre of cable. That is a
product choice and not a better default: a plant that has not bought the joint yet budgets `fusion`,
which is 0.10 dB like the Fibrlok rows and reads the same 24.10 dB and 8.90 dB on this route; naming
`mechanical` is the plant that has bought a hand splice.

A connector is per **part**, because the catalogue ships two grades of most geometries and the grade
moves a verdict: `lossDb` is what the engine charges per mating and `maxLossDb` the ceiling the part
is held to in a contract — carried by the part and validated against `lossDb`, never charged,
because the arithmetic budgets the figure you will actually get, not the worst one you would accept.

| Model | Pair | Basis | Charged per mating | Acceptance limit |
|---|---|---|---|---|
| `sc-apc` | SC/APC | IEC 61753-1 grade C (0.25 dB mean, 0.50 dB max) | 0.30 dB | 0.50 dB |
| `sc-apc-lowloss` | SC/APC | grade B (0.12 dB mean, 0.25 dB max) | 0.15 dB | 0.25 dB |
| `sc-upc` | SC/UPC | grade C | 0.30 dB | 0.50 dB |
| `sc-upc-lowloss` | SC/UPC | grade B | 0.15 dB | 0.25 dB |
| `lc-apc` | LC/APC | grade C | 0.25 dB | 0.50 dB |
| `lc-apc-lowloss` | LC/APC | grade B | 0.15 dB | 0.25 dB |
| `lc-upc` | LC/UPC | grade C | 0.25 dB | 0.50 dB |
| `lc-upc-lowloss` | LC/UPC | grade B | 0.15 dB | 0.25 dB |
| `cs-apc` | CS/APC (VSFF duplex, 2F) | IEC 61753-1 grade C | 0.25 dB | 0.50 dB |
| `cs-apc-lowloss` | CS/APC (VSFF duplex, 2F) | vendor low loss (SENKO), at the grade-B ceiling | 0.12 dB | 0.25 dB |
| `sn-apc` | SN/APC (VSFF duplex, 2F) | IEC 61753-1 grade C | 0.25 dB | 0.50 dB |
| `sn-apc-lowloss` | SN/APC (VSFF duplex, 2F) | vendor low loss (SENKO), at the grade-B ceiling | 0.12 dB | 0.25 dB |
| `e2000-apc` | E2000/APC | grade C | 0.30 dB | 0.50 dB |
| `e2000-apc-lowloss` | E2000/APC | grade B | 0.15 dB | 0.25 dB |
| `mpo-12-apc` | MPO-12/APC | vendor standard loss (SENKO MPO-PLUS 702/712) | 0.20 dB | 0.70 dB |
| `mpo-12-apc-lowloss` | MPO-12/APC | vendor low loss, at the grade-B ceiling | 0.10 dB | 0.25 dB |
| `mpo-16-apc-lowloss` | MPO-16/APC | vendor low loss; the sheet prints no standard-loss single-mode 16F row | 0.15 dB | 0.35 dB |
| `mpo-24-apc` | MPO-24/APC | vendor standard loss | 0.25 dB | 1.00 dB |
| `mpo-24-apc-lowloss` | MPO-24/APC | vendor low loss | 0.15 dB | 0.35 dB |
| `sc-apc-field` | SC/APC, field-installable | vendor (SENKO XP Fit Plus, no-epoxy / no-polish) | 0.30 dB | 0.75 dB |
| `sc-upc-field` | SC/UPC, field-installable | vendor (SENKO XP Fit Plus SC, no-epoxy / no-polish); 0.20 typical and 0.50 max both printed on the sheet | 0.20 dB | 0.50 dB |
| `lc-apc-field` | LC/APC, field-installable | vendor (SENKO XP Fit Plus LC, no-epoxy / no-polish) | 0.30 dB | 0.75 dB |
| `lc-upc-field` | LC/UPC, field-installable | vendor (SENKO XP Fit Plus LC, no-epoxy / no-polish); 0.20 typical on the sheet, 0.50 max from the product page | 0.20 dB | 0.50 dB |
| `hardened-sc-apc` | hardened SC/APC (SeeChange) | vendor, one published maximum | 0.20 dB | 0.20 dB |
| `hardened-sc-apc-optitap` | hardened full-size SC/APC (OptiTap-compatible) | vendor typical / maximum (CommScope MST) | 0.16 dB | 0.40 dB |
| `hardened-sc-apc-field-optitap` | hardened full-size SC/APC (OptiTap), field-installable | vendor (Corning OptiTap field-installable, no-epoxy / no-polish) | 0.40 dB | 0.75 dB |
| `hardened-prodigy-sc-apc` | hardened Prodigy SC/APC (small-form, 15.2 mm port) | vendor typical / maximum (CommScope HCA-M01C) | 0.16 dB | 0.40 dB |
| `hardened-mpo-apc` | hardened MPO/APC (SeeChange) | vendor, one published maximum | 0.35 dB | 0.35 dB |

The grade is the point of the table, not a footnote. Grade C allows 0.50 dB and grade B 0.25 dB, so a
grade-B patch cord is a **different part**, never a tolerance on the grade-C one. The MPO rows are vendor
datasheets rather than standards - as are the sealed and field-terminated rows at the end of the table -
and a standard-loss multi-fibre ferrule meets no
IEC 61753-1 grade at all: 0.70 dB is what "standard loss" means at twelve fibres and 1.00 dB at
twenty-four, which is why a 288-fibre trunk's purchase order should say low loss. The low-loss
ceiling is 0.25 dB at twelve fibres (grade B) but 0.35 dB at sixteen and twenty-four, inside grade C
and above grade B; and sixteen-position single-mode APC has no standard-loss row published at all
(the datasheet prints N/A), so the catalogue carries that ferrule low-loss only. The MPO's own
footnote qualifies every typical figure as a bench measurement against a reference jumper, and one
dirty end-face costs a whole ferrule's paths at once where an LC pair costs one.

### The VSFF duplex: CS

A CS is a **Base-2 very small form factor** connector: two 1.25 mm ceramic ferrules - the ferrule an LC
already uses - in one push-pull housing, half the width of a duplex LC, so twice the port density on a
patch panel or an ODF. It mates with a CS and nothing else: not LC, not SC, not MPO. The two rows are
the usual grade split, and the catalogue carries it APC only. `cs-apc` holds IEC 61753-1 grade C
(0.25 dB mean / 0.50 dB maximum) for the same reason `lc-apc` does - the ferrule is the LC one and it
meets the same field. `cs-apc-lowloss` is the vendor's own better row: SENKO's `DS-CS-000012` prints
0.12 dB typical / 0.25 dB maximum in its SM Premium column, "based on master grade jumper to low loss
random mating test", i.e. against a reference jumper, so it is the sheet's ceiling and not a field
promise.

A CS pair terminates two fibres at once, but the budget walks one path, so a duplex link is
`connectors: { model: "cs-apc", count: 2 }` - one CS pair per end, two matings - and charges
2 x 0.25 = 0.50 dB. A duplex port count is not a mating count: a two-fibre circuit is one CS pair
per end - four fibre ends in two housings - and the ODN walks each path through both of them. No
catalogue row declares a CS receptacle yet - `qsfp28-100g-dr-500m`'s datasheet specifies duplex LC/UPC
and stays on the LC rows, and the 800G DR8 form is MPO-16 rather than two CS - so these rows are for a
link whose module datasheet names CS. Naming a CS cord for an LC module is a BOM that does not seat,
which is the same purchase-order argument `mpo-16-apc-lowloss` makes for DR8.

### The VSFF duplex: SN

SN is the same Base-2 idea as CS - two 1.25 mm ferrules, the LC ferrule, in one housing - and it is a
different connector: different housing, different adapter, different cord, and it mates with an SN and
nothing else. A CS cord does not seat in an SN adapter and an SN cord does not seat in a CS one; the
two rows carry the same two numbers and are still not interchangeable, which is the whole reason both
exist. SENKO's SN Standard Connector sheet prints the Singlemode APC columns at 0.07 dB typical /
0.15 dB maximum (SM Premium Low Loss) and 0.12 / 0.25 (SM Premium), each qualified as a bench figure
against a reference jumper and each inside the IEC random mating grade B the sheet's feature bullet
claims, with return loss >= 65 dB in a 125.5 um ferrule held for 500 matings. `sn-apc` is the grade-C
pair to budget a plant nobody has measured - 0.25 dB charged, 0.50 dB ceiling - and `sn-apc-lowloss`
is that Premium column, 0.12 dB charged, 0.25 dB ceiling: 0.26 dB across a duplex link's two
matings. On 2 km of `g652d-loose-12` between two `sfp-plus-10g-lr-10km` the two rows read 1.200 dB and
0.940 dB of ODN. The 0.07 / 0.15 column the same sheet prints is deliberately not a row - a grade
tighter than a plant buys patch cords at is a number nobody can order.

The SN is sold as a data-centre part: three times duplex-LC cabling density on the vendor's sheet, up to 4 x SN per QSFP-DD,
OSFP or SFP-DD module, a gang-clip that patches four at once. No transceiver row here declares an SN
receptacle yet - the 800G DR8 form is MPO-16 and the duplex rows name LC - so the rows are for a link
whose own module datasheet names SN, and naming an SN cord for an LC module is the same
purchase-order mistake `mpo-16-apc-lowloss` exists to avoid.

### Sealed and field-terminated ends

The sealed and field-terminated rows are the ends a real FTTH drop meets and the ends a crew terminates
on site, and they are not grades of the rows above them:

- **`hardened-sc-apc` and `hardened-sc-apc-optitap` are sealed ports**: one hardened adapter and one
  hardened plug, so one mating, and they mate only with a factory-terminated hardened
  (SeeChange / OptiTap-compatible) drop assembly - never with an indoor ferrule. Neither is
  interchangeable with an indoor `sc-apc` pair even though both are APC. Clearfield's SeeChange sheet
  publishes only a maximum (0.2 dB), so that row charges its ceiling **and declares the same figure as
  its own ceiling** - a made-up mean would be a number with no owner - while CommScope's MST sheets
  print 0.16 dB typical against 0.4 dB maximum, and that row follows `sc-apc`'s convention
  (0.3 typical / 0.5 maximum).
- **`hardened-sc-apc-field-optitap` is the field half of that sealed interface** (Corning OptiTap
  field-installable): the same hardened body, terminated on site with a cleaver and no epoxy or polish,
  so it mates with a `hardened-sc-apc-optitap` port and with no other end. Its sheet prints 0.4 dB
  typical against a 0.75 dB maximum - 0.24 dB a mating above the factory port's 0.16, and 0.48 dB on
  the two-mating ONT path - which is the price of not knowing a drop's length until the trench is open.
  One mating, and not also a `mechanical` splice node: the pre-polished ferrule's internal grip is
  inside the 0.4 dB assembly figure, the convention `sc-apc-field` and `lc-apc-field` already carry.
- **`hardened-prodigy-sc-apc` is the same sealed end in a smaller body** (CommScope Prodigy, the
  15.2 mm port a NOVUX terminal prices its splitter drops against): 0.16 dB typical against a 0.4 dB
  maximum, the figures `hardened-sc-apc-optitap` already carries, so naming it moves no ODN - 0.439 dB
  on the two-mating path below, the same number. What changes is the order: a Prodigy plug enters a
  Prodigy port and a full-size hardened plug does not, so a terminal whose drops are Prodigy cannot be
  priced with the full-size row, and a design that patches one into a full-size port adds the converter
  as a second mating - the engine does not infer it from a model name.
- **`hardened-mpo-apc` is the multi-fibre end of the same sealed interface** - 0.35 dB, the one figure
  the Clearfield sheet prints, and its ceiling too. It is not the unsealed `mpo-12-apc` row under a
  different label: a sealed housing is a different part at a different loss, 0.70 dB over a two-mating
  circuit against the unsealed row's 0.40 dB.
- **`sc-apc-field` is the opposite of a factory assembly**: a pre-polished ferrule with index-matching
  gel whose own mechanical splice closes on the field fibre, terminated on site with a cleaver, no
  epoxy and no polishing. It charges **exactly `sc-apc`'s 0.30 dB**, so naming it moves no existing
  number; what it carries is a **0.75 dB ceiling**, a third above grade C. The internal mechanical
  splice is inside that 0.30 dB assembly figure, so the row is one mating and is not also a
  `mechanical` splice node.
- **`lc-apc-field` is that same field-installable product class in LC/APC** (SENKO XP Fit Plus
  LC): a pre-polished ferrule with an internal mechanical splice, terminated with a cleaver and no
  epoxy, for the polish an in-building riser or a distribution panel actually lands on. It charges
  **exactly `sc-apc-field`'s 0.30 dB** - 0.05 dB more per mating than the factory `lc-apc` pair's 0.25,
  so 0.2 dB over four matings - against the same **0.75 dB ceiling**, a third above grade C, and it is
  one mating: the internal mechanical splice is inside the assembly figure, so the row is not also a
  `mechanical` splice node. APC only, so it mates with neither a UPC row nor a UPC optic - its UPC twin
  is `lc-upc-field` below - and no indoor ferrule mates with a hardened NAP or MST port.
- **`sc-upc-field` and `lc-upc-field` are the UPC half of that field-installable family** (SENKO XP Fit
  Plus SC and LC): the same pre-polished ferrule and internal mechanical splice, in the polish the active
  side of this catalogue actually runs. Every duplex optic here declares `polish: "upc"`, and an OLT
  card's FlexPON port is SC/UPC, so before these rows a plant terminated on site at a UPC end had to name
  an APC part that cannot plug in. The four MPO-terminated parallel rows are the exception, and say so
  themselves: `osfp-800g-dr8-500m`, `qsfp-dd-400g-dr4-500m`, `qsfp-dd-800g-lr8-10km` and
  `qsfp56-200g-dr4-500m` declare `polish: "apc"`, because an MPO-12 or MPO-16 ferrule is angled, and
  each is budgeted with `mpo-12-apc` rather than with a duplex row. DS-IP-000027 prints the SC UPC
  column with **0.20 dB typical against a 0.50 dB maximum** and >= 55 dB return loss; DS-LC-000023
  prints the LC PC/UPC column at 0.20 dB typical with the product page's 0.50 dB maximum, the source `lc-apc-field` already records for its 0.75 dB
  ceiling. The charge is 0.10 dB below the factory `sc-upc` row (0.30) and 0.05 below `lc-upc` (0.25);
  the 0.50 dB ceiling is grade C's, two and a half times the typical, so a signed budget charges the
  ceiling, and 55 dB / 50 dB of return loss is 5-10 dB below the APC rows, which is why an RFoG or
  analogue-video plant names APC. One mating each, the internal splice inside the assembly figure.

Driven with `budget.opticalBudget` on 540 m of G.652.D at 1490 nm and two matings (`connectors: 2`,
500 m `g652d-loose-12` plus a 40 m `g657a2-drop-2` drop): ODN **0.719 dB** on `sc-apc`,
`sc-apc-field` and `lc-apc-field` (0.6 dB of connectors), **0.619 dB** on `cs-apc` (0.5 dB) and
**0.359 dB** on `cs-apc-lowloss` (0.24 dB), **0.519 dB** on `hardened-sc-apc` (0.4 dB) and on the two UPC field rows
`sc-upc-field` / `lc-upc-field` (0.40 dB each), and **0.619 dB** on `lc-upc` (0.5 dB),
**0.439 dB** on `hardened-sc-apc-optitap` and `hardened-prodigy-sc-apc` (0.32 dB each),
**0.819 dB** on `hardened-mpo-apc` (0.7 dB) and
**0.919 dB** on `hardened-sc-apc-field-optitap` (0.8 dB).
Nothing defaults
to any of them - `DEFAULT_CONNECTOR_MODEL` is still `sc-apc` - and each is named the way the rows
above are: `connectorModel` on a budget, or `connectors: { model, count }`.

`sc-apc` is the row used when none is named. A plant budget and a `pointToPoint` budget select one
with `connectorModel`, or `connectors: { model, count }`; a link design (`link.design`) takes the
connector **count** in `connectors` (patch panels per leg, both ends) *and* the model in
`connectorModel`, and the same `spliceModel`, so the model the budget charged is the one the order
names. On the 1384.41 m tee in `test/link-budget-models.test.js` - one interior joint, the default two
patch panels - `sc-apc` gives an ODN loss of 0.991 dB (fibre 0.291 + fusion 0.10 + 2 × 0.30) and
`{"connectorModel": "lc-apc"}` gives 0.891 dB at 0.25 dB a pair, with `bom.connectors.model` reading
`lc-apc` and the breakdown row `2 x lc-apc connector`; `{"spliceModel": "mechanical"}` makes the same
joint 1.191 dB. An unknown model is refused before anything is routed, naming the option the caller
wrote and the rows that exist, rather than from inside the per-leg budget loop. A link also reads
`allowanceDb`, design slack that lands on `totalLossDb`, not on `odnLossDb`: 2 dB on that leg leaves the
ODN at 0.991 dB and moves the total to 2.991 dB. The engine charges **one connector per mating** and
budgets no return loss, so an OLT port plus an ONT is 2 × 0.3 dB, and a path through two MPO ODFs is
2 × 0.10 dB at twelve fibres or 2 × 0.15 dB at twenty-four, not one charge per fibre in the ferrule.

## Splitters

A PLC splitter has two loss components:

- **split loss** — the unavoidable `10 × log10(ratio)`, e.g. 9.03 dB for 1:8;
- **excess loss** — the insertion loss above the ideal, which is what a datasheet publishes.

The engine stores both and sums them, so a 1:8 cassette with 10.5 dB insertion loss is modelled as
9.03 + 1.47 dB. **The ratio does not fix the figure.** These are the standards-derived `plc-1xN-sca`
rows — the G.671 typical, one per ratio:

| Ratio | Insertion loss used | Split | Excess |
|---|---|---|---|
| 1:2 | 3.6 dB | 3.01 | 0.59 |
| 1:4 | 7.2 dB | 6.02 | 1.18 |
| 1:8 | 10.5 dB | 9.03 | 1.47 |
| 1:16 | 13.8 dB | 12.04 | 1.76 |
| 1:32 | 17.1 dB | 15.05 | 2.05 |
| 1:64 | 20.5 dB | 18.06 | 2.44 |
| 1:128 | 23.8 dB | 21.07 | 2.73 |

The catalogue also stocks vendor families, and a vendor row carries the figure its own sheet publishes:
`uf-splitter-4/8/16/32` (Ubiquiti UFiber), `fs-plc-1xN-*` (FS bare fibre, whose figure is the
sheet’s **maximum**) and `optcore-plc-1x128-abs-sca` (the 1:128 ABS module, whose 24.6 dB sheet ceiling
is a terminated loss, so its two SC/APC pigtails stay out of `excessLossDb`). Chip loss — split plus
excess — by ratio across the whole catalogue: **1:2** 3.6–4.0 dB, **1:4** 6.8–7.3, **1:8** 9.9–10.5,
**1:16** 13.1–13.8, **1:32** 16.4–17.1, **1:64** 20.1–20.5, **1:128** 23.8–24.0 dB — the two class rows
at 23.8 and the OPTCORE module at 24.0.
A connectorised row's sheet figure may include its own matings: `uf-splitter-8` prints 10.5 dB **with**
its two SC/APC adapters, and the row keeps them out of `excessLossDb` — so compare rows on
`splitLossDb + excessLossDb` and read the `notes`, not the number the headline quotes.

Driven, because the same ratio at another row is a different budget. `budget.opticalBudget` on 1 km of
`g652d-loose-24` plus one spliced 1:8 charges ODN **10.72 dB** on `plc-1x8-sca` and **10.42 dB** on
`fs-plc-1x8-bare` — 0.22 dB of fibre plus the cassette, whose chip moves 0.3 dB between the two. On a
50.5 km 1:32 run from `gpon-b-plus-8` that spread decides the class verdict, all three rows spliced:
`plc-1x32-sca` is **`fail`** at ODN 28.21 dB, 0.21 dB outside the 28 dB B+ budget,
`fs-plc-1x32-bare` is **`marginal`** at 27.71 dB, 0.29 dB inside it, and `fs-plc-1x32-1u-sca` is
`fail` at 28.11 dB. Same plant, same fibre, same ratio — the cassette the order names is the verdict.

The `plc-1xN-sca` values are typicals for a good cassette, not a guarantee: replace them with the
purchased part's datasheet. The 1:128 row is the one that needs it most: published figures for that
ratio span 23.5 to 24.5 dB, because it is the last single-chip ratio and some vendors build it as two
chips.
A splitter with 1.2 dB of excess loss where you assumed 0.5 dB spends 0.7 dB of the ODN budget — the
reach of 3.2 km of 1490 nm G.652.D cable (0.7 / 0.22), or 2.0 km at 1310 nm (0.7 / 0.35).

## PON classes

| PON | Class | ODN budget | Practical split | Reference |
|---|---|---|---|---|
| GPON | B+ | 28 dB | 1:64 | ITU-T G.984.2 |
| GPON | C+ | 32 dB | 1:128 | ITU-T G.984.2 |
| GPON | C++ | 35 dB | 1:128 | ITU-T G.984.2 Amd 1 |
| XG-PON | N1 | 29 dB | 1:64 | ITU-T G.987.2 |
| XG-PON | N2 | 31 dB | 1:64 | ITU-T G.987.2 |
| XG-PON | E1 | 33 dB | 1:64 | ITU-T G.987.2 |
| XG-PON | E2 | 35 dB | 1:64 | ITU-T G.987.2 |
| XGS-PON | N1 | 29 dB | 1:64 | ITU-T G.9807.1 |
| XGS-PON | N2 | 31 dB | 1:128 | ITU-T G.9807.1 |
| XGS-PON | E1 | 33 dB | 1:128 | ITU-T G.9807.1 |
| XGS-PON | E2 | 35 dB | 1:128 | ITU-T G.9807.1 |

XG-PON and XGS-PON are two different PON types, not two spellings of one: XG-PON carries 9.953 Gbit/s
down and 2.488 Gbit/s up, XGS-PON carries 9.953 Gbit/s both ways. They share the N1/N2 loss figures
and the engine keeps them apart — an `xg-pon` OLT with an XGS-PON ONT is refused rather than budgeted
(`the OLT is xg-pon and the ONT is xgs-pon - they cannot share a PON`). The XG-PON rows claim 1:64
because that is the minimum G.987.1 clause 8.5 requires; 1:128 is an operator option the line card
has to state for itself.

The class budget is a check on the **ODN loss** (fibre + splices + connectors + splitters), separate
from the receiver headroom check. Both have to pass.

## The formula

Downstream (OLT → ONT), worst case:

```
P(rx) = P(tx,min) − [ Σ fibre attenuation × length
                    + Σ splice loss
                    + Σ connector loss
                    + Σ splitter insertion loss
                    + allowance ]

headroom       = P(rx) − sensitivity(ONT)
class headroom = class budget − ODN loss
```

Upstream (ONT → OLT) uses 1310 nm, the ONT's `txPowerDbmMin`, and the **OLT's** receiver sensitivity
and overload — the same spans, different endpoints. The engine refuses a GPON OLT paired with an
XGS-PON ONT rather than inventing a symmetric answer.

The wavelength is not free to move with the direction. The budget refuses an upstream figure at any
wavelength but 1310 nm and a downstream one at 1310 nm, because the only thing `wavelength` changes is
the fibre loss, so the wrong carrier quotes a loss the link never sees: the same 16 km B+ plant through
a 1:64 is `fail` upstream at 1310 nm — 16.0 km × 0.35 = 5.60 dB of fibre, ODN 27.10 dB, headroom
1.40 dB against a 3 dB margin — and would read `marginal` at 1550 nm (16.0 × 0.21 = 3.36 dB, ODN
24.86 dB, headroom 3.64 dB). Downstream may be 1490 nm or 1550 nm, the RF overlay carrier.

An active link is not bound by that direction/wavelength pairing. It is budgeted at the window of the
optic transmitting in the direction asked for - the head end downstream, the customer optic upstream -
and its pair is tested cross-handed: each receiver on the other end's transmit window. A duplex pair
therefore prices both passes at its one window; a single-fibre (BiDi) pair prices the same strand at
**each end's transmit window**. Which two windows those are is the part's, not the model's: the
catalogue's 10G/25G BX10 rows are **O-band**, `sfp-plus-10g-bx10-u` transmitting on 1270 nm and
`-d` on 1330 nm, so 1 km of `g652d-loose-12` and two connectors answers **ODN 1.07 dB down against
1.00 dB up** (0.47 and 0.40 dB/km); the 1 Gb/s `sfp-1g-bx10-u` / `-d` pair is 1310/1490 and prices
that same kilometre at 0.35 and 0.22 dB/km. `test/point-to-point-bidi.test.js` proves the window rule
with a fixture built from `sfp-plus-10g-lr-10km`'s launch and sensitivity re-windowed to 1310/1490 —
ODN 0.35 dB down against 0.22 dB up, headroom 5.85 dB against 5.98 dB on the pair's 6.2 dB budget —
because that arithmetic is comparable to `test/point-to-point.test.js`. The fixture's windows are the
shape of the rule, not a shipped product. An explicit `wavelength` that is not the transmitting
optic's is refused: `a 1310 nm optic cannot be budgeted at 1550 nm - a link is budgeted at the
wavelength it transmits on`.

## A worked example

GPON C+, 3.0 km of 24F G.652.D, one 1:8 splice-terminated cassette, 4 fusion splices, 2 connectors:

```
fibre      3.0 km × 0.22 dB/km        =  0.66 dB
splices    4 × 0.10                   =  0.40 dB
connectors 2 × 0.30                   =  0.60 dB
splitter   9.03 + 1.47                = 10.50 dB
                                        --------
ODN loss                              = 12.16 dB   (class budget 32 dB → 19.84 dB spare)

P(rx)      = 3.0 dBm − 12.16          = −9.16 dBm
headroom   = −9.16 − (−30)            = 20.84 dB   (design margin 3 dB)
verdict    = ok
```

That is `test/budget-optics.test.js`, to the digit. If you change a loss figure, that test is where
the disagreement surfaces.

That design is in the band as well: +7 dBm at the top of the C+ window puts −5.16 dBm on an ONT whose
overload is −8 dBm, so the same result carries `warnings` with `2.84 dB above -8 dBm at the 7 dBm top
of the window` and a `launchWindowPad` of 3 dB. The arithmetic above is unchanged — the band adds a pad
to buy, not a reason to fail.

## Too loud: the pad the link needs

Overload is the one failure that more power cannot fix. A long-reach optic on a short duct run, or an
OLT patched into a nearby ONT, delivers more than the receiver tolerates, and the remedy is an inline
attenuator — not a shorter budget, not more reach. Every budget therefore reports the pad:

```
overDb   = P(rx at the strongest launch) − overload    how far above the receiver's limit a hot
                                                       module lands
padDb    = ceil(overDb)                                the pad to buy (pads come in whole dB)
maxPadDb = floor(min(class headroom, headroom − marginDb))
atTxDbm                                                the launch `padDb` was sized for
```

**The pad is sized for the strongest launch, not the weakest.** A pad is fitted once, but the module
that lands in the chassis can sit anywhere in its own `txPowerDbmMin..txPowerDbmMax` window — a C+
line card may paint +3 or +7 dBm. A pad computed from the minimum launch is sized for the one case that
cannot hurt the receiver, and leaves the receiver above its overload point whenever the module runs hot.
So `overDb` and `padDb` are measured at the receiver power the transmitter's `txPowerDbmMax` produces
(or the `txDbm` the caller asked for), and `atTxDbm` records the launch that was used.

Whether a link is too loud at all is still decided at the **minimum** launch: that is the worst-case
loss the class verdict is built on. A span that is inside its overload point there reports
`attenuator: null`, and the reason a too-loud link carries names the launch the pad covers (`even at
the 7 dBm top of its launch window`). Inside at the floor is not always healthy, though — see the
band below.

`maxPadDb` exists because **a pad is ODN loss**: it spends the same budget the route spends. A 5 dB pad
on a link with 4 dB of class headroom does not pass. When `maxPadDb < padDb` the design is
contradictory — too loud *and* too tight — so no pad satisfies both and the reason says so instead of
naming a number that would fail on site. Pads are bought in whole dB, so a 14.6 dB allowance funds
14 dB, and none at all is a plate somebody orders.

### The band between the two launches

Judging overload at the floor leaves a band in which the design is clean with a cold module and over
the receiver's limit with a hot one. For a C+ card, whose window is +3..+7 dBm, against an ONT whose
overload is −8 dBm, the band is every ODN between 11 and 15 dB — an ordinary 1:8 estate with a short
feeder. The engine reports that band instead of passing it in silence:

- `launchWindowPad` on the result is the pad the band needs: the same
  `{ overDb, padDb, maxPadDb, atTxDbm, fits }` object as `attenuator`, sized at the top of the window.
  The two are mutually exclusive — `attenuator` means the floor launch is already too loud, and its
  `reasons` already name the pad; `launchWindowPad` means only the ceiling is.
- `warnings` gains a sentence naming the receiver, the receive power at each end of the window, the
  overshoot and the pad to buy: `the ONT gpon-ont-4ge is inside its overload point only at the
  bottom of the OLT gpon-c-plus-8 launch window: -8.87 dBm at 3 dBm, but 3.13 dB above -8 dBm at the
  7 dBm top of the window - fit a 4 dB inline pad (up to 18 dB still passes the 3 dB margin and the
  class budget)`.
- The verdict does not move: that case is `ok` with no `reasons`, because which launch a design is
  signed off at is a product decision still open in issue #5 (the launch-window verdict). Every
  surface repeats the warning — the Signal tab per ONT, and both the printed plan and a synthesised
  design once for the whole plant through the same `budget.launchWindowNote`: a synthesised design
  counts the ONTs in the band as `metrics.launchWindowOnts` and puts the sentence in `warnings`, and
  the plan opens its budget warnings with it.

A script that reads `verdict` alone therefore misses a plan that only holds while every line card
lands at the bottom of its window: read `warnings` with the verdict.

The EX example in `test/parts-long-reach-optics.test.js`: 1 km of G.652.D and two connectors is 0.95 dB
of loss, so a 1000BASE-EX pinned at the 3 dBm top of its −1..+3 dBm window (`txDbm: 3`) receives
+2.05 dBm at a receiver whose overload is +1 dBm — 1.05 dB too loud, so 2 dB is the smallest pad that
clears it, and 20 dB is the most the 21 dB link budget (less 0.95 dB of loss, 20.05 dB, floored) and the
3 dB margin allow. Cisco's own 5 dB pad sits inside that window. The same span with no `txDbm` lands at
−1.95 dBm at the minimum launch, inside the overload point: the link is `ok` with `attenuator: null`,
and it is in the band — +2.05 dBm at the +3 dBm ceiling is 1.05 dB over the +1 dBm overload, so its
`warnings` names a 2 dB launch-window pad. A hot module in that chassis is exactly what the pad
arithmetic is for.

## What this model does not include

- **Chromatic and polarisation-mode dispersion budgets** — a reach question, not a loss question.
- **Reflectance / ORL**, and the APC-vs-UPC return-loss requirement at an analogue overlay.
- **Aging and temperature margin** as separate terms; the design margin is one number covering them.
- **Splice loss distribution per event** — the engine uses one figure per splice model. A design with
  forty splices at the acceptance limit is a different risk from forty at typical, and the planner
  cannot tell you which you have.
