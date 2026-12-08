'use strict';
// A circuit with one leg is described as one leg, in every sentence it carries.
//
// gh#567 fixed the refusal half: a graph that never connected the sites answered `notes: []` instead
// of "Both legs are routed along the 2-edge duct/street graph" beside a `reasons` that said no route
// was found. The build half of the same sentence was still wrong: the note is written when the graph
// is parsed, before anything is routed, so a circuit that ends up with ONE leg - `protection:
// "single"`, a graph with a single route, or two sites on one vertex - answered `legs: 1`,
// `diversity.legs: 1`, and then the note "Both legs are routed along the 6-edge duct/street graph" in
// the same object as "there is one leg and no protection". Measured on the grid in
// `test/link-design.test.js`, protection "single": one leg, and the first of three notes claimed two.
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

// The same no-crossing block as test/link-design.test.js: two ways round, neither through the middle.
function grid() {
  return { edges: [
    { id: 'north', coords: [p(51.5010, -0.1020), p(51.5010, -0.0960)] },
    { id: 'south', coords: [p(51.4995, -0.1020), p(51.4995, -0.0960)] },
    { id: 'a-north', coords: [p(51.5000, -0.1020), p(51.5010, -0.1020)] },
    { id: 'a-south', coords: [p(51.5000, -0.1020), p(51.4995, -0.1020)] },
    { id: 'b-north', coords: [p(51.5000, -0.0960), p(51.5010, -0.0960)] },
    { id: 'b-south', coords: [p(51.5000, -0.0960), p(51.4995, -0.0960)] }
  ] };
}

// One corridor between the sites: a graph that offers exactly one route.
function corridor() {
  return { edges: [
    { id: 'only', coords: [p(51.5000, -0.1020), p(51.5000, -0.0960)] }
  ] };
}

function routeNotes(r) {
  return r.notes.filter(function (note) { return /routed along the .* duct\/street graph/.test(note); });
}

test('a single-protection circuit does not claim both legs in its notes', function () {
  const r = link.design({ sites: { a: A, b: B }, network: grid(), optics: ER, protection: 'single' }, registry);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.legs.length, 1, 'protection single builds one leg');
  const notes = routeNotes(r);
  assert.strictEqual(notes.length, 1, 'one sentence about how the legs were measured: ' + JSON.stringify(r.notes));
  // The grid has six edges. 415.3 m across, with the corners: the route is the graph's, not the chord.
  assert.ok(notes[0].indexOf('The leg is routed along the 6-edge duct/street graph') === 0,
    'one leg is called one leg: ' + notes[0]);
  assert.strictEqual(notes[0].indexOf('Both legs'), -1,
    'a one-leg result may not say both legs were routed: ' + notes[0]);
});

test('a graph with a single route describes its one leg once, and does not contradict itself', function () {
  const r = link.design({ sites: { a: A, b: B }, network: corridor(), optics: ER }, registry);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.legs.length, 1, 'a single-route graph builds one leg');
  assert.strictEqual(r.diversity.method, 'single-route');
  const notes = routeNotes(r);
  assert.strictEqual(notes.length, 1, JSON.stringify(r.notes));
  assert.ok(notes[0].indexOf('The leg is routed along the 1-edge duct/street graph') === 0,
    'one leg, 1-edge graph: ' + notes[0]);
  const oneRoute = r.notes.filter(function (note) { return note.indexOf('exactly one route') !== -1; });
  assert.strictEqual(oneRoute.length, 1, 'the single-route sentence is still there: ' + JSON.stringify(r.notes));
  // The two sentences must agree on the count, which is the defect: they did not.
  assert.strictEqual(notes[0].indexOf('Both legs'), -1, notes[0]);
});

test('a two-leg circuit still says both legs were routed along the graph', function () {
  const r = link.design({ sites: { a: A, b: B }, network: grid(), optics: ER }, registry);
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.legs.length, 2, 'the default is a diverse pair on this grid');
  // 0.006 deg of longitude at 51.5 is 415.3 m; south leg 415.3 + 2 x 55.6 = 526.5 m, north leg
  // 415.3 + 2 x 111.2 = 637.7 m - the lengths prove the sentence is about a routed pair.
  close(r.legs[0].routedM, 526.5, 0.3, 'south leg');
  close(r.legs[1].routedM, 637.7, 0.3, 'north leg');
  const notes = routeNotes(r);
  assert.strictEqual(notes.length, 1, JSON.stringify(r.notes));
  assert.ok(notes[0].indexOf('Both legs are routed along the 6-edge duct/street graph') === 0,
    'two legs are called two: ' + notes[0]);
});

done();
