'use strict';
// The answer is a purchase order a caller may send back - and the near-miss guard refused it.
//
// `cableToBuy` answers nine options plus the figures it computed from them, and its own comment says
// why the echo is load-bearing: `spliceReserveM` is echoed as a *rate* "so the response cannot be fed
// back" - a total under the rate's name doubled the reserve (designM 1150 -> 1330 on a 1 km route).
// The near-miss guard added later saw `drums` one edit from `drumM` and refused the calculation's own
// answer with `did you mean "drumM"?` - a wrong refusal, aimed at the caller who typed nothing wrong,
// and the round trip the module promises was gone. These cases pin both halves: a verbatim echo is a
// no-op, an echo the input no longer prices is refused by the figure it does, and a typo is still a
// typo.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');
const length = engine.length;

// 1000 m + 3% (30) + 2 x 30 splice + 1 x 20 closure = 1110 m of design length, one 2000 m drum.
const ANSWER = { routeM: 1000, splices: 2, closures: 1 };

test('a re-sent answer answers exactly what it answered', function () {
  const first = length.cableToBuy(ANSWER);
  const again = length.cableToBuy(first);
  assert.strictEqual(first.designM, 1110, 'design length');
  assert.strictEqual(again.designM, 1110, 'the echo does not add a term');
  assert.strictEqual(again.drums, 1);
  assert.strictEqual(again.purchaseM, 2000);
  assert.strictEqual(again.spareM, 890, '2000 - 1110');
  // Every line of the table survives the trip, so a caller that re-posts the answer keeps its plan.
  assert.deepStrictEqual(again.lines, first.lines);
});

test('drums is an answer, not a near miss of drumM', function () {
  // The failure this replaces: `cableToBuy({ routeM: 1000, drums: 1 })` threw
  // `does not read the option "drums" - did you mean "drumM"?` - a typo blamed for a figure the
  // calculation itself had answered. The route form answers it too, so it is echoed there as well.
  const answer = length.cableToBuy(ANSWER);
  assert.doesNotThrow(function () { length.cableToBuy({ routeM: 1000, drums: answer.drums }); });
  const route = length.cableToBuyForRoute([{ lat: 51.5, lon: -0.1 }, { lat: 51.6, lon: -0.1 }], {});
  const echoed = length.cableToBuyForRoute([{ lat: 51.5, lon: -0.1 }, { lat: 51.6, lon: -0.1 }], route);
  assert.strictEqual(echoed.designM, route.designM);
  assert.strictEqual(echoed.drums, route.drums);
});

test('an answer that disagrees with the input is refused by the figure it prices', function () {
  // `drums: 5` beside a 1000 m route is a caller setting a count this calculation does not set. It
  // is refused - never quietly answered with the one drum the input buys, which is the silence the
  // guard exists to prevent - and the sentence carries both numbers so the cause is visible.
  throws(function () { length.cableToBuy({ routeM: 1000, drums: 5 }); },
    'answers "drums" (1 from the input sent)', 'drums 5');
  throws(function () { length.cableToBuy({ routeM: 1000, designM: 5000 }); },
    'answers "designM" (1030 from the input sent)', 'designM 5000');
  // A stale answer carried beside a changed option: 10% of 1000 is 100 m, not the 30 m in the answer.
  const answer = length.cableToBuy(ANSWER);
  throws(function () { length.cableToBuy(Object.assign({}, answer, { overlengthPct: 10 })); },
    'answers "overlengthM" (100 from the input sent)', 'stale overlengthM');
});

test('a typo is still a typo beside an answer field', function () {
  // The guard was widened, not weakened: `drumm` is not a name the calculation answers under, so it
  // is still a near miss of the option `drumM` and still refused by name.
  throws(function () { length.cableToBuy({ routeM: 1000, drumm: 500 }); },
    'did you mean "drumM"', 'drumm');
  // ...and `drums` does not shield a second near miss in the same body.
  throws(function () { length.cableToBuy({ routeM: 1000, drums: 1, closure: 2 }); },
    'did you mean "closures"', 'closure beside drums');
});

done();
