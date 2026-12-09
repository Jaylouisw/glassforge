'use strict';
// The route form's key is `points` (docs/API.md), and a caller who writes `point` has drawn a route the
// cable calculation never measures. It was not refused, because `points` was not on the list the typed-
// field guard compares against: measured on main at 9f2cb26 through POST /api/design/length,
// `{"routeM":1000,"point":[...]}` answered 200 and priced 1000 x 1.03 = 1030 m of cable - the drawn
// route, 111.2 m, dropped without a word from the purchase order - while `{"point":[...]}` alone
// answered 400 `routeM is required`, naming a field the caller believes they sent. `cableToBuyForRoute`
// reads `points`; naming it beside the nine priced options is what makes the singular a near miss of a
// field the calculation does read, refused with the name it meant (gh#998).
const { test, assert, throws, done } = require('./harness');
const length = require('../engine/length');

// 0.001 deg of latitude is 111.2 m; the drawn route is not the 1000 m the
// caller also sent, which is the point - the typo silently substituted the bigger figure.
const ROUTE = [{ lat: 51.5, lon: -0.1 }, { lat: 51.501, lon: -0.1 }];

test('a singular "point" is a near miss of the route form field, not a key nobody reads', function () {
  const refusal = throws(function () { length.cableToBuy({ routeM: 1000, point: ROUTE }); },
    'did you mean "points"');
  assert.ok(refusal.message.indexOf('does not read the option "point"') !== -1,
    'the key that arrived is named: ' + refusal.message);
  assert.ok(refusal.message.indexOf('Fields it reads: routeM, overlengthPct, splices, spliceReserveM, ' +
    'closures, closureReserveM, dropReserveM, drumM, minimumPurchaseM, points') !== -1,
    'the nine priced options lead the list and the route key follows them: ' + refusal.message);
});

test('the route form refuses the same slip before it measures anything', function () {
  throws(function () { length.cableToBuyForRoute(ROUTE, { point: ROUTE }); },
    'did you mean "points"');
});

test('the route it should have measured still prices: 111.2 m, 111.2 x 1.03 = 114.54 design', function () {
  const answer = length.cableToBuyForRoute(ROUTE, {});
  assert.strictEqual(answer.routeM, 111.2, '0.001 deg of latitude is 111.2 m');
  assert.strictEqual(answer.designM, 114.54, '111.2 x 1.03 = 114.536, rounded to 2 dp');
});

done();
