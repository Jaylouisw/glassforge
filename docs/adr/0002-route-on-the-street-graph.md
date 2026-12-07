# 0002 — Route on the street graph, and refuse rather than guess

**Status:** accepted (2026-11-23); amended 2026-11-27 (step 2 — the graph is planarised, not only merged);
amended 2026-12-07 (Dijkstra stops at the terminals a routed tree needs)

## Context

A design that multiplies straight-line distance by a route factor produces a number that looks like a
cable length and is not one. Jay's requirement, stated twice, is that the fibre is routed along the
streets.

## Decision

When a street/duct network is supplied, every length is measured by walking that graph:

1. build the graph, merging vertices within 1.5 m;
2. **planarise it** — `street.planarize`, which `street.buildGraph` calls: split every edge at a vertex
   that lies on its interior, then join two lines that cross with no vertex on either, and split again
   because the node a crossing creates is itself an interior vertex of the lines it joined;
3. snap each property or site onto the nearest edge, splitting the edge at the projection;
4. run Dijkstra from the root, take the union of the shortest paths, prune it back to a tree.

Straight-line distance survives only as the fallback for the case where no network was supplied, and then
`routeMethod` says `straight-line x<routeFactor>` — `straight-line x1.2` at the default 1.2, the
factor itself rather than a literal `N`. A property that cannot be reached is refused by address.

`dijkstra(graph, rootId, opts)` (in `engine/street.js`) returns the shortest-path tree from the root,
deterministic on ties, and `opts.targets` is the `Set` of node ids the caller must be able to answer for:
the search stops the moment the last of them is settled, because a node popped after every target can no
longer improve a target's distance or its parent chain. Every target keeps the entry a whole-graph search
would have given it, and a target the root cannot reach still drains the frontier and reports `Infinity`.
`routedTree` passes the terminals it was given, so the nodes beyond the last house are never settled — a
caller that needs every distance omits the option. A second, diverse leg is not a re-costed Dijkstra from
the same graph — it is `diversePaths(graph, fromId, toId, opts)` (also in `engine/street.js`), which finds
the minimum-cost edge-disjoint pair over the residual graph (Suurballe with Johnson potentials, the first
path's arcs available reversed at negative cost) and falls back to the path sharing the fewest metres
when the graph offers no second route.

## Amendment, 2026-11-27

Step 2 used to read "join near-coincident geometry within the join tolerance, so a side street drawn
from the middle of a main road is one junction rather than two components". The join tolerance does not
do that, and the code never relied on it to: a side street drawn *from* a point on the main road shares
no vertex with it, so merging leaves two components and every property on the side street is reported
unreachable. Planarising is the step — `splitAtInteriorVertices` cuts the main road under the side
street's endpoint, and `joinCrossings` does the same for two lines that cross with no vertex on either
(pruned by bounding boxes, and a graze of under 0.05 m off the other line not counted as a crossing).

Driven, not read. A main road `51.5000,-0.1020 → 51.5000,-0.0960` plus a side street starting at
`51.5000,-0.0990` (its midpoint, no shared vertex): merge-only leaves 4 nodes / 2 edges in **2
components**, and `planarize` returns 1 split leaving the same graph in **1 component** with 3 edges.
For a transversal crossing (two lines through `51.5000,-0.1000`) the merge does nothing at all — 2
components — and `planarize` joins them into 1 component with 4 edges. `test/street-routing.test.js`
("a side street drawn from the middle of a main road is joined to it") is the regression case.

## Amendment, 2026-12-07

An ADR records a decision, but this one also stated a signature, and that is the part that moved:
`dijkstra` took no options, and `routedTree` ran one whole-graph search per splitter site — 207 calls for
250 properties across three ratio candidates (gh#363). A routed tree only reads the distance to each
terminal it was given, so `opts.targets` now carries those ids and the search stops at the last one
settled. The tree is unchanged by construction, so the metres this ADR is about do not move.

Driven, not read — a 10 × 10 grid of 100 m streets (the geometry of
`test/street-dijkstra-targets.test.js`), root at the first corner:

```
street.dijkstra(graph, root)                          -> 100 of 100 entries finite
street.dijkstra(graph, root, { targets: new Set([v2, v11]) })
                                                      ->   5 of 100 entries finite
  v2  99.88824080287543  in both searches (identical)
  v11 100.05590622173884 in both searches (identical)
  v100 (far corner)  1799.3375687139605  ->  Infinity
```

The five finite entries are the root, the two targets, and the two neighbours relaxed on the way to the
last pop: nodes past the last house are estimated by nobody, which is why the option is for a caller that
knows its terminals and never for one that needs every distance.

## Consequences

- Reported lengths are walkable, comparable with a drum length, and reproducible from the geometry.
- The response has to carry `routeMethod` and the polyline, so a caller can tell a routed design from a
  fallback without reading the docs.
- Two-site links inherit the same rule: both legs are walked, and diversity is reported in metres.
- Planarising joins any two lines that cross at grade, because the geometry carries no level: a duct
  passing *under* a street must be offset in the import or given its own node (`docs/AUTO-DESIGN.md`).
