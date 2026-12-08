'use strict';
// The refusal that names a house the planner never typed.
//
// A property the street graph cannot reach is a candidate refusal, and the sentence used to list
// the demand importer's internal ids (`d7, d19`) - the ordinal `demand.prepare` gives each row. A
// planner imported a CSV of addresses and reads `1 address(es) are not on the street network or not
// reachable along it: d2`, which names nothing in the file they sent, nothing on the canvas (a
// resolved house's node is named by its label) and nothing in the candidate table, which prints
// `reasons[0]` and therefore shows only that sentence. It names the address and the id now, the way
// `capacity()` names a splitter site and gh#347 names a closure.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

// One street segment beside the origin, 2.2 km long. `maxSnapM` defaults to 250 m, so a house at
// the origin is reachable and a house a degree away is not.
function network() {
  return { edges: [{ coords: [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.02 }] }] };
}

function synthesise(demand) {
  // `ratios: [8]` sat at the top level here and the engine read nothing: the search ran the default
  // three ratios and every assertion below passed because the 1:8 candidate happens to list first.
  // The ratio belongs to the `pon` block, and since gh#749 a top-level one is refused by name rather
  // than ignored - which is what made this suite fail and name the bug.
  return engine.design.synthesise(demand, {
    headEnd: { lat: 0, lon: 0.002 },
    network: network(),
    pon: { ratios: [8] }
  }, registry);
}

test('an unreachable house is refused by its label and its id, not by the id alone', function () {
  const result = synthesise([
    { label: 'Casa 1', lat: 0.0002, lon: 0.002 },
    { label: 'Casa Far', lat: 1, lon: 1 }
  ]);
  assert.strictEqual(result.ok, false);
  const candidate = result.candidates[0];
  const sentence = candidate.reasons.filter(function (r) {
    return r.indexOf('not on the street network') !== -1;
  })[0];
  assert.ok(sentence, 'a sentence naming the unreachable address: ' + candidate.reasons.join(' | '));
  // `d2` is the importer's ordinal for the second row; `Casa Far` is what the planner typed.
  assert.ok(sentence.indexOf('"Casa Far" (d2)') !== -1, sentence);
  assert.ok(sentence.indexOf('Casa 1') === -1, 'the reachable house is not named: ' + sentence);
});

test('an address-only row is named by its address', function () {
  const result = synthesise([
    { label: 'Casa 1', lat: 0.0002, lon: 0.002 },
    { address: '12 Calle 3', lat: -1, lon: -1 }
  ]);
  // `prepare` falls back to the address when a row carries no label, so the refusal reads the
  // street the planner will look for.
  const sentence = result.candidates[0].reasons.filter(function (r) {
    return r.indexOf('not on the street network') !== -1;
  })[0];
  assert.ok(sentence.indexOf('"12 Calle 3" (d2)') !== -1, sentence);
});

test('the count is still the number of unreachable addresses, and a label quoting is escaped', function () {
  const result = synthesise([
    { label: 'A "quoted" house', lat: 1, lon: 1 },
    { label: 'Another', lat: -1, lon: -1 },
    { label: 'Reachable', lat: 0.0002, lon: 0.002 }
  ]);
  const sentence = result.candidates[0].reasons.filter(function (r) {
    return r.indexOf('not on the street network') !== -1;
  })[0];
  assert.ok(sentence.indexOf('2 address(es)') === 0, sentence);
  // One line, and the label's own quote does not end the quoted name early.
  assert.ok(sentence.indexOf('"A \\"quoted\\" house" (d1)') !== -1, sentence);
  assert.ok(sentence.indexOf('"Another" (d2)') !== -1, sentence);
});

done();
