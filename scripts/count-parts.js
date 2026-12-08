#!/usr/bin/env node
/**
 * The catalogue counts in the README and in docs/API.md come from the catalogue.
 *
 * Both files make a claim a reader will act on ("32 parts", or the `parts` block a `/api/health`
 * caller reads), and a hand-maintained number drifts the first time somebody adds a splitter. This
 * script renders those blocks from the registry and, with `--check`, fails the build when either file
 * disagrees - which is also what stops two branches from both editing the number and conflicting.
 *
 * Usage:
 *   node scripts/count-parts.js            # rewrite both blocks
 *   node scripts/count-parts.js --check    # exit 1 if README.md or docs/API.md is out of date
 */
'use strict';

const fs = require('fs');
const path = require('path');
const engine = require('../engine');

const ROOT = path.join(__dirname, '..');
const README = path.join(ROOT, 'README.md');
const API_DOC = path.join(ROOT, 'docs', 'API.md');
const START = '<!-- parts:start -->';
const END = '<!-- parts:end -->';

const HEALTH_START = '<!-- health:start -->';
const HEALTH_END = '<!-- health:end -->';
// The health block is a JSON body inside a fence, so it is wrapped at a readable width rather than
// one long line: the block is quoted in issues and PRs, and a 200-column line is unreadable there.
const HEALTH_WIDTH = 100;

function label(kind, n) {
  const names = { cable: 'cables', splitter: 'splitters', olt: 'OLTs', ont: 'ONTs', closure: 'closures', connector: 'connectors', splice: 'splices' };
  return n + ' ' + (names[kind] || kind);
}

function render() {
  const counts = engine.createRegistry().counts();
  const kinds = engine.parts.KINDS.map(function (k) { return label(k, counts.byKind[k]); });
  return START + '\n**' + counts.total + ' parts across ' + engine.parts.KINDS.length + ' kinds** — ' +
    kinds.join(', ') + '.\n' + END;
}

// The `parts` object of GET /api/health is the one figure in that body a reader can check against the
// catalogue, so it is rendered here; `version` is package.json's and is rendered too. `projects` and
// `uptimeS` belong to the running process and stay illustrative.
function renderHealth() {
  const counts = engine.createRegistry().counts();
  const version = require('../package.json').version;

  const head = '    parts: { total: ' + counts.total + ', byKind: { ';
  const pad = ' '.repeat(head.length);
  const entries = engine.parts.KINDS.map(function (k) { return k + ': ' + counts.byKind[k]; });
  const lines = [];
  let line = head;
  entries.forEach(function (entry, i) {
    const piece = entry + (i < entries.length - 1 ? ', ' : '');
    if (line.length + piece.length > HEALTH_WIDTH && line !== head) {
      lines.push(line.replace(/\s+$/, ''));
      line = pad + piece;
    } else {
      line += piece;
    }
  });
  lines.push(line.replace(/\s+$/, '') + ' } },');

  return [
    HEALTH_START,
    '```',
    'GET /api/health',
    '→ { ok: true, name: "glassforge", version: "' + version + '",'
  ].concat(lines, [
    '    projects: 0, uptimeS: 3 }',
    '```',
    HEALTH_END
  ]).join('\n');
}

// Replace the marked block in `file`. A missing file or a missing marker is an error, not a no-op:
// the block is the gate, and a gate that quietly disappears is worse than a stale figure.
function syncOne(file, markers, block, check) {
  const name = path.relative(ROOT, file).split(path.sep).join('/');
  if (!fs.existsSync(file)) return { error: 'no ' + name };
  const text = fs.readFileSync(file, 'utf8');
  const start = text.indexOf(markers.start);
  const end = text.indexOf(markers.end);
  if (start === -1 || end === -1 || end < start) {
    return { error: name + ' has no ' + markers.start + ' ... ' + markers.end + ' block to keep the counts in' };
  }
  const current = text.slice(start, end + markers.end.length);
  if (current === block) return { name: name, updated: null, stale: false };
  if (check) return { name: name, stale: true, current: current, wanted: block };
  fs.writeFileSync(file, text.slice(0, start) + block + text.slice(end + markers.end.length));
  return { name: name, updated: name, stale: false };
}

function main() {
  const check = process.argv.includes('--check');
  const results = [
    syncOne(README, { start: START, end: END }, render(), check),
    syncOne(API_DOC, { start: HEALTH_START, end: HEALTH_END }, renderHealth(), check)
  ];

  const errors = results.filter(function (r) { return r.error; });
  if (errors.length) {
    errors.forEach(function (r) { console.error(r.error); });
    process.exit(1);
  }

  const stale = results.filter(function (r) { return r.stale; });
  if (stale.length) {
    stale.forEach(function (r) {
      console.error(r.name + ' part counts are out of date.' +
        '\n  in ' + r.name + ': ' + r.current.replace(/\n/g, ' ') +
        '\n  in the catalogue: ' + r.wanted.replace(/\n/g, ' '));
    });
    console.error('Run: node scripts/count-parts.js');
    process.exit(1);
  }

  const counts = engine.createRegistry().counts();
  const summary = counts.total + ' parts, ' +
    engine.parts.KINDS.map(function (k) { return k + ' ' + counts.byKind[k]; }).join(', ');
  const written = results.filter(function (r) { return r.updated; });
  if (written.length) {
    written.forEach(function (r) { console.log(r.updated + ' part counts updated.'); });
    return;
  }
  console.log('OK - README and docs/API.md part counts match the catalogue (' + summary + ')');
}

if (require.main === module) main();

module.exports = { render: render, renderHealth: renderHealth };
