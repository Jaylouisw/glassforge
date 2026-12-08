'use strict';
// `includeAllPlants` is the design envelope's only boolean, and it was read with `!!` - the one knob
// that never got the type guard its neighbours have (`routeFactor: "2"`, `maxSnapM: "50"`,
// `kmeansIterations: "8"`, `technology: "PON"` are all 400s). `!!` reads every non-empty string as
// true, so a caller who wrote "false" got the answer for true: measured on six houses south of one
// head end, `"includeAllPlants": "false"` answered a plant on 9 of 9 candidates (53,295 bytes of
// `candidates`) where `false` answered one (27,684). The flag is a true/false setting, and a value of
// the wrong type is refused by name rather than read by coercion.
//
// The one-plant answer is the winner's, so a client that applies `candidates[i].plant` when it is
// present is applying exactly one plant either way; the flag only widens that to every candidate.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const headEnd = { lat: 52.085, lon: 4.295 };
const demand = [0, 1, 2, 3, 4, 5].map(function (i) {
  return { name: 'h' + i, lat: 52.09 + i * 0.002, lon: 4.30 };
});

function run(extra) {
  return engine.design.synthesise(demand, Object.assign({ headEnd: headEnd }, extra || {}), registry);
}

// How many candidates carry their plant in the answer.
function plantsCarried(answer) {
  return answer.candidates.filter(function (c) { return c.plant !== undefined; }).length;
}

test('the baseline answer carries the winner\'s plant and no other', function () {
  const answer = run();
  assert.ok(answer.candidates.length > 1, 'the default search answers several candidates');
  assert.strictEqual(plantsCarried(answer), 1, 'only the winner carries its plant');
  const carrying = answer.candidates.filter(function (c) { return c.plant !== undefined; })[0];
  assert.strictEqual(carrying.label, answer.best.label, 'and the one that carries it is the winner');
});

test('false and null are off, and true is every candidate', function () {
  assert.strictEqual(plantsCarried(run({ includeAllPlants: false })), 1, 'false is the default');
  // `null` is "unset" everywhere else in this envelope (`network: null`, a null reserve), so a client
  // that clears the flag rather than omitting it is not wrong.
  assert.strictEqual(plantsCarried(run({ includeAllPlants: null })), 1, 'null is unset, not a fault');
  const all = run({ includeAllPlants: true });
  assert.strictEqual(plantsCarried(all), all.candidates.length, 'true is every candidate');
});

test('the string "false" is refused, not read as true', function () {
  // This is the defect: `!!"false"` is true, so the caller was answered the opposite setting.
  const err = throws(function () { run({ includeAllPlants: 'false' }); }, 'includeAllPlants', 'a string flag');
  assert.ok(String(err.message).indexOf('"false"') !== -1, 'the refusal quotes the value it was given');
  assert.ok(String(err.message).indexOf('a string') !== -1, 'and names it as a string');
});

test('a number is not a flag either', function () {
  // The sentence has to work for a value that is not a string: the caller is told what the field
  // reads and why a flag is not read by truthiness, not only that "false" is a string.
  const err = throws(function () { run({ includeAllPlants: 1 }); }, 'includeAllPlants', '1');
  assert.ok(String(err.message).indexOf('(a number)') !== -1, 'the refusal names the shape that arrived');
  assert.ok(String(err.message).indexOf('not read by truthiness') !== -1, 'and why the type matters');
  throws(function () { run({ includeAllPlants: 0 }); }, 'includeAllPlants', '0');
});

done();
