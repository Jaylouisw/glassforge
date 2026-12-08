#!/usr/bin/env node
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SELF = exports.POST_18_METHODS = exports.POST_18 = void 0;
exports.scanSource = scanSource;
exports.sourceFiles = sourceFiles;
exports.main = main;
/**
 * The suite has to pass on Node 18, and the machine running it here is usually newer.
 *
 * CI tests 18, 20 and 22 (see the matrix in .github/workflows/ci.yml). A developer on Node 24 -
 * which is what this repo's own dev machine runs - can use `Array.prototype.toSorted`,
 * `Object.groupBy` or `Promise.withResolvers`, watch a green suite, and push a commit that fails
 * only on the oldest job. The failure then appears twenty minutes later attributed to "Test (Node
 * 18)", which reads like a flaky runner rather than "you used a Node 20 API".
 *
 * This is a static check on purpose: it needs no second Node install, so it runs on every push
 * including the ones that only ever see one interpreter.
 *
 * **A method table is only as good as its names.** The ES2024 `Set` methods (`union`, `intersection`,
 * `difference`, `symmetricDifference`, `isSubsetOf`, `isSupersetOf`, `isDisjointFrom`) are the reason
 * this file is worth testing: driven on a scratch tree, `a.union(b)` beside a line that held
 * `.toSorted(` answered one finding, for `.toSorted(`, and said nothing about the Set call - which
 * then dies on the Node 18 job with `a.union is not a function` (gh#729). Every name here is a claim
 * about a version, so the suite beside it (`test/node-surface-guard.test.js`) reads this table rather
 * than repeating the literals, and drives `scanSource` in both directions.
 *
 * Usage:
 *   node scripts/check-node-surface.js            # check, exit 1 on findings
 *   node scripts/check-node-surface.js --list     # also print what is allowed and why
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, '..');
const SKIP_DIRS = new Set(['node_modules', '.git', 'research', 'examples', 'dist', 'coverage']);
const EXTS = new Set(['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts']);
// Anything added after Node 18. Each entry: needle, the version it appeared, and the shape to
// suggest instead. Keep the suggestions concrete - the point is to tell a contributor what to type.
exports.POST_18 = [
    ['Object.groupBy', 'Node 21', 'a reduce() into an object, or a Map'],
    ['Map.groupBy', 'Node 21', 'a reduce() into a Map'],
    ['Array.fromAsync', 'Node 22', 'an async for-loop pushing into an array'],
    ['Promise.withResolvers', 'Node 22', 'new Promise(function (res, rej) { ... }) and keep the pair'],
    ['Promise.try', 'Node 24', 'a Promise.resolve().then(function () { return fn(); })'],
    ['isWellFormed', 'Node 20', 'a try/catch around encodeURIComponent'],
    ['toWellFormed', 'Node 20', 'a manual surrogate pass'],
    ['Error.isError', 'Node 24', 'instanceof Error'],
    ['RegExp.escape', 'Node 24', 'a manual escape of regex metacharacters']
];
// Method names that arrived after 18, matched as `.name(` so a comment cannot trip the check.
//
// The Set family is here because a set-algebra helper is a natural thing to write in a router or a
// BOM (`new Set(a).union(b)`), and the call site reads like any other method: there is no `Set.` in
// front of it for a static scan to see, only the name. The replacements are the hand-rolled shapes
// the engine already uses, so a refusal tells the contributor what to type rather than what to undo.
exports.POST_18_METHODS = [
    ['.toSorted(', 'Node 20', '.slice().sort()'],
    ['.toReversed(', 'Node 20', '.slice().reverse()'],
    ['.toSpliced(', 'Node 20', 'a copy plus splice'],
    ['.with(', 'Node 20', 'a copy plus an index assignment'],
    ['.union(', 'Node 22', 'new Set([...a, ...b])'],
    ['.intersection(', 'Node 22', 'new Set([...a].filter(function (x) { return b.has(x); }))'],
    ['.difference(', 'Node 22', 'new Set([...a].filter(function (x) { return !b.has(x); }))'],
    ['.symmetricDifference(', 'Node 22', 'the union of the two sets minus their intersection'],
    ['.isSubsetOf(', 'Node 22', 'every() over a with b.has()'],
    ['.isSupersetOf(', 'Node 22', 'every() over b with a.has()'],
    ['.isDisjointFrom(', 'Node 22', 'some() over a with b.has() answers false'],
    ['.findLast(', 'Node 18', 'allowed - Node 18 has it (kept here to document the boundary)']
];
/**
 * This script names every banned API in its own tables - as string literals, which `stripComments`
 * does not remove - so it exempts itself, the `.ts` and the `.js` the build emits beside it.
 */
