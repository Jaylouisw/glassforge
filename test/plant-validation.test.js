'use strict';
// A save is refused for structural nonsense; warnings are the things a planner should look at.
const { test, assert, done } = require('./harness');
const engine = require('../engine');

const registry = engine.createRegistry();

function base() {
  return {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'splitter', model: 'plc-1x8-sca', lat: 51.501, lon: -0.1 },
      { id: 'n3', type: 'ont', model: 'gpon-ont-4ge', lat: 51.502, lon: -0.1 }
    ],
    spans: [
      { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 900 },
      { id: 's2', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 40 }
    ]
  };
}

test('a well-formed plant validates', function () {
  const result = engine.network.validate(base(), registry);
  assert.deepStrictEqual(result.errors, []);
  assert.deepStrictEqual(result.warnings, []);
});

test('a project name that is not a string is refused, because it is printed', function () {
  // `createProject` and `PUT` copied `name` through unchanged, so an object or an array saved. It is
  // JSON-safe, so nothing complained until `/print/project/:id` rendered "[object Object] - plan".
  // A name is a string, or absent - a design candidate has none.
  const p = base();
  p.name = { a: 1 };
  assert.deepStrictEqual(engine.network.validate(p, registry).errors,
    ['the project name must be a string, got an object']);
  p.name = ['x'];
  assert.deepStrictEqual(engine.network.validate(p, registry).errors,
    ['the project name must be a string, got an array']);
  p.name = 'Barrio Norte phase 2';
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, []);
  delete p.name;
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, [],
    'a plant with no name at all is what a design candidate looks like');
});

test('a node name that is not a string is refused too, naming the node', function () {
  // The same rule one level down. A node's name is printed as well - the canvas label
  // (`web/scene.js`), the splice page title, the closure-capacity warning - and `/ops` copied it
  // out of the body raw, so `{ name: {} }` was stored as an object and drawn as "[object Object]".
  // Refused at the write gate because a hand-edited file never passes through `apply()` either.
  const p = base();
  p.nodes[2].name = { a: 1 };
  assert.deepStrictEqual(engine.network.validate(p, registry).errors,
    ['node "n3" name must be a string, got an object']);
  p.nodes[2].name = 5;
  assert.deepStrictEqual(engine.network.validate(p, registry).errors,
    ['node "n3" name must be a string, got a number']);
  p.nodes[2].name = 'Casa 30';
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, []);
  p.nodes[2].name = null;
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, [],
    'a node with no name yet is a legitimate state, like its missing coordinates');
});

test('exactly one OLT: a second root is refused at plant level, with or without an ONT', function () {
  // With an ONT in the plant the per-ONT trace notices the ambiguity too, so a needle match alone
  // passes for the wrong reason: it must be the *plant-level* refusal, quoted verbatim.
  const p = base();
  p.nodes.push({ id: 'n9', type: 'olt', model: 'gpon-c-plus-8' });
  const withOnt = engine.network.validate(p, registry);
  assert.strictEqual(withOnt.ok, false, 'two OLTs must refuse the save');
  assert.ok(withOnt.errors.indexOf('exactly one olt or headend node is required, found 2') !== -1,
    'plant-level refusal expected, got: ' + withOnt.errors.join(' | '));
  assert.ok(!withOnt.errors.some(function (e) { return e.indexOf('ont "') === 0; }),
    'a root-count fault belongs to the plant, not to a customer ONT: ' + withOnt.errors.join(' | '));

  // And the fixture no ONT can speak for: two OLTs and nothing else. This is what makes the
  // plant-level guard load-bearing - weaken it and this plant validates clean, which is the bug.
  const bare = {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 },
      { id: 'n2', type: 'olt', model: 'gpon-c-plus-8', lat: 51.5, lon: -0.1 }
    ],
    spans: []
  };
  const noOnt = engine.network.validate(bare, registry);
  assert.strictEqual(noOnt.ok, false, 'two OLTs and no ONT must still refuse the save');
  assert.deepStrictEqual(noOnt.errors, ['exactly one olt or headend node is required, found 2'],
    'one plant-level error, found: ' + noOnt.errors.join(' | '));
});

