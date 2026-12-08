'use strict';
// A span's design length is the length of every cable it pulls (SPEC §5):
//
//   design length = route + overlength% + splices x 30 m + closures x 20 m + extra reserve
//
// and `bundles` is how many whole cables run that one route. The BOM multiplied the *route* term by
// the bundle count and then added one cable's splice and closure reserves, so a 2 x 12 span was
// bought with the second cable's slack missing. On 1,900 m of g652d-loose-12 with one splice and one
// closure that read 3,964 m, two drums and 36 m of spare - where the two cables need
// 2 x (1,900 x 1.03 + 30 + 20) = 4,014 m, so the order was a 2,000 m drum short on a span that was
// 14 m over its second drum. `line.designM` is documented as "what is bought, which covers every
// cable in the bundle"; that sentence only holds when the reserves are per cable too, because slack
// at a joint is left once by each cable a crew pulls through it.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const length = engine.length;

function bundledSpan(lengthM, extra) {
  return Object.assign({
    id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: lengthM
  }, extra || {});
}

function only(span) {
  const bom = length.billOfMaterials({ nodes: [], spans: [span] }, registry, {});
  return { line: bom.lines[0], row: bom.byCable[0] };
}

test('a 2 x 12 span is bought with both cables\u2019 splice and closure reserves', function () {
  // 1,900 x 1.03 = 1,957 m per cable; + 30 (one splice) + 20 (one closure) = 2,007 m per cable;
  // x 2 cables = 4,014 m. At a 2,000 m drum that is 3 drums, 6,000 m bought, 1,986 m spare.
  const r = only(bundledSpan(1900, { bundles: 2, splices: 1, closures: 1 }));
  assert.strictEqual(r.line.designM, 4014, 'the bundle\u2019s design length');
  assert.strictEqual(r.row.designM, 4014, 'the per-model design length');
  assert.strictEqual(r.row.drums, 3, 'the second cable\u2019s slack pushes the order over its second drum');
  assert.strictEqual(r.row.purchaseM, 6000, 'three 2,000 m drums');
  assert.strictEqual(r.row.spareM, 1986, '6,000 - 4,014');
});

test('the same span on one cable is unchanged: 2,007 m, two drums', function () {
  // 1,900 x 1.03 = 1,957; + 50 = 2,007; 2,007 / 2,000 rounds up to 2 drums, 4,000 m bought.
  const r = only(bundledSpan(1900, { bundles: 1, splices: 1, closures: 1 }));
  assert.strictEqual(r.line.designM, 2007, 'one cable\u2019s design length');
  assert.strictEqual(r.row.drums, 2, 'two drums');
  assert.strictEqual(r.row.purchaseM, 4000, '4,000 m bought');
});

test('a bundle with no reserves is the route twice, as it always was', function () {
  // 1,900 x 1.03 x 2 = 3,914 m - the overlength was already charged per cable, and still is.
  const r = only(bundledSpan(1900, { bundles: 2 }));
  assert.strictEqual(r.line.designM, 3914, 'two cables, 3% overlength each');
  assert.strictEqual(r.row.drums, 2, '3,914 m fits two 2,000 m drums');
});

test('a span\u2019s own extra reserve is added once, not once per cable', function () {
  // `dropReserveM` is metres added to the span (SPEC §5's "extra reserve"), not a per-cable term:
  // 2 x 2,007 + 10 = 4,024 m.
  const r = only(bundledSpan(1900, { bundles: 2, splices: 1, closures: 1, dropReserveM: 10 }));
  assert.strictEqual(r.line.designM, 4024, 'two cables plus the span\u2019s own 10 m');
});

done();
