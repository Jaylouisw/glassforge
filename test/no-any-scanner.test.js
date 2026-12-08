'use strict';
// The `any` ban is a guard, so the guard gets a test: a scanner that reads a regex literal as code
// either refuses legal code (`/\bany\b/`) or - worse - swallows the rest of the file in an unclosed
// string (`/'/`), and then a clean count is a sentence about a file it stopped reading (#419).
const fs = require('fs');
const path = require('path');
const { test, assert, done } = require('./harness');
const { findAny } = require('../scripts/check-no-any');

/** The bare identifier `any` is what the guard is for; one hit per use, as `line:column`. */
function hits(source) {
  return findAny(source).map(function (hit) { return hit.line + ':' + hit.column; });
}

test('the guard still catches the two shapes the state machine was written for', function () {
  assert.deepStrictEqual(hits('const x = { a: 1 } satisfies any;'), ['1:30']);
  assert.deepStrictEqual(hits('const s = `<p>${value as any}</p>`;'), ['1:26']);
});

test('`any` in a comment or a string is text, not a use of the type', function () {
  assert.deepStrictEqual(hits('// any\n/* any */\nconst s = "any";\nconst t = `any`;'), []);
});

test('a regex literal is not code: a pattern holding the word is not a type', function () {
  // Measured before the fix: this answered ['1:14'], so a module matching the word "any" could not
  // pass `npm run verify`.
  assert.deepStrictEqual(hits('const re = /\\bany\\b/g;'), []);
});

test('a regex holding a quote does not open a string: a real `any` after it is still found', function () {
  // `/'/` used to start a string that never closed, so line 2 was never scanned at all.
  assert.deepStrictEqual(hits("const q = /'/g;\nconst x: any = 1;"), ['2:10']);
  assert.deepStrictEqual(hits('const q = /"/g;\nconst x: any = 1;'), ['2:10']);
  // A backtick in the pattern used to open a template literal and swallow the file the same way.
  assert.deepStrictEqual(hits('const t = /`/; const z: any = 1;'), ['1:25']);
});

test('an escaped slash does not end the regex early, and does not start a comment', function () {
  // `/https:\/\//` read the middle pair of slashes as a line comment, so the `any` beside it
  // vanished from the count.
  assert.deepStrictEqual(hits('const u = /https:\\/\\//; const y: any = 1;'), ['1:34']);
  assert.deepStrictEqual(hits('const r = /a\\/b/; const y: any = 1;'), ['1:28']);
});

test('a character class holds `/` without ending the regex, and the code after it is read', function () {
  assert.deepStrictEqual(hits('const r = /[/]/; const a: any = 1;'), ['1:27']);
  assert.deepStrictEqual(hits('const r = /[/*]*/; const a: any = 1;'), ['1:29']);
  assert.deepStrictEqual(hits('const r = /[a-z]{2,4}/gi.test(s); const a: any = 1;'), ['1:44']);
});

test('a slash after a complete expression is still division, not the start of a regex', function () {
  // `(a + b) / c`, `n / 2` and `list[i] / 2` must not be read as patterns, and must not hide what
  // follows them.
  assert.deepStrictEqual(hits('const a = (b + c) / 2;\nconst d: any = 1;'), ['2:10']);
  assert.deepStrictEqual(hits('const a = n / 2;\nconst d: any = 1;'), ['2:10']);
  assert.deepStrictEqual(hits('const a = list[i] / 2;\nconst d: any = 1;'), ['2:10']);
});

test('a regex may begin where an expression begins, including after a keyword or a block', function () {
  assert.deepStrictEqual(hits('function f(s) { return /x/.test(s); }\nconst a: any = 1;'), ['2:10']);
  assert.deepStrictEqual(hits('if (s) { f(); } /x/.test(s);\nconst a: any = 1;'), ['2:10']);
  assert.deepStrictEqual(hits('const ok = !/x/.test(s);\nconst a: any = 1;'), ['2:10']);
});

test('a postfix operator ends an expression, so the slash after `!` or `++` divides', function () {
  // Measured before the fix, both lines answered []: the slash after `total!` and after `i++` was
  // read as the start of a regex, which swallowed the rest of the line - the `any` on it included -
  // so `npm run verify` passed a source that carries the type.
  assert.deepStrictEqual(hits('const half = total! / 2; const a: any = 1;'), ['1:35']);
  assert.deepStrictEqual(hits('let i = 0; i++ / 2; const a: any = 1;'), ['1:30']);
  // Nothing on the line is a type, so a fix that reported the postfix operator itself would show up
  // here rather than pass by accident.
  assert.deepStrictEqual(hits('const half = total! / 2;'), []);
  // A leading `!` still begins an expression, so the slash after it is still a pattern, and the
  // identifier the pattern holds is not a use of the type.
  assert.deepStrictEqual(hits('const ok = !/x/.test(s); const a: any = 1;'), ['1:35']);
  assert.deepStrictEqual(hits('const ok = !/x/.test(s);'), []);
});

test('the TypeScript sources this repo ships scan clean', function () {
  // The files that carry the regex literals the state machine now has to survive.
  ['engine/fiber.ts', 'engine/kml.ts', 'engine/geo.ts', 'engine/demand.ts'].forEach(function (file) {
    const source = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    assert.deepStrictEqual(findAny(source), [], file + ' reports a use of `any`');
  });
});

done();