test('capacity refuses to pick one of two OLTs', function () {
  // `stats` and `project.summary` run on projects that were never validated, so the derived numbers
  // cannot rely on the save having been refused. Reporting the first OLT's ports for a plant with
  // two of them is how an ambiguous plant reads as healthy on the signal page.
  const twoRoots = {
    nodes: [
      { id: 'n1', type: 'olt', model: 'gpon-c-plus-8' },
      { id: 'n2', type: 'olt', model: 'gpon-c-plus-16' }
    ],
    spans: []
  };
  const cap = engine.network.capacity(twoRoots, registry);
  assert.strictEqual(cap.ports, null, 'capacity must not report the ports of one of two OLTs');
  assert.strictEqual(cap.theoreticalMaxOnts, null, 'nor a maximum derived from one of them');
  assert.ok(cap.problems.some(function (p) { return p.indexOf('exactly one olt/headend root') !== -1; }),
    'capacity should say the plant has two roots, got: ' + cap.problems.join(' | '));
  assert.ok(engine.network.stats(twoRoots, registry).capacity.problems.length > 0,
    'stats must carry the same refusal, not a number');
});

test('unknown models are errors, except a closure which only warns', function () {
  const p = base();
  p.nodes[1].model = 'splitter-does-not-exist';
  assert.ok(engine.network.validate(p, registry).errors.some(function (e) { return e.indexOf('unknown splitter model') !== -1; }));

  const q = base();
  q.nodes.splice(1, 0, { id: 'n5', type: 'closure', model: 'mystery-box' });
  q.spans = [
    { id: 's1', from: 'n1', to: 'n5', cable: 'g652d-loose-12', lengthM: 500 },
    { id: 's2', from: 'n5', to: 'n2', cable: 'g652d-loose-12', lengthM: 400 },
    { id: 's3', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 40 }
  ];
  const result = engine.network.validate(q, registry);
  assert.deepStrictEqual(result.errors, []);
  assert.ok(result.warnings.some(function (w) { return w.indexOf('unknown closure model') !== -1; }));
});

test('a span with no length is an error: the BOM depends on it', function () {
  const p = base();
  p.spans[0].lengthM = 0;
  assert.ok(engine.network.validate(p, registry).errors.some(function (e) { return e.indexOf('no measured length') !== -1; }));
});

test('duplicate ids are errors', function () {
  const p = base();
  p.nodes.push({ id: 'n1', type: 'ont', model: 'gpon-ont-1ge' });
  assert.ok(engine.network.validate(p, registry).errors.some(function (e) { return e.indexOf('duplicate node id') !== -1; }));
  const q = base();
  q.spans.push({ id: 's1', from: 'n1', to: 'n3', cable: 'g657a2-drop-1', lengthM: 10 });
  assert.ok(engine.network.validate(q, registry).errors.some(function (e) { return e.indexOf('duplicate span id') !== -1; }));
});

test('an over-split PON is an error, because the OLT will not light it', function () {
  const p = base();
  p.nodes[1].model = 'plc-1x64-sca';
  p.nodes.push({ id: 'n4', type: 'splitter', model: 'plc-1x8-sca' });
  p.spans = [
    { id: 's1', from: 'n1', to: 'n2', cable: 'g652d-loose-12', lengthM: 900 },
    { id: 's2', from: 'n2', to: 'n4', cable: 'g652d-loose-12', lengthM: 100 },
    { id: 's3', from: 'n4', to: 'n3', cable: 'g657a2-drop-1', lengthM: 40 }
  ];
  const result = engine.network.validate(p, registry);
  assert.ok(result.errors.some(function (e) { return e.indexOf('cascade') !== -1; }), result.errors.join(' | '));
});

test('an unconnected node is a warning, not a refusal', function () {
  const p = base();
  p.nodes.push({ id: 'n7', type: 'ont', model: 'gpon-ont-1ge', name: 'Floating' });
  const result = engine.network.validate(p, registry);
  assert.deepStrictEqual(result.errors, []);
  // The warning names the root the plant has - an OLT here - not the `headend` node type, which this
  // project does not contain (the budget has said "the OLT receiver" since it learned to tell the two
  // technologies' ends apart).
  const message = result.warnings.filter(function (w) { return w.indexOf('not connected') !== -1; })[0];
  assert.ok(message && message.indexOf('not connected to the OLT') !== -1, result.warnings.join(' | '));
  assert.ok(message.indexOf('head-end') === -1, message);
});

