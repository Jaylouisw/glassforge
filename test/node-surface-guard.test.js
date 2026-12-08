'use strict';
// The Node 18 surface guard is the only thing that catches an API newer than the CI floor before the
// oldest job does - the dev machine runs Node 26. A table with no entry is a gate with a hole, and a
// hole is invisible from a green run: `a.union(b)` passes here and dies as `a.union is not a function`
// on the Node 18 job twenty minutes later (gh#729). So the guard gets the same treatment as the `any`
// scanner: it exports its scan and this suite drives it in both directions - a needle is caught, a
// comment naming it is not, and the documented Node 18 boundary stays allowed.
//
// The guard reads source text and does not strip string literals, so a fixture here spells its sample
// code in pieces (`'a.' + name + '(b)'`). Written out, a fixture would be a finding on this very file.
const { test, assert, done } = require('./harness');
const { findPost18 } = require('../scripts/check-node-surface');

/** Just the needles a source trips, in table order: that is the whole contract of the scan. */
function whats(source) {
  return findPost18(source).map(function (f) { return f.what; });
}

test('every ES2024 Set method is a finding with a concrete replacement', function () {
  // All seven arrived in ES2024 (Chrome 122 / V8 12.3 -> Node 22). Node 18 has none of them, so a
  // green local run on Node 26 is exactly the trap the guard exists to close.
  const methods = ['union', 'intersection', 'difference', 'symmetricDifference',
    'isSubsetOf', 'isSupersetOf', 'isDisjointFrom'];
  for (const name of methods) {
    const found = findPost18('const x = a.' + name + '(b);\n');
    assert.strictEqual(found.length, 1, '.' + name + '( should be one finding');
    assert.strictEqual(found[0].what, '.' + name + '(');
    assert.strictEqual(found[0].since, 'Node 22');
    // A finding that does not say what to type instead is a riddle, not a remedy.
    assert.ok(found[0].instead && found[0].instead.length > 4,
      '.' + name + '( needs a replacement');
  }
});

test('the issue reproduction trips on the Set call as well as on toSorted', function () {
  const setCall = 'a.' + 'union' + '(b)';
  const sortedCall = '[3, 1].' + 'toSorted' + '()';
  const src = 'export function merge(a: Set<string>, b: Set<string>): Set<string> {\n' +
    '  return ' + setCall + ';\n' +
    '}\nexport const sorted = ' + sortedCall + ';\n';
  // Measured before the fix: only the toSorted needle - the Set call passed the gate in silence.
  assert.deepStrictEqual(whats(src), ['.' + 'toSorted' + '(', '.' + 'union' + '(']);
});

test('a comment or doc line naming a banned API is text, not a use', function () {
  const commented = '// a.' + 'union' + '(b) is Node 22\n' +
    '/* .' + 'difference' + '( too */\nconst y = 1;\n';
  assert.deepStrictEqual(whats(commented), []);
});

test('the documented Node 18 boundary stays allowed', function () {
  // `.findLast(` is in the table to say "18 has this". If it became a finding, the guard would refuse
  // legal code, which the `any` scanner was once doing too.
  assert.deepStrictEqual(
    whats('const last = list.' + 'findLast' + '(function (x) { return x.ok; });\n'), []);
});

test('a plain property read is not a call', function () {
  const src = 'const names = { union: 1 };\nconst v = names.' + 'union' + ';\n';
  assert.deepStrictEqual(whats(src), []);
});

done();
