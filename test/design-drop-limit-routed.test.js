'use strict';
// `pon.maxDropM` is the caller's drop limit, and when a network is supplied the drop is measured along
// the streets. PON clustering measured it straight-line x `routeFactor` and the routed length was never
// checked afterwards, so an estate whose two houses are 400 m apart as the crow flies and 800 m apart by
// road was clustered into one splitter site, billed 799.7 m of distribution cable for the second house's
// last leg, and answered `feasible: true` against `maxDropM: 500` with no warning, no note and no reason
// (gh#810). The straight-line estimate at the same input reads 480 m and is inside the limit, so
// supplying the graph improved the route and broke the limit in silence.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// A U with no top road: two 200 m legs north off a 400 m main road. The properties sit at the tops of
// the legs, 22 m off the centreline - 400 m apart straight-line (480 m at `routeFactor` 1.2, inside
// 500), and 800 m apart by road: down one leg, along the main road and up the other.
function uStreet() {
  return { edges: [
    { id: 'main', coords: [{ lat: 51.5, lon: -0.1000 }, { lat: 51.5, lon: -0.09423 }] },
    { id: 'west', coords: [{ lat: 51.5, lon: -0.1000 }, { lat: 51.5018, lon: -0.1000 }] },
    { id: 'east', coords: [{ lat: 51.5, lon: -0.09423 }, { lat: 51.5018, lon: -0.09423 }] }
  ] };
}

function houses() {
  return [
    { label: 'W', lat: 51.5020, lon: -0.1000 },
    { label: 'E', lat: 51.5020, lon: -0.09423 }
  ];
}

function design(extra) {
  return engine.design.synthesise(houses(), Object.assign({
    headEnd: { lat: 51.5, lon: -0.1000, name: 'PoP' },
    maxSnapM: 250,
    network: uStreet(),
    technology: 'pon',
    pon: { ratios: [8] }
  }, extra || {}), registry);
}

function dropReason(result) {
  return result.candidates[0].reasons.filter(function (r) {
    return r.indexOf('pon.maxDropM') !== -1;
  })[0];
}

test('a routed drop beyond pon.maxDropM refuses the candidate by name', function () {
  const result = design({ pon: { ratios: [8], maxDropM: 500 } });
  assert.strictEqual(result.ok, false, 'no candidate can meet the limit');
  assert.strictEqual(result.candidates[0].feasible, false);
  const sentence = dropReason(result);
  assert.ok(sentence, 'a sentence naming the limit: ' + result.candidates[0].reasons.join(' | '));
  // 799.7 m of distribution from the splitter site at `W` plus the 22.2 m drop spur to `E`.
  assert.ok(sentence.indexOf('821.9') !== -1, 'the routed length: ' + sentence);
  assert.ok(sentence.indexOf('"E" (d2)') !== -1, 'the address, by label and id: ' + sentence);
  assert.ok(sentence.indexOf('500') !== -1, 'the limit the caller set: ' + sentence);
  assert.ok(sentence.indexOf('street') !== -1, 'which measure broke it: ' + sentence);
});

test('the house that meets the limit is not named', function () {
  const result = design({ pon: { ratios: [8], maxDropM: 500 } });
  const sentence = dropReason(result);
  // `W` is the splitter site itself: its whole run is its own 22.2 m spur.
  assert.ok(sentence.indexOf('"W"') === -1, 'only the house over the limit is named: ' + sentence);
});

test('the same estate is feasible when the limit allows the route', function () {
  const result = design({ pon: { ratios: [8], maxDropM: 900 } });
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.best.feasible, true);
  assert.ok(!dropReason(result), 'no refusal at a limit the route meets');
});

test('the straight-line estimate still measures the limit on the direct distance', function () {
  // No graph: clustering's direct distance x `routeFactor` is exactly the length the design quotes for
  // the drop, so a limit inside it is already met and must not be re-judged as if it were routed.
  const result = design({ network: null, pon: { ratios: [8], maxDropM: 500 } });
  assert.ok(result.routeMethod.indexOf('straight-line') === 0, result.routeMethod);
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.best.feasible, true);
  assert.ok(!dropReason(result), 'no routed refusal without a graph');
});

done();
