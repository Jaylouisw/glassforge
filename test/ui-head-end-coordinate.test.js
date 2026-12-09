'use strict';
// The auto-design head-end box, driven as the browser drives it.
//
// `autoPayload` converted both boxes with `Number()` and then tested `isFinite` plus `=== ''`. Two
// spellings a planner can type therefore became a plausible coordinate instead of a refusal:
// `Number('0x33')` is 51 (`0o17` is 15, `0b110011` is 51) and `Number('   ')` is 0 - the whitespace
// box is the `Number('')` is 0 defect the demand reader was fixed for, one empty-cell guard away.
// Latitude 0 and 51 are both inside -90..90 and -180..180, so the engine's range check downstream
// answered a design measured from the wrong place: a network on the equator, or one degree south of
// the house the planner typed. This is gh#848's grammar (a radix spelling is not a coordinate) at
// the one reader that converts before the engine ever sees the text.
//
// The engine refuses the same spellings: `demand.parseCsv('lat,lon\n0x33,-0.1')` answers
// `latitude/longitude are not numbers`. So the browser test below is not a style check - it is the
// agreement between two readers of one grammar, held spelling by spelling.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { test, assert, done } = require('./harness');
const GFDom = require('../web/dom');
// The page loads `/palette.js` before `/app.js` (`test/ui-palette-placement.test.js` asserts that
// order), and `renderPalette` reads the kind order from it, so the stub page carries it too.
const GFPalette = require('../web/palette');
const demand = require('../engine/demand');

/** One element, as little of it as `app.js` touches. */
function element(tag) {
  const node = {
    tagName: tag || 'div',
    textContent: '',
    value: '',
    hidden: false,
    style: {},
    children: [],
    handlers: {},
    classList: { toggle: function () {} },
    setAttribute: function () {},
    getAttribute: function () { return null; },
    appendChild: function (child) { node.children.push(child); return child; },
    addEventListener: function (type, fn) { node.handlers[type] = fn; },
    remove: function () {},
    click: function () {},
    cloneNode: function () { return element(tag); },
    insertBefore: function () {},
    firstChild: null,
    getBoundingClientRect: function () { return { left: 0, top: 0, width: 900, height: 560 }; },
    querySelector: function () { return null; },
    querySelectorAll: function () { return []; }
  };
  return node;
}

function stubDocument() {
  const bySelector = new Map();
  const doc = {
    handlers: {},
    body: element('body'),
    querySelector: function (sel) {
      if (!bySelector.has(sel)) bySelector.set(sel, element(sel === '#canvas' ? 'svg' : 'div'));
      return bySelector.get(sel);
    },
    querySelectorAll: function () { return []; },
    createElement: function (tag) { return element(tag); },
    createElementNS: function (ns, tag) { return element(tag); },
    addEventListener: function (type, fn) { doc.handlers[type] = fn; }
  };
  return doc;
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status: status,
    statusText: status === 400 ? 'Bad Request' : 'OK',
    json: function () { return Promise.resolve(body); }
  };
}

/**
 * Boot `web/app.js` against a stub page and answer `/api/design/synthesise` with a refusal, so a
 * request that should never have been sent is visible in `requests`.
 */
