'use strict';
// A falsy design is not a design that carries a splitter.
//
// `engine/link.js` refused `splitters` with the short-circuit `refuseSplitters(input && input.splitters)`.
// That is right for an absent body (`undefined && …` is `undefined`) and wrong for every *falsy value*
// that is not nullish: `NaN && NaN.splitters` is `NaN`, `'' && …` is `''`, `0` and `false` likewise, and
// `refuseSplitters` reads any non-null, non-empty-array value as a splitter. Measured on `main` at
// ca57ae2, `engine.link.design(NaN, registry)` answered:
//
//   the link design reads "splitters" and refuses it: … this design puts a splitter as NaN on a circuit
//   that cannot be built. Drop the key, or budget the PON with POST /api/design/budget …
//
// The caller sent no `splitters` key - they sent a value that is not a design - and the sentence names a
// key that is not in the body and a remedy that does not apply. The empty string is worse: `''.length` is
// zero, so it reads "a splitter named \"\"" for a design that is simply empty.
//
// `'x'`, `5`, `[]` and `{}` already fell through to the missing-sites refusal, and so does an absent
// design; a falsy value has to answer the same sentence, because the fault is the same one - the body is
// not a design object. The splitter refusal must still fire for a real splitters key (that guard is why
// the sentence exists - #169/#170), so the last case here is the regression, not decoration.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const MISSING_SITES = 'sites.a { lat, lon } is required';

function refusalOf(value) {
  return throws(function () {
    engine.link.design(value, registry);
  }, null, 'link.design(' + String(value) + ')');
}

test('a falsy, non-null design is refused for having no sites, not for a splitter', function () {
  // NaN, the empty string, zero and false: each is falsy, so `input && input.splitters` handed the guard
  // the value itself. Every one of them names the same missing end.
  [NaN, '', 0, false].forEach(function (value) {
    const thrown = refusalOf(value);
    assert.strictEqual(thrown.message.indexOf('splitters'), -1,
      'link.design(' + String(value) + ') blamed "splitters" for a design that has none: ' + thrown.message);
    assert.ok(thrown.message.indexOf(MISSING_SITES) !== -1,
      'link.design(' + String(value) + ') should name the missing end: ' + thrown.message);
    assert.strictEqual(thrown instanceof TypeError, true,
      'link.design(' + String(value) + ') must refuse as a caller error: ' + thrown.constructor.name);
  });
});

test('a value that is not a message and not a design is refused the same way', function () {
  // The truthy non-objects already answered this sentence before the fix; pinning them keeps the two
  // halves of one rule together, so a later change cannot fix the falsy half by widening the guard.
  ['x', 5, [], {}].forEach(function (value) {
    const thrown = refusalOf(value);
    assert.ok(thrown.message.indexOf('splitters') === -1,
      'link.design(' + JSON.stringify(value) + ') blamed "splitters": ' + thrown.message);
    assert.ok(thrown.message.indexOf(MISSING_SITES) !== -1,
      'link.design(' + JSON.stringify(value) + ') should name the missing end: ' + thrown.message);
  });
});

test('a real splitters key is still refused by name', function () {
  // The guard's own reason for existing: a splitter on a circuit is a topology contradiction, and the
  // refusal names the parts and the surface that can charge one. `[]` is "none" and still designs.
  const withModel = throws(function () {
    engine.link.design({ splitters: [{ model: 'plc-1x8-sca' }] }, registry);
  }, 'reads "splitters" and refuses it', 'a link design with a splitter');
  assert.ok(withModel.message.indexOf('plc-1x8-sca') !== -1,
    'the refusal names the splitter it priced: ' + withModel.message);
  const withName = throws(function () {
    engine.link.design({ splitters: 'plc-1x8-sca' }, registry);
  }, 'a splitter named "plc-1x8-sca"', 'a link design with a bare splitter model');
  assert.strictEqual(withName instanceof TypeError, true,
    'a splitter refusal is a caller error');

  const none = throws(function () {
    engine.link.design({ splitters: [] }, registry);
  }, MISSING_SITES, 'an empty splitters list is none, so the missing sites are the fault');
  assert.strictEqual(none.message.indexOf('splitters'), -1,
    'an empty splitters list must not be refused as a splitter: ' + none.message);
});

done();
