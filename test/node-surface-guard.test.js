'use strict';
// The Node 18 surface guard is a gate, so the gate gets a test: a table with the wrong names prints
// "No API newer than Node 18" for a tree that has one, and that sentence is the last thing anyone
// reads before a red Node 18 job twenty minutes later. Measured before gh#729: a scratch tree holding
// `a.union(b)` beside `[3, 1].toSorted()` answered exactly one finding, for `.toSorted(`, because the
// ES2024 Set family was not in the table.
//
// The needles themselves are read from the guard's tables rather than typed here: the guard scans
// every `.js` and `.ts` in the repo, this suite included, and `stripComments` leaves string text
// alone - so a needle quoted as a literal in this file would be a finding in this file.
const fs = require('fs');
const path = require('path');
const { test, assert, done } = require('./harness');
const guard = require('../scripts/check-node-surface');

/** The needle as the table spells it, built from parts so this file holds no copy of it. */
function needleOf(name) {
  return '.' + name + '(';
}

function entryFor(name) {
  const needle = needleOf(name);
  return guard.POST_18_METHODS.filter(function (row) { return row[0] === needle; })[0];
}

function whats(source) {
  return guard.scanSource('sample.ts', source).map(function (f) { return f.what + ' ' + f.since; });
}

// ES2024 Set.prototype methods: Chrome 122 / Node 22. Listed by name, because dropping one from the
// table is the regression this suite exists for and a loop over the table alone could not see it.
const SET_METHODS = ['union', 'intersection', 'difference', 'symmetricDifference',
  'isSubsetOf', 'isSupersetOf', 'isDisjointFrom'];

test('every ES2024 Set method is named in the table, with a replacement', function () {
  for (const name of SET_METHODS) {
    const entry = entryFor(name);
    assert.ok(entry, needleOf(name) + ' has no row in POST_18_METHODS');
    assert.strictEqual(entry[1], 'Node 22', name + ' is an ES2024 method: Node 22, not ' + entry[1]);
    assert.ok(entry[2] && entry[2].length > 8, name + ' says what to write instead');
  }
});

test('a call to one is a finding, named by API and version', function () {
  for (const name of SET_METHODS) {
    const needle = needleOf(name);
    // 2 x 30 m of splice reserve: the `any`-style arithmetic matters less than the message here.
    const source = 'const merged = left' + needle + 'right);\n';
    assert.deepStrictEqual(guard.scanSource('engine/x.ts', source), [{
      file: 'engine/x.ts', what: needle, since: 'Node 22', instead: entryFor(name)[2]
    }], name + ' passed the gate');
  }
});

test('a comment naming an API is not a use of it', function () {
  for (const name of SET_METHODS) {
    assert.deepStrictEqual(whats('// do not call left' + needleOf(name) + 'right)\nconst a = 1;\n'), [],
      name + ' in a line comment was read as code');
  }
  assert.deepStrictEqual(whats('/* left' + needleOf('union') + 'right) */\nconst a = 1;\n'), [],
    'a block comment was read as code');
});

test('the Node 18 boundary already in the table stays allowed', function () {
  // `Array.prototype.findLast` is legal on the floor (`lib` is ES2023 for exactly this reason), and
  // the row is kept to say so. A guard that refused it would refuse the repo's own engine.
  assert.deepStrictEqual(whats('const last = rows' + needleOf('findLast') + 'function (r) { return r; });\n'), []);
});

test('the pre-existing rows still catch what they caught before the table grew', function () {
  assert.deepStrictEqual(whats('const sorted = rows' + needleOf('toSorted') + ');\n'), [needleOf('toSorted') + ' Node 20']);
  // Spelled from parts for the same reason as the method needles: a literal here is a finding.
  const groupBy = 'Object' + '.' + 'groupBy';
  assert.deepStrictEqual(whats(groupBy + '(rows, function (r) { return r.id; });\n'), [groupBy + ' Node 21']);
});

test('no row is listed twice, and every row is a reason with a version', function () {
  // Two identical needles would report one use twice and read as two problems.
  const seen = new Set();
  for (const row of guard.POST_18.concat(guard.POST_18_METHODS)) {
    const key = row[0] + '|' + row[1];
    assert.ok(!seen.has(key), key + ' is listed twice');
    seen.add(key);
    assert.ok(/^Node \d\d$/.test(row[1]), row[0] + ' names no version');
    assert.ok(row[2] && row[2].length > 5, row[0] + ' says nothing to use instead');
  }
});

test('the repo this gate runs on has no finding, its own tables included', function () {
  // Drives the real walk, not a copy of it: the guard must exempt its own `.ts` and emitted `.js`
  // (their tables are string literals `stripComments` keeps) and still read every other file.
  const findings = [];
  for (const file of guard.sourceFiles()) {
    const relative = path.relative(path.join(__dirname, '..'), file).split(path.sep).join('/');
    if (guard.SELF.has(relative)) continue;
    findings.push.apply(findings, guard.scanSource(relative, fs.readFileSync(file, 'utf8')));
  }
  assert.deepStrictEqual(findings.map(function (f) { return f.file + ': ' + f.what; }), []);
  assert.strictEqual(guard.main([]), 0, 'the gate answers 0 on a clean tree');
});

done();