async function boot() {
  const document = stubDocument();
  global.document = document;
  const requests = [];
  const fetch = function (target, init) {
    requests.push({ target: target, body: init && init.body ? JSON.parse(init.body) : null });
    if (target.indexOf('/api/design/synthesise') === 0) {
      return Promise.resolve(response(400, { error: 'the design endpoint answers for this test only' }));
    }
    if (target.indexOf('/api/health') === 0) return Promise.resolve(response(200, { ok: true, version: '9.9.9' }));
    if (target.indexOf('/api/parts') === 0) return Promise.resolve(response(200, { counts: { total: 0 }, parts: {} }));
    if (target.indexOf('/api/projects') === 0) return Promise.resolve(response(200, { projects: [] }));
    throw new Error('the UI asked for an endpoint this test does not stub: ' + target);
  };
  const sandbox = {
    document: document,
    window: { open: function () {} },
    localStorage: { getItem: function () { return null; }, setItem: function () {} },
    fetch: fetch,
    FileReader: function () {
      const reader = this;
      reader.result = null;
      reader.readAsText = function (file) { reader.result = file.text; reader.onload(); };
      reader.readAsArrayBuffer = function (file) { reader.result = file.buffer; reader.onload(); };
    },
    GFScene: {
      project: function () { return {}; },
      unproject: function () { return { lat: 0, lon: 0 }; },
      exportPlan: function () { return { width: 0, height: 0, label: '' }; }
    },
    GFDom: GFDom,
    GFPalette: GFPalette,
    setTimeout: function (fn) { fn(); return 0; },
    clearTimeout: function () {},
    prompt: function () { return null; },
    console: console,
    Image: function () {},
    URL: { createObjectURL: function () { return 'blob:test'; }, revokeObjectURL: function () {} },
    Blob: function () {},
    XMLSerializer: function () { this.serializeToString = function () { return ''; }; }
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  vm.runInNewContext(source, sandbox, { filename: 'web/app.js' });
  document.handlers.DOMContentLoaded();
  return {
    document: document,
    status: document.querySelector('#auto-status'),
    demandBox: document.querySelector('#demand-input'),
    latBox: document.querySelector('#he-lat'),
    lonBox: document.querySelector('#he-lon'),
    run: document.querySelector('#auto-run'),
    requests: requests
  };
}

/** Type a demand list and a head-end, press Design, and let the promise chain run out. */
async function design(page, lat, lon) {
  const before = page.requests.length;
  page.demandBox.value = 'label,lat,lon\nA,51.5000,-0.1000\nB,51.5004,-0.0998';
  page.latBox.value = lat;
  page.lonBox.value = lon;
  page.run.handlers.click();
  await new Promise(function (resolve) { setImmediate(resolve); });
  await new Promise(function (resolve) { setImmediate(resolve); });
  return page.requests.slice(before).filter(function (r) {
    return r.target.indexOf('/api/design/synthesise') === 0;
  });
}

/** Does the demand reader accept this text as a latitude, for a row whose longitude is sane? */
function csvAccepts(text) {
  const parsed = demand.parseCsv('lat,lon\n' + text + ',-0.1');
  return parsed.points.length === 1;
}

async function main() {
  // The grammar is the engine's, so every spelling has to get the same verdict from both readers.
  // Values stay inside -90..90 so this compares spellings, not ranges - a percentage of latitude is
  // the engine's `isCoordinate`, not the box's.
  const spellings = ['51.5', ' 51.5 ', '+51.5', '1e1', '.5', '51.', '-0.1',
    '0x33', '0o17', '0b110011', '   ', '', '51,5', 'Infinity', 'NaN', 'e1', '1e400'];
  for (const spelling of spellings) {
    const page = await boot();
    const sent = await design(page, spelling, '-0.1');
    const uiAccepts = sent.length === 1;
    const engineAccepts = csvAccepts(spelling);
    test('the head-end box and the demand reader agree on ' + JSON.stringify(spelling), function () {
      assert.strictEqual(uiAccepts, engineAccepts,
        'the UI ' + (uiAccepts ? 'accepted' : 'refused') + ' ' + JSON.stringify(spelling) +
        ' while the engine ' + (engineAccepts ? 'accepted' : 'refused') + ' it');
      if (!uiAccepts) {
        assert.ok(page.status.textContent.indexOf('latitude') !== -1,
          'the refusal does not name the box that is wrong: ' + page.status.textContent);
      }
    });
  }

  const hex = await boot();
  await design(hex, '0x33', '-0.1');
  test('a hex spelling is refused by quoting it, not designed from latitude 51', function () {
    assert.ok(hex.status.textContent.indexOf('"0x33"') !== -1,
      'the refusal does not read the value back: ' + hex.status.textContent);
  });

  const blank = await boot();
  await design(blank, '   ', '-0.1');
  test('a whitespace-only box is empty, not the equator', function () {
    assert.ok(blank.status.textContent.indexOf('empty') !== -1,
      'a blank box was not refused as empty: ' + blank.status.textContent);
  });

  const ok = await boot();
  const sent = await design(ok, '51.5000', ' -0.1000 ');
  test('a decimal head-end is sent as the number it spells, trimmed', function () {
    assert.strictEqual(sent.length, 1, 'a valid head-end did not reach the design endpoint');
    assert.strictEqual(sent[0].body.headEnd.lat, 51.5);
    assert.strictEqual(sent[0].body.headEnd.lon, -0.1);
  });

  done();
}

main().catch(function (err) {
  console.error('FAIL suite crashed: ' + (err && err.stack ? err.stack : err));
  require('./harness').state.failed++;
  done();
  process.exitCode = 1;
});
