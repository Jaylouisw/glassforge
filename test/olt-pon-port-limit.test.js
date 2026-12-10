'use strict';
// The OLT has a port count, and a splitter site needs a port of its own - so a plant with more
// sites than ports is a fibre that lands on no port (gh#636).
//
// The gate read `maxSplitRatio` and the total ONT count and nothing else, so nine splitter sites on
// an eight-port OLT validated clean, budgeted nine ONTs `ok` and priced a bill of materials, while
// `engine/design.js` refused the same shape by name ("needs 9 PON port(s) but gpon-c-plus-8 has 8").
// The designer and the gate describing one plant two ways is the drift gh#1012 and gh#1023 are
// about, so the count lives in `network.capacity()` - the function that already holds the OLT's
// limits - and `validate` pushes its problems onto `errors` like every other capacity fault.
//
// The unit is the SITE, not the splitter node: a cascade is legal and the second splitter is fed by
// the first one's output, so the pair spends one feeder fibre and one port. Counting nodes would
// refuse every plant with a cascade behind one site.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const NL = String.fromCharCode(10);

/** OLT -> `sites` splitters fed directly from it, each with one ONT behind it. */
function star(sites, oltModel) {
  const nodes = [{ id: 'n0', type: 'olt', model: oltModel, name: 'OLT', lat: 51.5, lon: -0.1 }];
  const spans = [];
  for (let i = 1; i <= sites; i++) {
    const lat = 51.5 + i * 0.001;
    nodes.push({ id: 'sp' + i, type: 'splitter', model: 'plc-1x8-sca', name: 'Site ' + i, lat: lat, lon: -0.1 });
    nodes.push({ id: 'o' + i, type: 'ont', model: 'gpon-ont-4ge', name: 'House ' + i, lat: lat, lon: -0.0998 });
    spans.push({ id: 'f' + i, from: 'n0', to: 'sp' + i, cable: 'g652d-loose-12', lengthM: 100 + i });
    spans.push({ id: 'd' + i, from: 'sp' + i, to: 'o' + i, cable: 'g657a2-drop-1', lengthM: 20 });
  }
  return { id: 'ports', name: 'Ports', nodes: nodes, spans: spans };
}

