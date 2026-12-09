'use strict';
// The KML upload, driven as the browser drives it.
//
// `web/app.js` is one IIFE with no exports, so the only honest way to test what it does with a
// response is to run the real file against a stub DOM and fire the file input's handler. This exists
// because the import path had two readers for one answer: `importNetwork` refused a non-2xx response
// with the server's own sentence, and `importKml` went straight to `result.routes.length`. A refused
// file - a KML with a gap tuple, or a file that is not KML - came back as `Cannot read properties of
// undefined (reading 'length')`: the UI blamed itself for a file the server had already named, and
// the sentence the user needed never reached the screen.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { test, assert, done } = require('./harness');
const GFDom = require('../web/dom');
// The page loads `/palette.js` before `/app.js` (`test/ui-palette-placement.test.js` asserts that
// order), and `renderPalette` reads the kind order from it, so the stub page carries it too.
const GFPalette = require('../web/palette');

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

/**
 * A page with every selector `app.js` asks for, and the dispatcher `DOMContentLoaded` needs.
 * Elements are made on demand, so a new `$(...)` in the UI cannot make this test fall over silently.
 */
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

/** A fetch answer shaped like the server's: `{ error }` with a status. */
function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status: status,
    statusText: status === 400 ? 'Bad Request' : 'OK',
    json: function () { return Promise.resolve(body); }
  };
}

/**
 * Boot `web/app.js` against a fresh stub page and return it.
 *
 * `importAnswer` is what `/api/import/kml` resolves to; every other route answers the smallest body
 * `init()` can load a page from. The stub document stays the Node global for the whole suite because
 * `GFDom.el` falls back to it when no `doc` is passed - and `init()` keeps drawing after the boot
 * promise resolves.
 */
async function boot(importAnswer) {
  const document = stubDocument();
  global.document = document;
  const requests = [];
  const fetch = function (target) {
    requests.push(target);
    if (target.indexOf('/api/import/kml') === 0) return Promise.resolve(importAnswer);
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
    // The file is already in hand, so reading it is synchronous: the handler `app.js` sets is what
    // is under test, not the browser's file API.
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
    URL: {
      createObjectURL: function () { return 'blob:test'; },
      revokeObjectURL: function () {}
    },
    Blob: function () {},
    XMLSerializer: function () { this.serializeToString = function () { return ''; }; }
  };
  const source = fs.readFileSync(path.join(__dirname, '..', 'web', 'app.js'), 'utf8');
  vm.runInNewContext(source, sandbox, { filename: 'web/app.js' });
  // `app.js` waits for DOMContentLoaded; a stub page has to send it before any handler exists.
  document.handlers.DOMContentLoaded();
  return {
    document: document,
    banner: document.querySelector('#banner'),
    fileInput: document.querySelector('#kml-file'),
    requests: requests
  };
}

/** Choose a file in the import input, and let the handler's promise chain finish. */
async function upload(page, name, text) {
  page.fileInput.handlers.change({
    target: { files: [{ name: name, text: text, buffer: new ArrayBuffer(0) }] }
  });
  // Two turns: the file reader is synchronous, but `fetch(...).then(...)` is not.
  await new Promise(function (resolve) { setImmediate(resolve); });
  await new Promise(function (resolve) { setImmediate(resolve); });
}

async function main() {
  const refused = await boot(response(400, {
    error: 'not a KML document: the body does not open with <kml>'
  }));
  await upload(refused, 'survey.kml', 'this is not xml');
  test('a refused KML upload shows the server sentence, not a TypeError about routes', function () {
    assert.strictEqual(refused.banner.hidden, false, 'a refused upload said nothing at all');
    assert.ok(refused.banner.textContent.indexOf('not a KML document') !== -1,
      'the refusal the server sent was not shown; the banner read: ' + refused.banner.textContent);
    assert.ok(refused.banner.textContent.indexOf('Cannot read properties') === -1,
      'the UI turned the server refusal into its own TypeError: ' + refused.banner.textContent);
    assert.strictEqual(refused.banner.style.borderColor, 'var(--fail)',
      'a refusal must be drawn as a refusal');
  });

  const partial = await boot(response(200, {
    routes: [{ name: 'Main St', lengthM: 100 }],
    points: [],
    duplicates: 0,
    droppedCoordinates: 2,
    routeM: 100
  }));
  await upload(partial, 'survey.kml', '<kml/>');
  test('an import that lost coordinate tuples is drawn as a warning, not as a failure', function () {
    assert.strictEqual(partial.banner.hidden, false);
    assert.ok(partial.banner.textContent.indexOf('1 route(s)') !== -1, partial.banner.textContent);
    // The message reports a successful import with a caveat; the banner's only other kind is the
    // failure red, which is the wrong verdict for a drawing that loaded.
    assert.strictEqual(partial.banner.style.borderColor, 'var(--warn)', partial.banner.textContent);
  });

  const clean = await boot(response(200, {
    routes: [{ name: 'Main St', lengthM: 100 }],
    points: [{ name: 'P1' }],
    duplicates: 0,
    droppedCoordinates: 0,
    routeM: 100
  }));
  await upload(clean, 'survey.kml', '<kml/>');
  test('a clean import is drawn as a success', function () {
    assert.strictEqual(clean.banner.style.borderColor, 'var(--ok)', clean.banner.textContent);
  });

  done();
}

main().catch(function (err) {
  console.error('FAIL suite crashed: ' + (err && err.stack ? err.stack : err));
  require('./harness').state.failed++;
  done();
  process.exitCode = 1;
});
