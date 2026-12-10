'use strict';
// parts/cable/g652d-adss-12.json quoted Corning's generated product spec sheet for ordering code
// 012ELE-T3322A20, and that generator address stopped producing it: on 2026-12-10 (/EMEA/, /AU/,
// /DE/, /GB/, /IT/, /ES/, /PL/) it answered HTTP 500 with Corning's own error page - text/html, 69 kB
// - and 404 on /US/ and /FR/, while 024/036/048/060/072/096/144ELE-T3322A20 still generated a PDF.
// No Wayback capture of either failing address existed, so the row cites the live product page for
// the same code, which resolves 200 and prints every figure the note quotes.
// This suite holds the row to that citation, so a later "repair" back to the generator path re-cites
// an address nobody can open - and, driven through cableForSpan, keeps the row the aerial rung a
// twelve-strand pole route names.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const MODEL = 'g652d-adss-12';
const PAGE = 'https://ecatalog.corning.com/optical-communications/EMEA/en/p/012ELE-T3322A20';

test('the twelve-fibre aerial row cites a page that resolves, not the generator that 500s', function () {
  const row = registry.get('cable', MODEL);
  assert.strictEqual(row.sourceUrl, PAGE, 'sourceUrl is the product page for the code: ' + row.sourceUrl);
  assert.ok(row.sourceUrl.indexOf('012ELE-T3322A20') !== -1,
    'and of the ordering code this row is: ' + row.sourceUrl);
  assert.ok(row.sourceUrl.indexOf('generate-product-specsheet') === -1,
    'never the generator path, which answers an HTTP 500 error page: ' + row.sourceUrl);
  // The sibling rows still cite the generator, and do not need the same repair - say so, or a lane
  // "fixes" ten rows whose sheets still generate.
  const s96 = registry.get('cable', 'g652d-adss-96');
  assert.ok(s96.sourceUrl.indexOf('generate-product-specsheet') !== -1,
    'the 96F sibling still cites the generator, which answers a PDF for it: ' + s96.sourceUrl);
});

test('the note records where the sheet lives and why the URL looks like that', function () {
  const row = registry.get('cable', MODEL);
  assert.ok(row.notes.indexOf('WHERE THIS SHEET LIVES') !== -1,
    'the note names the section that carries the re-citation');
  assert.ok(row.notes.indexOf('HTTP 500') !== -1, 'and that the generator answers a 500');
  assert.ok(row.notes.indexOf('Internet Archive') !== -1,
    'and that no capture existed to cite through instead');
  // The family decision the page supports: a reel CEILING is not a putup, so no drumM.
  assert.strictEqual(row.drumM, undefined, 'no drum is published as a putup: ' + row.drumM);
  assert.ok(row.notes.indexOf('6000 m') !== -1, 'and the note says what that ceiling is');
});

test('a twelve-strand aerial span still names the row, and the duct ladder still does not', function () {
  // 700 m is a pole route, far over DROP_CABLE_MAX_M (300), so the ladder rule applies and
  // cableFor takes the smallest rung that carries 12 fibres.
  const DUCT = ['g652d-loose-24', 'g652d-loose-12'];
  const AERIAL = DUCT.concat([MODEL]);
  assert.strictEqual(engine.design.cableForSpan(12, 700, DUCT, registry).model, 'g652d-loose-12',
    'a duct-only ladder buys the gel-filled duct rung');
  // Both 12-fibre rungs fit; the tie breaks on model id, and g652d-adss-12 sorts before
  // g652d-loose-12, so the row is named INSTEAD of the duct twin, not beside it.
  assert.strictEqual(engine.design.cableForSpan(12, 700, AERIAL, registry).model, MODEL,
    'aerial ladder bought ' + engine.design.cableForSpan(12, 700, AERIAL, registry).model);
  // And it is still budgetable at every window the row publishes - the citation change moved no figure.
  assert.deepStrictEqual(registry.get('cable', MODEL).attenuationDbPerKm,
    { '1270': 0.47, '1310': 0.35, '1330': 0.40, '1490': 0.22, '1550': 0.21 });
});

done();
