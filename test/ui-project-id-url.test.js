'use strict';
// A project id is a file name, and the store keeps # and % because a file name may carry them.
//
// web/app.js built every project URL by concatenation - '/api/projects/' + id - so an id the
// server accepts could not be opened by the page that listed it. The browser resolves the string
// against the page first: # starts a fragment and % starts an escape. Measured against the real
// server with "Site #3.json" and "100% Coverage.json" on disk (GET /api/projects lists both):
//
//   GET /api/projects/Site%20          (what the raw id asks for)  404 invalid project id "Site "
//   GET /api/projects/Site%20%233      (percent-encoded)            200
//   GET /api/projects/100%%20Coverage  (what the raw id asks for)  400 request path is not valid
//                                                                     percent-encoding
//   GET /api/projects/100%25%20Coverage (percent-encoded)           200
//
// So the picker drew two rows and no door in the UI could open either: the refusal named a path the
// planner never typed, and the project they clicked stayed closed. printPlan already encodes its id;
// the eight API call sites now go through projectUrl, and this test drives the real web/app.js with
// the id a copy makes in the file manager.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { test, assert, done } = require('./harness');
const GFDom = require('../web/dom');
const GFPalette = require('../web/palette');

/** One element, as little of it as app.js touches (the shape ui-head-end-coordinate uses). */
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

function plant(id) {
  return {
    id: id,
    name: id,
    nodes: [{ id: 'o', type: 'olt', model: 'gpon-b-plus-8', lat: 51.5, lon: -0.1 }],
    spans: [],
    derived: { summary: {}, stats: {} }
  };
}

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status: status,
    statusText: status === 404 ? 'Not Found' : 'OK',
    json: function () { return Promise.resolve(body); }
  };
}

/**
 * Boot web/app.js against a stub page whose project list holds one id, and answer fetch the way a
 * browser asks: the string resolved against the page, then the resulting pathname routed. That
 * resolution is the defect - a raw # never reaches this function pathname.
 */
function boot(id) {
  const document = stubDocument();
  global.document = document;
  const requests = [];
  const answers = new Map();
  const base = '/api/projects/' + encodeURIComponent(id);
  answers.set('/api/projects', response(200, { projects: [{ id: id, name: id, nodes: 1, spans: 0, onts: 0 }] }));
  answers.set(base, response(200, plant(id)));
  answers.set(base + '/budget', response(200, { budgets: [] }));
  answers.set(base + '/bom', response(200, { byCable: [], lines: [] }));
  answers.set(base + '/strands', response(200, { rows: [] }));
  answers.set('/api/health', response(200, { ok: true, version: '9.9.9' }));
  answers.set('/api/parts', response(200, { counts: { total: 0 }, parts: {} }));
  const fetch = function (target, init) {
    const url = new URL(target, 'http://glassforge.local');
    requests.push({ pathname: url.pathname, method: (init && init.method) || 'GET' });
    return Promise.resolve(answers.get(url.pathname) || response(404, { error: 'no such endpoint: ' + url.pathname }));
  };
  const sandbox = {
    document: document,
    window: { open: function () {} },
    localStorage: { getItem: function () { return null; }, setItem: function () {} },
    fetch: fetch,
    GFScene: {
      project: function () { return { nodes: [], scale: 1, centre: { lat: 0, lon: 0 }, metresPerPixel: 1 }; },
      drawnRoutePoints: function () { return []; },
      projectPoints: function () { return []; },
      spanLabel: function (span) { return span.id; },
      nodeColour: function () { return '#000'; },
      nodeLabel: function (node) { return node.id; },
      distanceM: function () { return 10; },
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
  return { document: document, requests: requests };
}

function settle() {
  let chain = Promise.resolve();
  for (let i = 0; i < 6; i++) {
    chain = chain.then(function () { return new Promise(function (r) { setTimeout(r, 0); }); });
  }
  return chain;
}

/** The picker row for the one project in the list. */
function projectRow(document) {
  const rows = document.querySelector('#project-list').children;
  return rows[rows.length - 1];
}

async function openListed(id) {
  const page = boot(id);
  await settle();
  const row = projectRow(page.document);
  assert.ok(row && row.handlers.click, 'the picker drew no clickable row for ' + JSON.stringify(id));
  row.handlers.click();
  await settle();
  return page;
}

// The picker's click handler does not catch: `openProject` rejects and nothing catches it, so the
// refusal would end the process before the assertion below ran. The rejection is still the answer
// the page received, so it is collected rather than swallowed.
let pageRefusal = null;
process.on('unhandledRejection', function (err) { pageRefusal = err; });

async function main() {
  const site = await openListed('Site #3');
  const siteAsks = site.requests.filter(function (r) { return r.pathname.indexOf('/api/projects/Site') === 0; });
  test('a project id with a hash is asked for through its encoded path', function () {
    assert.ok(siteAsks.length, 'the picker click never asked for the project');
    // The path the browser sends for the raw id is /api/projects/Site%20 - the fragment took "#3"
    // with it - which the real server refuses as invalid project id "Site ".
    for (const request of siteAsks) {
      assert.strictEqual(request.pathname.indexOf('/api/projects/Site%20%233'), 0,
        'requested ' + request.pathname + ' instead of the encoded id');
    }
  });
  test('the project the picker drew actually opened', function () {
    assert.strictEqual(pageRefusal, null, 'opening the listed project failed: ' +
      (pageRefusal && pageRefusal.message));
    assert.strictEqual(site.document.querySelector('#project-name').value, 'Site #3');
  });

  const percent = await openListed('100% Coverage');
  const percentAsks = percent.requests.filter(function (r) { return r.pathname.indexOf('/api/projects/100') === 0; });
  test('a project id with a percent sign is asked for through its encoded path', function () {
    assert.ok(percentAsks.length, 'the picker click never asked for the project');
    // The raw id asks for /api/projects/100%%20Coverage, which the real server answers
    // 400 "the request path is not valid percent-encoding".
    for (const request of percentAsks) {
      assert.strictEqual(request.pathname.indexOf('/api/projects/100%25%20Coverage'), 0,
        'requested ' + request.pathname + ' instead of the encoded id');
    }
    assert.strictEqual(percent.document.querySelector('#project-name').value, '100% Coverage');
  });

  // One tab, three doors: the project read, the budget read, and the budget's upstream pass. A
  // helper used at one site and not the others is the same defect one tab over, so the whole set is
  // checked rather than the first request that matches.
  const budgets = site.requests.filter(function (r) { return r.pathname.indexOf('/budget') !== -1; });
  test('the budget requests the Signal tab fires carry the encoded id too', function () {
    assert.ok(budgets.length >= 1, 'the Signal tab fired no budget request');
    for (const request of budgets) {
      assert.strictEqual(request.pathname, '/api/projects/Site%20%233/budget');
    }
  });

  done();
}

main().catch(function (err) {
  console.error('FAIL suite crashed: ' + (err && err.stack ? err.stack : err));
  require('./harness').state.failed++;
  done();
  process.exitCode = 1;
});
