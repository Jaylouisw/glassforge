'use strict';
// The palette's search box is the only way to find a part in a 300-row catalogue, and it used the
// whole query as ONE substring of a part's search key (`model label vendor tags`). So a part was
// found only when the words happened to sit next to each other in the key's own order: `nokia fx`
// answered nothing while `fx nokia` answered nine, `huawei 16` nothing while the same two words in
// the key's order matched three, `1x8 sca` nothing while `sca 1x8` matched one (gh#870). A planner
// types the words they are thinking of, in their own order, and was told the catalogue held no such
// part on a query whose every word is in it.
const { test, assert, done } = require('./harness');
const parts = require('../engine/parts');

// Three parts built in memory, so the words and the distances between them are this suite's own: no
// shipped model is asserted, and a catalogue lane adding a part cannot change what these mean.
//   alpha-joint-a  key: "alpha-joint-a alpha joint a alpha labs"   (alpha and labs are NOT adjacent)
//   beta-plug-16   key: "beta-plug-16 beta plug 16 beta works"
//   gamma-joint    key: "gamma-joint gamma joint alpha labs"
const registry = new parts.Registry([
  { kind: 'splice', model: 'alpha-joint-a', label: 'Alpha Joint A', vendor: 'Alpha Labs',
    lossDb: 0.1, sourceUrl: 'https://example.invalid/alpha' },
  { kind: 'connector', model: 'beta-plug-16', label: 'Beta Plug 16', vendor: 'Beta Works',
    lossDb: 0.3, sourceUrl: 'https://example.invalid/beta' },
  { kind: 'splice', model: 'gamma-joint', label: 'Gamma Joint', vendor: 'Alpha Labs',
    lossDb: 0.1, sourceUrl: 'https://example.invalid/gamma' }
]);

function models(list) {
  return list.map(function (spec) { return spec.model; }).sort();
}

test('two words find the part in either order', function () {
  // The words are adjacent in this key, so the old single-substring rule found them one way round
  // only - which is exactly the bug: the order a planner types is not the key's order.
  assert.deepStrictEqual(models(registry.search('beta plug')), ['beta-plug-16']);
  assert.deepStrictEqual(models(registry.search('plug beta')), ['beta-plug-16'],
    'the same two words in the other order must find the same part');
  assert.deepStrictEqual(models(registry.search('joint alpha')), models(registry.search('alpha joint')));
});

test('the words need not be adjacent in the key', function () {
  // `alpha labs` is this part's vendor, but its key puts the label and model between the two words.
  assert.deepStrictEqual(models(registry.search('alpha labs')), ['alpha-joint-a', 'gamma-joint']);
});

test('every word has to match: the query is not an OR', function () {
  // `16` is held by beta-plug-16 and `alpha` by the two splices, and no part holds both. Widening
  // to "either word" would answer a query with parts that match one of them.
  assert.deepStrictEqual(models(registry.search('16 alpha')), []);
  assert.deepStrictEqual(models(registry.search('plug alpha')), []);
});

test('a word no part holds still excludes every part', function () {
  assert.deepStrictEqual(models(registry.search('plug nothing-matches-this')), []);
  assert.deepStrictEqual(models(registry.search('nothing-matches-this plug')), []);
});

test('one word, an empty query and a whitespace-only query are unchanged', function () {
  assert.deepStrictEqual(models(registry.search('gamma')), ['gamma-joint'], 'one word is one word');
  assert.strictEqual(registry.search('').length, 3, 'an empty query is the whole catalogue');
  assert.strictEqual(registry.search('   ').length, 3, 'whitespace is not a word');
  assert.strictEqual(registry.search('\t\n ').length, 3, 'nor is a tab or a newline');
});

test('the kind filter still applies, with every word of the query', function () {
  assert.deepStrictEqual(models(registry.search('joint', 'splice')), ['alpha-joint-a', 'gamma-joint']);
  assert.deepStrictEqual(models(registry.search('joint', 'connector')), [],
    'beta-plug-16 is the connector, and it holds neither word');
});

test('the shipped catalogue answers a two-word query in both orders', function () {
  // The same rule on the real catalogue, derived rather than hard-coded: the first OLT whose label
  // has two words is found by its own words in either order, and the sets agree.
  const shipped = parts.createRegistry();
  const part = shipped.all('olt').find(function (spec) {
    return String(spec.label || '').trim().split(/\s+/).length >= 2;
  });
  assert.ok(part, 'the shipped OLT catalogue has a part whose label is two words');
  const words = String(part.label).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 2);
  const forward = models(shipped.search(words[0] + ' ' + words[1]));
  const backward = models(shipped.search(words[1] + ' ' + words[0]));
  assert.ok(forward.indexOf(part.model) !== -1, '"' + words.join(' ') + '" finds ' + part.model);
  assert.deepStrictEqual(backward, forward, 'the two orders name the same parts');
});

done();
