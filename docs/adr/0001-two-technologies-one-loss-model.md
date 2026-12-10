# 0001 — Two technologies, one loss model

**Status:** accepted (2026-11-17)

## Context

The first release was PON-only: the plant was a tree of splitters and the second verdict was the ITU-T
class budget. Asking it a point-to-point question produced nonsense — a 12-fibre 5 km span with no
splitter came back as `0.45 dBm is above its overload point -8 dBm`, because the PON model has no notion
of a launch power or a receiver sensitivity.

Two ways forward: fork the engine into a "PON planner" and a "link planner" with separate loss code, or
keep one engine and make the root node type choose the model.

## Decision

One engine, one passive-loss calculation (`computeOdn`), two verdicts selected by the root node type:

- `olt` → PON: the class budget (GPON 28/32/35 dB; XG-PON and XGS-PON 29/31/33/35 dB —
  `parts.CLASS_BUDGET_DB`), split ratio and cascade limits apply.
- `headend` → active: launch power minus sensitivity with the transceiver's own figures, plus reach and
  overload checks.

Transceivers are catalogue parts (`kind: transceiver`) with `speedMbps`, a window, `reachM`, launch
power, sensitivity and overload; the window is `wavelengthNm` for a duplex optic and the
`txWavelengthNm`/`rxWavelengthNm` pair for a single-fibre one (amendment below).

## Amendment, 2026-12-07

The `olt` → PON line named only the three GPON classes (28/32/35 dB), but the catalogue has carried
XG-PON and XGS-PON class budgets since 0.1.0. `parts.CLASS_BUDGET_DB` holds eleven rows — GPON B+/C+/C++
at 28/32/35 dB and XG-PON and XGS-PON N1/N2/E1/E2 at 29/31/33/35 dB — and `docs/OPTICAL.md` prints each
with the recommendation it comes from. The decision is unchanged: the root still selects the model and
the class budget still checks ODN loss. Only the list of classes it checks against was narrower than
this line first recorded.

## Amendment, 2026-12-10

A transceiver's window is one of two shapes, never both: `wavelengthNm` (duplex - launched and heard
both ways) or `txWavelengthNm` + `rxWavelengthNm` (single-fibre / BiDi - 1000BASE-BX10-U transmits
1310 nm and receives 1490 nm, its partner the reverse, both on one strand). The pairing rule is
cross-handed - each receiver on the other end's transmit window - and a span is budgeted at the window
of the optic transmitting in the direction asked for, not at a per-plant carrier. The decision is
unchanged: the root still selects the technology and there is still one loss calculation. What changed
is that one field could not describe a single-fibre circuit, which gh#1006 needed and gh#1007 shipped
(`engine/optic-window.ts`).

## Consequences

- The passive side can never drift between the two models, because there is only one copy of it.
- A wrong answer must be fixed in the shared model rather than in one branch of it.
- Wavelength is a property of a part, not a global list; amplification and multi-wavelength systems
  remain out of scope.
