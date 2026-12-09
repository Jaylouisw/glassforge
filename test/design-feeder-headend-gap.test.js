'use strict';
// The head end's own gap to the street, when the exchange is set back from it.
//
// `attachHeadEnd` charges that gap (`rootSnap.spurM`) to every edge that leaves the routed root, so
// a feeder to a site down the road is billed from the exchange, not from the kerb. A splitter site
// that stands on the root's own street vertex leaves by no edge - it hangs off the root - so the one
// cable out of the OLT in that case is the `f-<key>-self` patch span, and that span was emitted at a
// hard-coded 1 m under the comment "the gap is 0 m". That is true only when the exchange stands on
// the street: measured on this engine at ffdfb98, a PoP 200.15 m north of the street with two houses
// at the corner answered `feasible` with a 1 m feeder, `cableM` 73.2 where the on-street design is
// also 73.2, and `route: null` - 200 m of duct missing from the BOM and nothing in the report saying
// so. The straight-line provider is unaffected: without a graph there is no kerb to be set back from.
const { test, assert, close } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function p(lat, lon) { return { lat: lat, lon: lon }; }

// One street running east from 51.5,-0.102 to 51.5,-0.096.
const STREET = { edges: [{ id: 'main', coords: [p(51.5, -0.102), p(51.5, -0.096)] }] };
// The exchange sits 0.0018 deg of latitude north of the street: 200.151 m on the sphere. Both houses
// are on the street, so the cluster's medoid snaps onto the head-end's own vertex and the site hangs
// off the root with no edge.
const OFF_STREET = { lat: 51.5018, lon: -0.101, name: 'PoP' };
const ON_STREET = { lat: 51.5, lon: -0.101, name: 'PoP' };
const DEMAND = [
  { label: 'House 1', lat: 51.5, lon: -0.101 },
  { label: 'House 2', lat: 51.5, lon: -0.100 }
];
// 0.001 deg of longitude at 51.5 is 69.3 m, so the second house is 69.2 m east of the site. The
// plant is: 1 m splitter tail + the patch + 1 m drop + 1 m drop + 69.22 m distribution.
const GAP_M = 200.151;

function design(headEnd, extra) {
  const out = engine.design.synthesise(DEMAND, Object.assign({
    headEnd: headEnd, network: STREET, technology: 'pon', pon: { ratios: [8] }
  }, extra || {}), registry);
  assert.strictEqual(out.candidates.length, 1, 'one 1:8 candidate');
  return out.candidates[0];
}

function patchOf(candidate) {
  const leaving = candidate.plant.spans.filter(function (s) { return s.from === 'n-headend'; });
  assert.strictEqual(leaving.length, 1, 'one cable leaves the OLT: ' +
    JSON.stringify(leaving.map(function (s) { return s.id; })));
  assert.ok(/-self$/.test(leaving[0].id), 'the site stands on the root, so the one span is its patch: ' + leaving[0].id);
  return leaving[0];
}

test('an exchange set back from the street bills its gap on the patch into the site closure', function () {
  const candidate = design(OFF_STREET);
  assert.strictEqual(candidate.feasible, true, JSON.stringify(candidate.reasons));
  const patch = patchOf(candidate);
  assert.strictEqual(patch.purpose, 'feeder');
  close(patch.lengthM, GAP_M, 0.02, 'the patch is the head end\'s gap, not a token metre');
  // The route is the gap drawn between the two places it joins: the exchange and the street vertex.
  assert.ok(Array.isArray(patch.route) && patch.route.length === 2, 'the gap has geometry: ' + JSON.stringify(patch.route));
  assert.deepStrictEqual(patch.route[0], { lat: OFF_STREET.lat, lon: OFF_STREET.lon });
  assert.deepStrictEqual(patch.route[1], { lat: ON_STREET.lat, lon: ON_STREET.lon });
});

test('the gap is metres the BOM buys and the design quotes', function () {
  const off = design(OFF_STREET);
  const on = design(ON_STREET);
  // Same estate, same street, same site: the only difference is where the exchange stands, so the
  // measured cable is the on-street design's 73.2 m, less the 1 m token patch it billed, plus the
  // 200.15 m of gap - once, on one span: 73.22 - 1 + 200.151 = 272.37 m.
  close(off.metrics.cableM, on.metrics.cableM - 1 + GAP_M, 0.2, 'measured cable');
  // Design length = (1 + 200.151 + 1 + 1 + 69.22) x 1.03 = 280.54 m.
  close(off.metrics.designM, 280.54, 0.3, 'design length');
  const bom = engine.length.billOfMaterials(off.plant, registry, {});
  const feederRow = bom.byCable.filter(function (row) { return row.model === 'g652d-loose-12'; })[0];
  assert.ok(feederRow, 'the feeder cable is in the BOM');
  // 200.151 m of feeder at 3% overlength = 206.2 m of design length, bought as one 2000 m drum.
  close(feederRow.designM, GAP_M * 1.03, 0.1, 'feeder design metres');
  assert.strictEqual(feederRow.drums, 1);
  // The plant is still one tree, and both houses still pass.
  assert.deepStrictEqual(engine.network.validate(off.plant, registry).errors, []);
  assert.deepStrictEqual(off.budgets.map(function (b) { return b.verdict; }), ['ok', 'ok']);
});

test('a gap of 0 m stays a token 1 m patch with no geometry', function () {
  const on = design(ON_STREET);
  const patch = patchOf(on);
  assert.strictEqual(patch.lengthM, 1, 'a site standing on the exchange posts 0 m from it');
  assert.strictEqual(patch.route, null, 'a 0 m gap has nothing to draw');
});

test('without a network the exchange-to-site run is the distance itself', function () {
  // No network means no snapped vertex and no `rootSpurM`: the site is a span away from the exchange
  // and that span is the straight line x the route factor, so there is no gap to add and no patch.
  // 200.151 m x 1.2 = 240.18 m, the one span that leaves the OLT.
  const out = engine.design.synthesise(DEMAND, { headEnd: OFF_STREET, technology: 'pon', pon: { ratios: [8] } }, registry);
  const leaving = out.candidates[0].plant.spans.filter(function (s) { return s.from === 'n-headend'; });
  assert.strictEqual(leaving.length, 1);
  assert.strictEqual(/-self$/.test(leaving[0].id), false, 'the site is a span away, not a patch');
  close(leaving[0].lengthM, 240.18, 0.2, 'straight line x route factor');
});
