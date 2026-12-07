'use strict';
// `fibreMetres` is one term with one definition: Σ span length x bundles x cable.fiberCount
// (AUTO-DESIGN.md, "Why fibre-metres, not metres"; GLOSSARY.md), and `design.js`'s `bomOf` computes
// it that way. The link BOM multiplied the *design* metres instead - route plus 3% overlength plus
// the 60 m of splice/closure reserve - so the same 12-fibre, 1164.22 m circuit answered 14389.8 here
// and 13970.6 from the documented formula: two numbers under one name (gh#330).
const { test, assert, close, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const link = engine.link;

function p(lat, lon) { return { lat: lat, lon: lon }; }

const A = { name: 'DC-West', lat: 51.5000, lon: -0.1020 };
const B = { name: 'DC-East', lat: 51.5000, lon: -0.0960 };
const ER = { a: 'sfp-plus-10g-er-40km', b: 'sfp-plus-10g-er-40km' };

// The block from test/link-design.test.js: two edge-disjoint legs round it, 526.52 m and 637.70 m.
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

function gridLink(extra) {
  return link.design(Object.assign({ sites: { a: A, b: B }, network: grid(), optics: ER }, extra || {}),
    registry);
}

test('fibre-metres is route x fibres, the formula the term is defined by', function () {
  const r = gridLink();
  // 526.52 + 637.70 = 1164.22 m of route on g652d-loose-12; x 12 = 13970.604, reported to 1 dp.
  close(r.bom.cableM, 1164.22, 0.01, 'the two routed legs');
  assert.strictEqual(r.bom.fibreMetres, 13970.6, 'got ' + r.bom.fibreMetres);
  // The design length is a different figure, and multiplying it by the fibre count is the formula
  // this test replaced: 1199.15 x 12 = 14389.8 (gh#330).
  close(r.bom.designM, 1199.15, 0.01, 'design length keeps its own meaning');
  assert.notStrictEqual(r.bom.fibreMetres, 14389.8, 'the design-metres product is not fibre-metres');
});

test('a single-model BOM satisfies fibreMetres = cableM x fiberCount', function () {
  const r = gridLink();
  const lines = r.bom.lengths;
  assert.ok(lines.length > 0, 'the BOM has span lines');
  for (const line of lines) assert.strictEqual(line.fiberCount, 12, 'default ladder is 12-fibre here');
  close(r.bom.fibreMetres, r.bom.cableM * 12, 0.1, '1164.22 x 12');
});

test('a wider cable carries the same route, more fibre-metres', function () {
  const r = gridLink({ cable: 'g652d-loose-24' });
  // Same 1164.22 m of route on a 24-fibre cable: x 24 = 27941.28, reported to 1 dp.
  close(r.bom.cableM, 1164.22, 0.01, 'route unchanged by the cable');
  assert.strictEqual(r.bom.fibreMetres, 27941.3, 'got ' + r.bom.fibreMetres);
});

test('a leased segment is not bought cable, so it adds no fibre-metres', function () {
  const plain = gridLink();
  const leased = gridLink({ thirdParty: [{ provider: 'ALT-NET', lengthM: 200, lossDb: 1, leg: 'a' }] });
  assert.strictEqual(leased.bom.fibreMetres, plain.bom.fibreMetres,
    'the light crosses 200 m of rented fibre; nobody buys cable for it');
  close(leased.bom.cableM, plain.bom.cableM, 0.01, 'route metres are the same');
});

done();