// The same warning on an active plant names the head-end, because that is the root it has.
test('the not-connected warning names the head-end on an active plant', function () {
  const p = {
    nodes: [
      { id: 'h1', type: 'headend', model: 'qsfp-40g-lr4-10km' },
      { id: 'c1', type: 'ont', model: 'qsfp-40g-lr4-10km' }
    ], spans: []
  };
  const result = engine.network.validate(p, registry);
  assert.deepStrictEqual(result.errors, []);
  const message = result.warnings.filter(function (w) { return w.indexOf('not connected') !== -1; })[0];
  assert.ok(message && message.indexOf('not connected to the head-end') !== -1, result.warnings.join(' | '));
});

test('a long drop is a warning', function () {
  const p = base();
  p.spans[1].lengthM = 900;
  assert.ok(engine.network.validate(p, registry).warnings.some(function (w) { return w.indexOf('check the run') !== -1; }));
});

// gh#1035: the 500 m note is the PON's own - `pon.maxDropM`, "the longest run from a splitter site to
// a house" - and an active plant has neither a splitter nor a drop. Its customer end is a site the head
// end is cabled to, so a multi-kilometre run is a normal circuit. The note was pushed for every `ont`
// node whatever the root was, so a 1 520 m BiDi site-to-site circuit validated with
// 'drop to "Customer 1" is 1520 m - check the run' - printed on the plan under Checks, in PON language
// for a plant that contains no PON element, and calling a route inside its optic's reach (10 km) one to
// "check". Reach is `budget.pointToPoint`'s verdict, which already refuses a route past `reachM` by
// name, so nothing is lost by dropping the sentence.
test('an active plant has no drop, so a long customer leg is not warned about as one', function () {
  const p = {
    nodes: [
      { id: 'h1', type: 'headend', model: 'sfp-1g-bx10-u', lat: 51.5, lon: -0.1 },
      // 0.0219 deg of longitude at 51.5 is 1 516 m; the span carries its own 1 520 m, so the length
      // under test is the one written, not a measurement this fixture only approximates.
      { id: 'c1', type: 'ont', model: 'sfp-1g-bx10-d', lat: 51.5, lon: -0.0781, name: 'Customer 1' }
    ],
    spans: [{ id: 's1', from: 'h1', to: 'c1', cable: 'g652d-loose-12', lengthM: 1520 }]
  };
  const result = engine.network.validate(p, registry);
  assert.deepStrictEqual(result.errors, [], result.errors.join(' | '));
  const drop = result.warnings.filter(function (w) { return w.indexOf('check the run') !== -1; });
  assert.deepStrictEqual(drop, [], 'an active plant has no drop to check: ' + result.warnings.join(' | '));
});

test('a span splice count that is not a count is refused, naming the span and the field', function () {
  // `billOfMaterials` feeds span.splices straight into cableToBuy, which refuses text. Nothing
  // checked the field at save time, so a plant with splices: 'two' validated clean and every /bom
  // call for it was a 500 - the server blamed for the caller's own typo.
  const p = base();
  p.spans[0].splices = 'two';
  const result = engine.network.validate(p, registry);
  assert.strictEqual(result.ok, false);
  assert.deepStrictEqual(result.errors, ['span "s1" has an invalid splices count "two"']);
});

test('a negative or fractional count is refused too - a count is a whole number', function () {
  // The number is rendered as a number. The sentence used to quote it (`count "-1"`), which is how
  // a stored *string* `"-1"` also reads - so a hand-edited file could not be told from a file whose
  // count was the number -1. See test/span-refusal-shows-value.test.js.
  const negative = base();
  negative.spans[1].closures = -1;
  assert.deepStrictEqual(engine.network.validate(negative, registry).errors,
    ['span "s2" has an invalid closures count -1']);
  const fractional = base();
  fractional.spans[0].splices = 2.5;
  assert.deepStrictEqual(engine.network.validate(fractional, registry).errors,
    ['span "s1" has an invalid splices count 2.5']);
});

