'use strict';
// The design's head-end is the point every route is measured from, and it is read as a bare
// `{ lat, lon }` object. Until now the only check was `isNum(lat) && isNum(lon)`, followed by one
// sentence that called the whole point **required** whatever the body carried. Measured on the real
// endpoint (POST /api/design/synthesise):
//
//   {"lat":"51.5","lon":"-0.1"}    headEnd { lat, lon } is required - a design needs somewhere to start from
//   {"latitude":51.5,"lon":-0.1}   (the same sentence - the latitude is one key from where the engine looks)
//   {"lat":51.5}                   (the same sentence - the latitude is there; the longitude is the one missing)
//   {"lat":95,"lon":0}             opts.headEnd is not a valid coordinate (which axis? which value?)
//
// The `opts.` prefix in that last line was the engine's own options object leaking onto the wire: a
// caller's body has `headEnd`, and no key called `opts` exists anywhere in it. The prefix is gone
// (`headEnd.lat must be a number between -90 and 90`), so every sentence below quotes a field the
// request can be searched for.
//
// A caller who sent a latitude is told to send one, and a form field (text, exactly what a browser
// posts) is refused with a sentence about a missing coordinate. Both hide the cause, and neither
// quotes the value in hand. A node has named the axis, the limit and the value since the placement
// guard landed (`node.lat must be a number between -90 and 90, got "51.5"`); a head-end is the same
// coordinate and is refused the same way.
const { test, assert, throws, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();
const DEMAND = [
  { label: 'A', lat: 51.501, lon: -0.1005 },
  { label: 'B', lat: 51.502, lon: -0.1015 }
];

function design(headEnd) {
  return engine.design.synthesise(DEMAND, { headEnd: headEnd }, registry);
}

test('a head-end latitude that arrives as text is refused by its axis and its value', function () {
  const err = throws(function () { design({ lat: '51.5', lon: -0.1 }); }, 'headEnd.lat', 'a text latitude');
  assert.ok(err instanceof TypeError, 'a client-caused refusal is a TypeError, so the endpoint answers 400');
  assert.ok(err.message.indexOf('"51.5"') !== -1, 'quotes the value that arrived: ' + err.message);
  assert.ok(err.message.indexOf('is required') === -1,
    'the latitude is in the body; a sentence that calls it missing blames a field the caller sent: ' + err.message);
});

test('a head-end with a latitude and no longitude names the longitude, not the whole point', function () {
  const err = throws(function () { design({ lat: 51.5 }); }, 'headEnd.lon', 'a half-placed head-end');
  assert.ok(err.message.indexOf('is required') !== -1, 'the missing axis is the required one: ' + err.message);
  assert.ok(err.message.indexOf('headEnd { lat, lon } is required') === -1,
    'the point is not missing - its longitude is: ' + err.message);
});

test('a head-end latitude under another name is refused by name, not read as absent', function () {
  const err = throws(function () { design({ latitude: 51.5, lon: -0.1 }); }, 'headEnd.latitude', 'a latitude key');
  assert.ok(err.message.indexOf('did you mean "lat"') !== -1, 'names the field it meant: ' + err.message);
  assert.ok(err.message.indexOf('is required') === -1,
    'the latitude is one key away; demanding one hides that: ' + err.message);
});

test('a head-end off the earth names the axis, the value and the limit', function () {
  const err = throws(function () { design({ lat: 95, lon: 0 }); }, 'headEnd.lat', 'an off-earth latitude');
  assert.ok(err.message.indexOf('95') !== -1, 'quotes the value: ' + err.message);
  assert.ok(err.message.indexOf('-90') !== -1, 'quotes the limit: ' + err.message);
});

test('a head-end that is absent or null keeps the one "required" refusal', function () {
  throws(function () { design(undefined); }, 'headEnd { lat, lon } is required', 'no head-end');
  throws(function () { design({ lat: null, lon: null }); }, 'headEnd { lat, lon } is required', 'a null head-end');
});

// The engine's options object is named `opts`, and every head-end refusal used to print that name:
// measured on POST /api/design/synthesise, `{"headEnd":{"lat":91,"lon":0}}` answered
// `opts.headEnd.lat must be a number between -90 and 90, got 91 (a number)`. A caller reading that
// greps their request for `opts`, finds no such key, and is told about a wrapper they never wrote -
// the refusal names the engine's own parameter, not the field the body carries. Every other entry
// point already speaks in body-field names (`sites.a.lat`, `design.olt.model`, `node.lat`), so a
// head-end is refused the same way. This test failed on `main` at 4907ca4 for all four sentences.
test('a head-end refusal names the field the request carries, not the engine option object', function () {
  const cases = [
    [{ lat: 91, lon: 0 }, 'headEnd.lat'],
    [{ lat: 51.5 }, 'headEnd.lon'],
    [{ latitude: 51.5, lon: -0.1 }, 'headEnd.latitude'],
    [undefined, 'headEnd { lat, lon }']
  ];
  for (const [headEnd, expected] of cases) {
    let message = null;
    try { design(headEnd); } catch (err) { message = err.message; }
    assert.ok(message !== null, 'the head-end ' + JSON.stringify(headEnd) + ' is refused');
    assert.ok(message.indexOf(expected) === 0,
      'the sentence begins with the body field: ' + message);
    assert.strictEqual(message.indexOf('opts.'), -1,
      'no `opts.` prefix - that key is in no request: ' + message);
  }
});

test('a head-end of two numbers still designs', function () {
  const out = design({ lat: 51.499, lon: -0.1 });
  assert.ok(out.ok, 'the design should run: ' + JSON.stringify(out.demand));
});

done();
