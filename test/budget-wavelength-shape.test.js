'use strict';
// A wavelength is one of three numbers, and `design.wavelength` was read with `String(raw)` - a
// coercion, not a reading (gh#750). Measured on this engine with a GPON C+ OLT, one ONT and 700 m
// of G.652.D:
//
//   { wavelength: [1490] }        answered a full downstream budget at 1490 nm - a knob that is
//                                 present and unusable, read anyway
//   { wavelength: { nm: 1490 } }  refused as `unknown wavelength "[object Object]"` - a value
//                                 nobody typed, in the sentence that is supposed to name the cause
//
// Every other knob on the same design refuses the shape by name (`got an array (an array)` from
// marginDb, allowanceDb, txDbm and direction), and this reader is shared: `opticalBudget` (so
// /api/design/budget and a project's /budget) and `pointToPoint` (so /api/design/link) all read a
// list as a window. A scalar keeps the sentence it always had - `""`, `0` and `"1550 "` are still
// quoted as the caller wrote them - because those assertions encode a real refusal.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const budget = engine.budget;

function pon(extra) {
  return Object.assign({
    olt: { model: 'gpon-c-plus-8' },
    ont: { model: 'calix-803g' },
    spans: [{ from: 'n1', to: 'n2', cable: 'g652d-adss-12', lengthM: 700 }]
  }, extra || {});
}

function throwsWith(fn, needle, label) {
  let message = null;
  try { fn(); } catch (err) { message = String(err && err.message); }
  assert.ok(message !== null, label + ': expected a refusal, got a budget');
  assert.ok(message.indexOf(needle) !== -1,
    label + ': the refusal must name what arrived - looked for ' + JSON.stringify(needle) + ' in ' + JSON.stringify(message));
  return message;
}

test('a wavelength sent as a one-element list is refused, not read as that window', function () {
  // `String([1490])` is "1490" - the window the caller probably meant - so this used to answer 200
  // with `wavelength: "1490"`, an input the budget never understood.
  const message = throwsWith(function () { budget.opticalBudget(pon({ wavelength: [1490] }), registry); },
    'unknown wavelength [1490]', 'wavelength: [1490]');
  // The windows now include 1270 and 1330, the O-band pair of a single-fibre (BiDi) circuit
  // (gh#1041); the assertion used to name the three-window list.
  assert.ok(message.indexOf('expected one of 1270, 1310, 1330, 1490, 1550') !== -1,
    'the refusal must name the windows that exist: ' + message);
});

test('a wavelength sent as an object quotes the object, not [object Object]', function () {
  const message = throwsWith(function () { budget.opticalBudget(pon({ wavelength: { nm: 1490 } }), registry); },
    'unknown wavelength {"nm":1490}', 'wavelength: { nm: 1490 }');
  assert.strictEqual(message.indexOf('[object Object]'), -1,
    'the refusal quoted a value nobody typed: ' + message);
});

test('a boolean is not a wavelength and is named as itself', function () {
  throwsWith(function () { budget.opticalBudget(pon({ wavelength: true }), registry); },
    'unknown wavelength true', 'wavelength: true');
});

test('the scalar refusals are unchanged, so "" and 0 still read as the caller sent them', function () {
  // `Number('')` is 0 and an empty form cell used to budget at the default; these two sentences are
  // pinned by test/budget-wavelength-direction.test.js and must not move.
  throwsWith(function () { budget.opticalBudget(pon({ wavelength: '' }), registry); },
    'unknown wavelength ""', 'wavelength: ""');
  throwsWith(function () { budget.opticalBudget(pon({ wavelength: 0 }), registry); },
    'unknown wavelength "0"', 'wavelength: 0');
  throwsWith(function () { budget.opticalBudget(pon({ wavelength: '1550 ' }), registry); },
    'unknown wavelength "1550 "', 'wavelength: "1550 "');
});

test('a legal scalar is still a legal wavelength, whichever JSON type it arrives as', function () {
  // 1490 as a JSON number is a legitimate spelling of the window: only a value that carries it
  // (a list, an object) is refused.
  assert.strictEqual(budget.opticalBudget(pon({ wavelength: 1490 }), registry).wavelength, '1490');
  // null is "not set" everywhere else in this model, and stays the downstream default.
  assert.strictEqual(budget.opticalBudget(pon({ wavelength: null }), registry).wavelength, '1490');
});

test('the active path reads the wavelength the same way: a list is refused there too', function () {
  // `pointToPoint` backs /api/design/link, and `activeWavelength` calls the same reader. Measured
  // before the fix, { wavelength: [1310] } on an sfp-1g-lx-10km pair answered `verdict: "ok"`.
  const active = {
    headEnd: { model: 'sfp-1g-lx-10km' },
    cpe: { model: 'sfp-1g-lx-10km' },
    spans: [{ cable: 'g652d-loose-12', lengthM: 1000 }]
  };
  throwsWith(function () { budget.pointToPoint(Object.assign({}, active, { wavelength: [1310] }), registry); },
    'unknown wavelength [1310]', 'pointToPoint wavelength: [1310]');
  // A legal scalar still budgets: the optic's own 1310 nm, spelled as a number.
  const r = budget.pointToPoint(Object.assign({}, active, { wavelength: 1310 }), registry);
  assert.strictEqual(r.wavelength, '1310');
  assert.strictEqual(r.verdict, 'ok');
});

done();