test('a splice list and a zero count are counts the BOM can price, so they validate', function () {
  // cableToBuy counts a splice list by its length, so a list already prices and must not become a
  // refusal here. 900 m + 3% overlength (27 m) + 2 x 30 m splice reserve = 987 m design length.
  const p = base();
  p.spans[0].splices = [{ model: 'fusion' }, { model: 'fusion' }];
  p.spans[1].closures = 0;
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, []);
  assert.strictEqual(engine.length.billOfMaterials(p, registry, {}).lines[0].designM, 987);
});

test('a bundles count that is not a positive whole number is refused at the write gate', function () {
  // `bundles` is how many cables run a span (auto-design sets it when the fibres do not fit one
  // cable). It is read by the BOM and the strand ledger, so `0` would buy no cable for a span that is
  // drawn on the map and `1.5` is not a cable count. Refused by span and by field, like splices.
  // Rendered as the number they are, not in quotes: `bundles: "2"` in a file is text and is
  // quoted, `bundles: 0` is the number and is not. See test/span-refusal-shows-value.test.js.
  const zero = base();
  zero.spans[0].bundles = 0;
  assert.deepStrictEqual(engine.network.validate(zero, registry).errors,
    ['span "s1" has an invalid bundles count 0']);
  const fractional = base();
  fractional.spans[1].bundles = 1.5;
  assert.deepStrictEqual(engine.network.validate(fractional, registry).errors,
    ['span "s2" has an invalid bundles count 1.5']);
  const good = base();
  good.spans[0].bundles = 2;
  assert.deepStrictEqual(engine.network.validate(good, registry).errors, []);
});

test('a strands value that is not a list is refused, naming the span and the value', function () {
  // `spans[].strands` is the list of strand numbers in use on the span, and every reader walks it as
  // one: the strand ledger counts its length (`used`), the splice schedule addresses each entry, and
  // `runs[].strands` in a design is `.length`. A value that is not a list is not zero strands - it is
  // a field nobody can read, and before this gate `PUT` stored it raw and validated clean: the tab
  // said the span carried nothing while `"1,2".length` read 3. Refused by span and by field, like
  // the splices and bundles counts above, because a hand-edited file never passes through `apply()`.
  const p = base();
  p.spans[0].strands = '1,2';
  assert.deepStrictEqual(engine.network.validate(p, registry).errors,
    ['span "s1" has an invalid strands list "1,2" - strands is a list of the strand numbers in use, ' +
     'and a value that is not a list is refused rather than read as no strands']);
  p.spans[0].strands = 2;
  assert.deepStrictEqual(engine.network.validate(p, registry).errors,
    ['span "s1" has an invalid strands list "2" - strands is a list of the strand numbers in use, ' +
     'and a value that is not a list is refused rather than read as no strands']);
  p.spans[0].strands = [1, 2];
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, []);
  delete p.spans[0].strands;
  assert.deepStrictEqual(engine.network.validate(p, registry).errors, [],
    'absent still means the span carries nothing, which is a legitimate spare cable');
});

