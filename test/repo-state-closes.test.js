'use strict';
// `repo-state.js` names a duplicate when two open PRs share a head commit. On 2026-12-08 #730 and #731
// were two commits for one issue (both `Closes #729`), both green, and the queue printed them as two
// pieces of work - the surgery lane would have merged one and left the other conflicting. The parser is
// the new part, so it is driven line by line; a keyword in prose must not become a promise.
const { test, assert, done } = require('./harness');
const { closingRefs } = require('../scripts/repo-state');

test('a plain Closes line names the issue', function () {
  assert.deepStrictEqual(closingRefs('## Summary\n\ntext\n\nCloses #729\n'), [729]);
});

test('a trailing full stop is punctuation, not part of the number', function () {
  assert.deepStrictEqual(closingRefs('Closes #729.'), [729]);
});

test('the three keyword families and their tenses all count', function () {
  assert.deepStrictEqual(closingRefs('closes #1'), [1]);
  assert.deepStrictEqual(closingRefs('Fixed #2'), [2]);
  assert.deepStrictEqual(closingRefs('resolve: #3'), [3]);
  assert.deepStrictEqual(closingRefs('Resolves #4'), [4]);
  assert.deepStrictEqual(closingRefs('close #5'), [5]);
});

test('a list of issues is every number in it, each once', function () {
  assert.deepStrictEqual(closingRefs('Closes #1, #2 and #3'), [1, 2, 3]);
  assert.deepStrictEqual(closingRefs('Fixes #7 & #7'), [7]);
  assert.deepStrictEqual(closingRefs('Closes #9 or #10'), [9, 10]);
});

test('the list stops where the reference list stops', function () {
  // `and mentions #700` is prose: taking every #N on the line would invent a second closed issue.
  assert.deepStrictEqual(closingRefs('Closes #729 and mentions #700'), [729]);
  assert.deepStrictEqual(closingRefs('Closes #729 - see also #700'), [729]);
});

test('a keyword inside a sentence is prose, not a closing claim', function () {
  assert.deepStrictEqual(closingRefs('This does not close #729.'), []);
  assert.deepStrictEqual(closingRefs('The body used to say it closes #729, which was wrong.'), []);
  assert.deepStrictEqual(closingRefs(''), []);
  assert.deepStrictEqual(closingRefs('Closes nothing in particular'), []);
});

test('two closing lines both count, and a repeated issue is not repeated', function () {
  assert.deepStrictEqual(closingRefs('Closes #10\nFixes #11\nCloses #10'), [10, 11]);
});

test('a bulleted closing line is still a line that starts with the keyword', function () {
  assert.deepStrictEqual(closingRefs('- Closes #12\n* fixes #13'), [12, 13]);
});

done();