/** OLT -> splitter -> splitter -> ONT: two stages, one feeder fibre, one PON port. */
function cascade(oltModel) {
  return {
    id: 'cascade',
    name: 'Cascade',
    nodes: [
      { id: 'n0', type: 'olt', model: oltModel, name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'sp1', type: 'splitter', model: 'plc-1x2-sca', name: 'Stage 1', lat: 51.501, lon: -0.1 },
      { id: 'sp2', type: 'splitter', model: 'plc-1x8-sca', name: 'Stage 2', lat: 51.502, lon: -0.1 },
      { id: 'o1', type: 'ont', model: 'gpon-ont-4ge', name: 'House', lat: 51.5025, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n0', to: 'sp1', cable: 'g652d-loose-12', lengthM: 200 },
      { id: 's2', from: 'sp1', to: 'sp2', cable: 'g652d-loose-12', lengthM: 50 },
      { id: 's3', from: 'sp2', to: 'o1', cable: 'g657a2-drop-1', lengthM: 30 }
    ]
  };
}

const EIGHT = 'gpon-c-plus-8';     // ports: 8
const ONE = 'uf-gp-b-plus-1';      // ports: 1, and GPON, so a gpon ONT is its own type

test('nine splitter sites on an eight-port OLT is a refusal, not a clean plant', function () {
  const plant = star(9, EIGHT);
  const check = engine.network.validate(plant, registry);
  // 9 sites, one feeder fibre each; the chassis has 8 ports.
  // The count clause names the term it is made of since gh#1087 (a home run needs a port too, and
  // the ways out differ), so this sentence reads the sites out rather than "one feeder fibre per
  // splitter site". The tail reads the chassis count as a floor
  // since gh#636 - "at least 9 ports" - because no catalogue row has exactly nine (see the floor
  // test below).
  const sentence = 'the plant needs 9 PON port(s) - 9 splitter sites, one fibre each - but ' +
    EIGHT + ' has 8: feed one site from another splitter, which spends one port for the pair, or ' +
    'name an OLT with at least 9 ports';
  assert.deepStrictEqual(check.errors, [sentence], JSON.stringify(check.errors));
  assert.strictEqual(check.ok, false);
});

test('the capacity row and the gate give the same sentence, and the count is the sites', function () {
  const plant = star(9, EIGHT);
  const cap = engine.network.capacity(plant, registry);
  assert.strictEqual(cap.ponPorts, 9, 'nine sites are nine feeder fibres');
  assert.deepStrictEqual(cap.problems, engine.network.validate(plant, registry).errors,
    'one count, one sentence: ' + JSON.stringify(cap.problems));
});

test('eight sites on an eight-port OLT is exactly the chassis, and stays clean', function () {
  const plant = star(8, EIGHT);
  const check = engine.network.validate(plant, registry);
  assert.deepStrictEqual(check.errors, [], JSON.stringify(check.errors));
  const cap = engine.network.capacity(plant, registry);
  assert.strictEqual(cap.ponPorts, 8);
  assert.deepStrictEqual(cap.problems, []);
});

test('a cascade behind one site spends one port, so it is not refused', function () {
  // Two splitter NODES, one SITE: the second is fed by the first one's output. Counting nodes would
  // refuse this plant on a one-port chassis.
  const plant = cascade(ONE);
  const check = engine.network.validate(plant, registry);
  assert.deepStrictEqual(check.errors, [], JSON.stringify(check.errors));
  const cap = engine.network.capacity(plant, registry);
  assert.strictEqual(cap.ponPorts, 1, 'the second stage shares the first stage port');
  assert.strictEqual(cap.splitters, 2, 'both stages are still splitters');
});

test('two sites on a one-port OLT is the same fault, in the same words', function () {
  const plant = star(2, ONE);
  const check = engine.network.validate(plant, registry);
  assert.strictEqual(check.errors.length, 1, JSON.stringify(check.errors));
  assert.ok(check.errors[0].indexOf('needs 2 PON port(s)') !== -1, check.errors[0]);
  assert.ok(check.errors[0].indexOf(ONE + ' has 1') !== -1, check.errors[0]);
});

test('the way out names a chassis that can exist: a floor, not an exact count', function () {
  // The third remedy read "or name an OLT with 9 ports" for this plant, and no OLT in the catalogue
  // has nine: the port counts are 1, 4, 8, 16, 32, 64, 112, 128 and 256, so a planner following
  // that advice searched for a model that cannot exist. Nine sites are served by any chassis of
  // nine ports or more (a 16-port one is the smallest), so the count is a floor and the sentence
  // says so.
  const exact = registry.all('olt').filter(function (o) { return o.ports === 9; });
  assert.deepStrictEqual(exact, [], 'no catalogue chassis has exactly nine ports');
  const check = engine.network.validate(star(9, EIGHT), registry);
  assert.strictEqual(check.errors.length, 1, JSON.stringify(check.errors));
  assert.ok(check.errors[0].indexOf('or name an OLT with at least 9 ports') !== -1, check.errors[0]);
  assert.ok(check.errors[0].indexOf(EIGHT + ' has 8') !== -1, check.errors[0]);
});

test('a splitter drawn but not connected is not a port yet', function () {
  // A site hanging off no span is a drawing in progress: it already carries the "not connected"
  // warning, and charging it a port would refuse the file the planner is still drawing.
  const plant = star(8, EIGHT);
  plant.nodes.push({ id: 'sp9', type: 'splitter', model: 'plc-1x8-sca', name: 'Site 9', lat: 51.6, lon: -0.1 });
  const check = engine.network.validate(plant, registry);
  assert.deepStrictEqual(check.errors, [], JSON.stringify(check.errors));
  assert.ok(check.warnings.some(function (w) {
    return w.indexOf('"sp9"') !== -1 && w.indexOf('not connected') !== -1;
  }), 'the stray site is still named: ' + JSON.stringify(check.warnings));
  assert.strictEqual(engine.network.capacity(plant, registry).ponPorts, 8);
});

/** A 12-house line, `step` degrees apart, south of one head end. */
function estate() {
  const rows = ['label,lat,lon'];
  for (let i = 0; i < 12; i++) {
    rows.push('Casa ' + i + ',' + (51.500 + i * 0.0006).toFixed(6) + ',' + (-0.100 - i * 0.0005).toFixed(6));
  }
  return rows.join(NL);
}

test('the gate counts what the designer counts', function () {
  // Auto-design never builds a cascade, so its `metrics.splitters` is its port count - and the
  // candidate it refuses for "needs N PON port(s)" must be the plant this gate refuses too.
  const design = engine.design.synthesise(estate(), {
    headEnd: { lat: 51.4985, lon: -0.1004 }, technology: 'pon', pon: { ratios: [8], maxDropM: 500 }
  }, registry);
  const winner = design.best;
  assert.ok(winner, 'the 12-house estate should design at 1:8 inside the drop limit');
  const cap = engine.network.capacity(design.plant, registry);
  assert.strictEqual(cap.ponPorts, winner.metrics.splitters,
    'the gate reads the count the ranking refused on');
  assert.ok(cap.ponPorts <= cap.ports, cap.ponPorts + ' sites on ' + cap.ports + ' ports');
  assert.deepStrictEqual(engine.network.validate(design.plant, registry).errors, [],
    'a design the engine ranks as best must be a plant the gate accepts');
});

test('the designer and the gate refuse the same over-subscribed plant by name', function () {
  // A 60 m drop limit puts every house on its own site: 12 sites, 8 ports. The designer says
  // "needs 12 PON port(s) but gpon-b-plus-8 has 8" - the fault the gate now names too.
  const design = engine.design.synthesise(estate(), {
    headEnd: { lat: 51.4985, lon: -0.1004 }, technology: 'pon', pon: { ratios: [8], maxDropM: 60 }
  }, registry);
  assert.strictEqual(design.best, null, '12 sites cannot fit 8 ports');
  const reasons = design.candidates.reduce(function (all, c) { return all.concat(c.reasons); }, []);
  assert.ok(reasons.some(function (r) {
    return r.indexOf('the plant needs 12 PON port(s)') !== -1 && r.indexOf('has 8') !== -1;
  }), JSON.stringify(reasons.slice(0, 6)));
  // The plant the same clustering builds is the one the gate refuses, counting the sites.
  const check = engine.network.validate(star(12, EIGHT), registry);
  assert.ok(check.errors.some(function (e) {
    return e.indexOf('the plant needs 12 PON port(s)') !== -1;
  }), JSON.stringify(check.errors));
});

/** OLT -> `n` customers, one span each, no splitter: `n` fibres leave `n` ports (gh#1087). */
function homeRuns(n, oltModel) {
  const nodes = [{ id: 'n0', type: 'olt', model: oltModel, name: 'OLT', lat: 51.5, lon: -0.1 }];
  const spans = [];
  for (let i = 1; i <= n; i++) {
    nodes.push({ id: 'o' + i, type: 'ont', model: 'gpon-ont-4ge', name: 'House ' + i, lat: 51.501, lon: -0.1 + i * 0.0005 });
    spans.push({ id: 's' + i, from: 'n0', to: 'o' + i, cable: 'g652d-loose-12', lengthM: 90 + i });
  }
  return { id: 'home-runs', name: 'Home runs', nodes: nodes, spans: spans };
}

test('a customer fed straight from the OLT spends a port, so nine home runs need nine', function () {
  // gh#1087: the count was splitter SITES only, so a customer with no splitter on its path was a
  // fibre leaving the OLT and landing on no port - nine ONTs on an eight-port chassis validated
  // clean, budgeted ok and priced a bill of materials.
  const plant = homeRuns(9, EIGHT);
  const cap = engine.network.capacity(plant, registry);
  assert.strictEqual(cap.ponPorts, 9, 'nine home runs are nine fibres');
  const check = engine.network.validate(plant, registry);
  assert.strictEqual(check.ok, false, JSON.stringify(check.errors));
  assert.strictEqual(check.errors.length, 1, JSON.stringify(check.errors));
  const sentence = 'the plant needs 9 PON port(s) - 9 customers fed straight from the OLT, one ' +
    'fibre each - but ' + EIGHT + ' has 8: put a splitter in front of those customers, so one port ' +
    'serves the whole branch, or name an OLT with at least 9 ports';
  assert.strictEqual(check.errors[0], sentence);
});

test('eight home runs on an eight-port OLT is exactly the chassis, and stays clean', function () {
  const plant = homeRuns(8, EIGHT);
  const check = engine.network.validate(plant, registry);
  assert.deepStrictEqual(check.errors, [], JSON.stringify(check.errors));
  assert.strictEqual(engine.network.capacity(plant, registry).ponPorts, 8);
});

test('a site and a home run add up: eight home runs plus one site is nine ports', function () {
  // The two terms are one count. Eight customers on their own fibres plus a ninth fibre into one
  // 1:8 site is nine fibres from eight ports, whatever mix of customers and sites they end on.
  const plant = homeRuns(8, EIGHT);
  plant.nodes.push({ id: 'sp1', type: 'splitter', model: 'plc-1x8-sca', name: 'Site 1', lat: 51.502, lon: -0.1 });
  plant.spans.push({ id: 'f1', from: 'n0', to: 'sp1', cable: 'g652d-loose-12', lengthM: 200 });
  for (let i = 1; i <= 4; i++) {
    plant.nodes.push({ id: 'q' + i, type: 'ont', model: 'gpon-ont-4ge', name: 'Flat ' + i, lat: 51.503, lon: -0.1 + i * 0.0004 });
    plant.spans.push({ id: 'd' + i, from: 'sp1', to: 'q' + i, cable: 'g657a2-drop-1', lengthM: 25 });
  }
  const cap = engine.network.capacity(plant, registry);
  assert.strictEqual(cap.ponPorts, 9, '8 customers plus 1 site');
  const check = engine.network.validate(plant, registry);
  assert.strictEqual(check.errors.length, 1, JSON.stringify(check.errors));
  assert.ok(check.errors[0].indexOf('1 splitter site and 8 customers fed straight from the OLT') !== -1,
    check.errors[0]);
  // One site cannot be cascaded behind another, so the way out is the customer's, not the site's.
  assert.ok(check.errors[0].indexOf('put a splitter in front of those customers') !== -1,
    check.errors[0]);
});

test('an enclosure is the fibre-management point: its drops are the box, not the chassis', function () {
  // The boundary of the rule, and it is deliberate. A closure terminates a cable, and what it fans
  // out from there is its own cable-port count (`ports`) and the cable's `strands` - not a fibre of
  // the chassis. Two customers out of one joint on a one-port card are one fibre into the box, which
  // is exactly how every NAP and hardened terminal in the catalogue is modelled
  // (test/parts-nap-12.test.js hangs twelve drops off one). A plant whose customers have neither an
  // enclosure nor a splitter between them and the OLT is where the count bites.
  const plant = {
    id: 'closure-fan', name: 'Closure fan',
    nodes: [
      { id: 'n0', type: 'olt', model: ONE, name: 'OLT', lat: 51.5, lon: -0.1 },
      { id: 'c1', type: 'closure', model: 'mufa-inline-24', name: 'Joint', lat: 51.501, lon: -0.1 },
      { id: 'o1', type: 'ont', model: 'gpon-ont-4ge', name: 'House 1', lat: 51.502, lon: -0.1002 },
      { id: 'o2', type: 'ont', model: 'gpon-ont-4ge', name: 'House 2', lat: 51.502, lon: -0.0998 }
    ],
    spans: [
      { id: 's0', from: 'n0', to: 'c1', cable: 'g652d-loose-12', lengthM: 150 },
      { id: 's1', from: 'c1', to: 'o1', cable: 'g657a2-drop-1', lengthM: 40 },
      { id: 's2', from: 'c1', to: 'o2', cable: 'g657a2-drop-1', lengthM: 45 }
    ]
  };
  const cap = engine.network.capacity(plant, registry);
  // No splitter site and no home run: the two customers are behind the box, so the chassis count
  // reads 0 - the box's feeder fibres are its own (`ports` bounds them, and the cable's `strands`
  // is the other half nobody declared here). What matters is that the plant is not refused, and
  // that the count does not pretend to be two.
  assert.strictEqual(cap.ponPorts, 0, 'a box is not a splitter site and its drops are not home runs');
  assert.deepStrictEqual(engine.network.validate(plant, registry).errors, [],
    'a one-port card carries the box, and the box carries its drops');
});

test('a customer drawn but not connected is not a port yet', function () {
  // The mirror of the stray site: an ONT hanging off no span is a drawing in progress, carries the
  // "not connected" warning, and charging it a port would refuse the file the planner is drawing.
  const plant = homeRuns(8, EIGHT);
  plant.nodes.push({ id: 'stray', type: 'ont', model: 'gpon-ont-4ge', name: 'House 9', lat: 51.51, lon: -0.1 });
  const check = engine.network.validate(plant, registry);
  assert.deepStrictEqual(check.errors, [], JSON.stringify(check.errors));
  assert.ok(check.warnings.some(function (w) {
    return w.indexOf('"stray"') !== -1 && w.indexOf('not connected') !== -1;
  }), 'the stray ONT is still named: ' + JSON.stringify(check.warnings));
  assert.strictEqual(engine.network.capacity(plant, registry).ponPorts, 8);
});

done();