test('an unknown part model names the models that exist (SPEC §8)', function () {
  // The plant validator is where a planner meets the refusal: `/ops`, `PUT`, the project's own
  // `errors` and the printed plan all print it. It used to say only
  //   span "s1" uses unknown cable model "g652d-loose-99"
  // - no remedy - while `registry.get` for the same fact named the catalogue. SPEC §8 says an unknown
  // part model is an error "naming the models that do exist, up to eight of them in plain string
  // order ... then `, ...` when the catalogue holds more", so both paths say it the same way.
  const cables = registry.all('cable').map(function (c) { return c.model; }).sort();
  assert.ok(cables.length > 8, 'this catalogue shows the truncation, got ' + cables.length + ' cables');
  const tail = cables.slice(0, 8).join(', ') + ', ...';

  const p = base();
  p.spans[0].cable = 'g652d-loose-99';
  const cableError = engine.network.validate(p, registry).errors.filter(function (e) {
    return e.indexOf('unknown cable model') !== -1;
  })[0];
  assert.strictEqual(cableError, 'span "s1" uses unknown cable model "g652d-loose-99" - known models: ' + tail);

  // Plain string order, not natural order: SPEC §8's own example is that 144 sorts before 24.
  // The pair used to be g652d-loose-144, g652d-loose-24, which sat inside the eight-model window -
  // gh#174 records that the window moves as rungs are added, and after g652d-adss-72 it held
  // neither of those; then g652d-adss-144, g652d-adss-24 was the same evidence. The 216F aerial
  // rung landed between them, so the window printed 144, 216, 24; the 192F aerial rung then landed
  // between THOSE two, so it prints 144, 192, 216, 24 now - the same evidence a rung longer, and
  // still the order a numeric sort cannot give (a numeric comparison would open 12, 24, 36 ... and
  // put 24 before 144). The property is the order, not the incumbent model names.
  assert.ok(cableError.indexOf('g652d-adss-144, g652d-adss-192, g652d-adss-216, g652d-adss-24') !== -1,
    'the list is in plain string order, got: ' + cableError);
  // And a natural sort of the same catalogue opens differently, so this case can tell them apart:
  // localeCompare with numeric collation answers 12, 24, 48, 72, 96, 144 and the printed list does
  // not - which is the whole point of the SPEC sentence.
  const natural = cables.slice().sort(function (a, b) {
    return a.localeCompare(b, 'en', { numeric: true });
  });
  assert.notStrictEqual(natural.slice(0, 8).join(', '), cables.slice(0, 8).join(', '),
    'a natural sort would print ' + natural.slice(0, 8).join(', '));

  const q = base();
  q.nodes[1].model = 'plc-1x99-sca';
  const splitterError = engine.network.validate(q, registry).errors.filter(function (e) {
    return e.indexOf('unknown splitter model') !== -1;
  })[0];
  const splitters = registry.all('splitter').map(function (s) { return s.model; }).sort();
  assert.strictEqual(splitterError,
    'node "n2" uses unknown splitter model "plc-1x99-sca" - known models: ' + splitters.slice(0, 8).join(', ') +
    (splitters.length > 8 ? ', ...' : ''));

  // An `ont` node accepts an ONT or a transceiver model, so the list it is offered is both
  // catalogues, sorted together - the message already says "ont/transceiver".
  const r = base();
  r.nodes[2].model = 'nope-9000';
  const ontError = engine.network.validate(r, registry).errors.filter(function (e) {
    return e.indexOf('unknown ont/transceiver model') !== -1;
  })[0];
  const both = Array.from(new Set(
    registry.all('ont').map(function (o) { return o.model; })
      .concat(registry.all('transceiver').map(function (t) { return t.model; }))
  )).sort();
  assert.strictEqual(ontError,
    'node "n3" uses unknown ont/transceiver model "nope-9000" - known models: ' + both.slice(0, 8).join(', ') + ', ...');
  // An ONT, not only transceivers, has to appear in the window - that is the property, and it used to
  // be asserted as `gpon-ont-1ge` by name. That name was the fifth ONT in plain string order, so the
  // dzs-2426a1/dzs-2428b1 rows pushed it past the eight-model window and the case failed on a
  // catalogue that is correct: gh#174's lesson, one lane later. The window still holds ONTs (four
  // calix/adtran rows), so the property is asserted instead of the incumbent.
  assert.ok(both.slice(0, 8).some(function (m) { return registry.has('ont', m); }),
    'the window names ONT models as well as transceivers: ' + ontError);

  // A closure warns rather than errors, and the warning carries the same remedy.
  const v = base();
  v.nodes.splice(1, 0, { id: 'n5', type: 'closure', model: 'mystery-box' });
  v.spans = [
    { id: 's1', from: 'n1', to: 'n5', cable: 'g652d-loose-12', lengthM: 500 },
    { id: 's2', from: 'n5', to: 'n2', cable: 'g652d-loose-12', lengthM: 400 },
    { id: 's3', from: 'n2', to: 'n3', cable: 'g657a2-drop-1', lengthM: 40 }
  ];
  const warning = engine.network.validate(v, registry).warnings.filter(function (w) {
    return w.indexOf('unknown closure model') !== -1;
  })[0];
  assert.ok(warning.indexOf(' - known models: ') !== -1, warning);
});

done();