exports.SELF = new Set(['scripts/check-node-surface.js', 'scripts/check-node-surface.ts']);
function walk(dir, out) {
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return out;
    }
    for (const e of entries) {
        if (e.name.startsWith('.') && e.name !== '.')
            continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
            if (SKIP_DIRS.has(e.name))
                continue;
            walk(full, out);
        }
        else if (EXTS.has(path.extname(e.name))) {
            out.push(full);
        }
    }
    return out;
}
// A naive substring scan hits comments, docs and this file's own tables. Strip line comments and
// block comments, and skip string literals' contents only where it matters (the needles contain
// no quotes), so a comment explaining an API does not fail the build.
function stripComments(src) {
    return src
        .replace(/\/\*[\s\S]*?\*\//g, ' ')
        .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ');
}
/**
 * Every banned API one file uses, in table order. `rel` is only the name the finding carries, so a
 * caller can scan text that is not on disk - the suite does exactly that.
 *
 * The `Node 18` entry keeps its exemption here rather than in the loop that uses it: the boundary is
 * a property of the API, not of one caller, and a second copy of that rule is how the two drift.
 */
function scanSource(rel, src) {
    const code = stripComments(src);
    const findings = [];
    for (const [needle, since, instead] of exports.POST_18.concat(exports.POST_18_METHODS)) {
        if (since === 'Node 18')
            continue; // documented boundary, not a finding
        if (code.indexOf(needle) === -1)
            continue;
        findings.push({ file: rel, what: needle, since: since, instead: instead });
    }
    return findings;
}
/** Every source file under the repo root the guard reads, sorted, relative to the root. */
function sourceFiles() {
    return walk(ROOT, []).sort();
}
function main(argv) {
    const list = argv.indexOf('--list') !== -1;
    const files = sourceFiles();
    if (list)
        for (const file of files)
            console.log('  ' + path.relative(ROOT, file).split(path.sep).join('/'));
    const findings = [];
    for (const file of files) {
        const relative = path.relative(ROOT, file).split(path.sep).join('/');
        if (exports.SELF.has(relative))
            continue;
        let src;
        try {
            src = fs.readFileSync(file, 'utf8');
        }
        catch {
            continue;
        }
        findings.push(...scanSource(relative, src));
    }
    if (list) {
        console.log('');
        console.log('APIs newer than the Node 18 floor, and what to use instead:');
        for (const [needle, since, instead] of exports.POST_18) {
            console.log('  ' + needle.padEnd(26) + since.padEnd(10) + instead);
        }
        for (const [needle, since, instead] of exports.POST_18_METHODS) {
            if (since === 'Node 18')
                continue;
            console.log('  ' + needle.padEnd(26) + since.padEnd(10) + instead);
        }
        console.log('');
    }
    if (findings.length) {
        console.error('Node ' + process.versions.node + ' runs these; Node 18 does not:');
        for (const f of findings) {
            console.error('  ' + f.file + ': ' + f.what + ' (' + f.since + ') - use ' + f.instead);
        }
        console.error('');
        console.error('CI tests Node 18/20/22. A green local run on ' + process.versions.node +
            ' does not mean the matrix is green.');
        return 1;
    }
    console.log('No API newer than Node 18 in ' + files.length + ' source file(s).');
    return 0;
}
if (require.main === module)
    process.exit(main(process.argv.slice(2)));
