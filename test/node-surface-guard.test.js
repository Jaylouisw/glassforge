'use strict';
// The Node 18 surface guard is a gate, so the gate gets a test: a table with the wrong names prints
// "No API newer than Node 18" for a tree that has one, and that sentence is the last thing anyone
// reads before a red Node 18 job twenty minutes later. Measured before gh#729: a scratch tree holding
// `a.union(b)` beside `[3, 1].toSorted()` answered exactly one finding, for `.toSorted(`, because the
// ES2024 Set family was not in the table.
//
// The needles themselves are read from the guard's tables rather than typed here: the guard scans
// every `.js` and `.ts` in the repo, this suite included, and since gh#979 `maskNonCode` blanks string
// text before it looks - so a literal needle in this file would not be a finding, and the suite would
// go on passing after the tables changed under it. Built from parts, a table row that moves is a red
// test here.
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

// ---------------------------------------------------------------------------------------------
// The comment strip, not the table.
//
// `stripComments` used to be two regular expressions, and a regular expression cannot tell a comment
// marker from the same two characters inside a string. Both markers are written in strings in this
// repo (`line.startsWith('//')` is how a CSV reader skips a comment line), so on main at b5849c8 a
// line holding `const marker = '//'; const x = rows.toSorted();` answered **no finding**: the
// stripper read the string's `//` as a line comment, blanked the call beside it, and the gate printed
// "No API newer than Node 18" for a file that has one. That is the failure this guard exists to
// catch, arriving twenty minutes later on the Node 18 job. The strip is a state machine now, and
// each way a marker can sit inside text is a case here.
test('a comment marker inside a string does not hide the code beside it', function () {
  const call = needleOf('toSorted');
  const found = call + ' Node 20';
  assert.deepStrictEqual(whats("const marker = '//'; const rows2 = rows" + call + ");\n"), [found],
    "the '//' in a string hid the call on the same line");
  assert.deepStrictEqual(whats("const glob = '/*.js';\nconst rows2 = rows" + call + ");\n/* a note */\n"), [found],
    "the '/*' in a string opened a comment that hid the next line");
});

test('a comment marker inside a regex literal is pattern, not a comment', function () {
  const call = needleOf('toSorted');
  assert.deepStrictEqual(whats("const chars = /[//]/;\nconst rows2 = rows" + call + ");\n"), [call + ' Node 20'],
    'the // inside a character class opened a line comment');
  assert.deepStrictEqual(whats("const chars = /[/*]/;\nconst rows2 = rows" + call + ");\n"), [call + ' Node 20'],
    'the /* inside a character class opened a block comment');
});

test('a quote inside a regex literal does not open a string', function () {
  const call = needleOf('toSorted');
  assert.deepStrictEqual(whats("const quote = /'/;\nconst rows2 = rows" + call + ");\n"), [call + ' Node 20'],
    "the ' in a pattern opened a string that hid the next line");
  assert.deepStrictEqual(whats('const pair = /"([^"]*)"/;\nconst rows2 = rows' + call + ');\n'), [call + ' Node 20'],
    'the " in a pattern opened a string that hid the next line');
});

test('a template substitution is code, and its text is not', function () {
  const call = needleOf('toSorted');
  assert.deepStrictEqual(whats('const s = `${rows' + call + ')}`;\n'), [call + ' Node 20'],
    'a call inside ${...} was read as template text');
  // Not a call, so not a finding: a string or template that merely names a method is documentation
  // the contributor wrote on purpose, and refusing it would be the guard crying wolf.
  assert.deepStrictEqual(whats('const note = `rows' + call + ')`;\n'), [],
    'text in a template that is not a call was refused');
});

test('an unterminated quote costs one line, not the rest of the file', function () {
  const call = needleOf('toSorted');
  // A single-quoted string cannot span a line, so a broken one ends at the newline. A scanner that
  // kept the string open would stop reporting and say nothing - the gh#419 shape one guard over.
  assert.deepStrictEqual(whats("const broken = 'oops;\nconst rows2 = rows" + call + ");\n"), [call + ' Node 20'],
    'a quote that never closed hid the next line');
});

// The dangerous direction is the other one: a token the mask reads wrongly can blank code. These are
// the shapes where a `/` divides rather than opens a pattern, and where a quote is escaped - each
// measured while this masker was being written, and two of them (a space after an operand, and a
// quote after a backslash) first came out as a MISSED call, which is a green gate for a red job.
test('a slash that divides does not swallow the call after it', function () {
  const call = needleOf('toSorted');
  const found = [call + ' Node 20'];
  assert.deepStrictEqual(whats('const r = a / b; const rows2 = rows' + call + ');\n'), found, 'a division');
  assert.deepStrictEqual(whats('const half = total! / 2; const rows2 = rows' + call + ');\n'), found, 'postfix !');
  assert.deepStrictEqual(whats('const per = n++ / 2; const rows2 = rows' + call + ');\n'), found, 'postfix ++');
  assert.deepStrictEqual(whats('if (x) {} /re/.test(s); const rows2 = rows' + call + ');\n'), found, 'a block end');
});

test('an escaped quote is string text, not the end of the string', function () {
  const call = needleOf('toSorted');
  // Built from a char code so this file holds no escape sequence of its own.
  const quote = String.fromCharCode(92) + "'";
  assert.deepStrictEqual(whats("const s = 'it" + quote + "s'; const rows2 = rows" + call + ");\n"), [call + ' Node 20'],
    'the escaped quote closed the string early and the call was read as text');
});

done();
