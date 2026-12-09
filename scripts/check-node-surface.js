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
 * This script names every banned API in its own tables, and `maskNonCode` blanks string text - so it
 * would pass without an exemption. The exemption is kept anyway: a guard that depends on its own mask
 * being right cannot notice when it is wrong, and the emitted `.js` carries a second copy of the
 * tables. It exempts the `.ts` and the `.js` the build emits beside it.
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
const IDENT_CHAR = /[A-Za-z0-9_$]/;
/** The escape character, named so this file never holds a bare one inside a string literal. */
const BACKSLASH = String.fromCharCode(0x5c);
/**
 * A word an expression may follow, so the `/` after it begins a pattern rather than dividing.
 *
 * This is the only vocabulary the mask needs: whether the previous token ends an expression is
 * carried as a flag (`exprEnds`), not re-derived from punctuation, which is what makes `value! / 2`
 * and `n++ / 2` divide and `return /x/` a pattern.
 */
const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'instanceof', 'in', 'of', 'new',
    'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
/**
 * The file with everything that is not code blanked, at its own length: comments, string text,
 * template text and regex pattern text. What is left is code, so a needle is a call and nothing else.
 *
 * A naive substring scan hits comments, docs and this file's own tables, so text has to go before a
 * needle is looked for - and the boundary between text and code has to be found by reading, not by
 * matching punctuation. The strip used to be two regular expressions, and a regular expression cannot
 * tell a comment marker from the same two characters inside a string. Both markers are written in
 * strings in this repo - `line.startsWith('//')` is how a reader skips a comment line - and measured
 * on `main` at b5849c8, `const marker = '//'; const x = rows.toSorted();` answered **no finding**:
 * the string's `//` opened a line comment that blanked the call beside it, so a Node 20 API passed
 * the gate and failed only on the Node 18 job, twenty minutes later, attributed to the runner. A
 * string holding the opening marker did the same up to the next closing marker in the file, a marker
 * inside a regex character class was read as a comment, and a needle in template text was reported as
 * a call. The rules here are `scripts/check-no-any.ts`'s, one guard over, because they are the same
 * questions about the same four ways text hides code.
 *
 * An unterminated `'…'`, `"…"` or `/…/` ends at the newline (none of them may span one), so a typo
 * costs one line rather than silence to the end of the file; a template literal may span one, and a
 * `${…}` inside it is code again.
 */
function maskNonCode(src) {
    const out = [];
    const stack = [{ kind: 'code', depth: 0 }];
    /** Did the token just read end an expression? Then a `/` after it divides. */
    let exprEnds = false;
    let i = 0;
    /** Push one character of text: blanked, except that a line break stays a line break. */
    const blank = (c) => {
        out.push(c === '\n' ? '\n' : ' ');
    };
    while (i < src.length) {
        const frame = stack[stack.length - 1];
        const ch = src[i];
        if (frame.kind === 'template') {
            if (ch === BACKSLASH) {
                blank(ch);
                if (i + 1 < src.length)
                    blank(src[i + 1]);
                i += 2;
            }
            else if (ch === '`') {
                stack.pop();
                blank(ch);
                i += 1;
                exprEnds = true;
            }
            else if (ch === '$' && src[i + 1] === '{') {
                stack.push({ kind: 'code', depth: 0 });
                out.push('$', '{');
                i += 2;
                exprEnds = false;
            }
            else {
                blank(ch);
                i += 1;
            }
            continue;
        }
        // A line comment: blank to the newline, which stays (the line break is what ends it).
        if (ch === '/' && src[i + 1] === '/') {
            while (i < src.length && src[i] !== '\n') {
                blank(src[i]);
                i += 1;
            }
            continue;
        }
        // A block comment: blank to the closing marker, or to the end of the file when it never closes -
        // which is what the text says, so the rest really is commented out.
        if (ch === '/' && src[i + 1] === '*') {
            while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) {
                blank(src[i]);
                i += 1;
            }
            if (i < src.length) {
                out.push(' ', ' ');
                i += 2;
            }
            continue;
        }
        // A pattern: its text is blanked, so a marker or a quote inside it cannot open anything.
        if (ch === '/' && !exprEnds) {
            blank(ch);
            i += 1;
            let inClass = false;
            while (i < src.length) {
                const rc = src[i];
                if (rc === '\n')
                    break;
                if (rc === BACKSLASH) {
                    blank(rc);
                    if (i + 1 < src.length)
                        blank(src[i + 1]);
                    i += 2;
                    continue;
                }
                blank(rc);
                i += 1;
                if (rc === '[')
                    inClass = true;
                else if (rc === ']')
                    inClass = false;
                else if (rc === '/' && !inClass) {
                    // The flags after the closing marker are part of the literal.
                    while (i < src.length && IDENT_CHAR.test(src[i])) {
                        blank(src[i]);
                        i += 1;
                    }
                    break;
                }
            }
            exprEnds = true;
            continue;
        }
        // A string: closed by its own quote on the same line, and its text blanked.
        if (ch === '"' || ch === "'") {
            const quote = ch;
            blank(ch);
            i += 1;
            while (i < src.length) {
                const sc = src[i];
                if (sc === '\n')
                    break;
                if (sc === BACKSLASH) {
                    blank(sc);
                    if (i + 1 < src.length)
                        blank(src[i + 1]);
                    i += 2;
                    continue;
                }
                blank(sc);
                i += 1;
                if (sc === quote)
                    break;
            }
            exprEnds = true;
            continue;
        }
        if (ch === '`') {
            stack.push({ kind: 'template', depth: 0 });
            blank(ch);
            i += 1;
            continue;
        }
        if (IDENT_CHAR.test(ch)) {
            const start = i;
            while (i < src.length && IDENT_CHAR.test(src[i]))
                i += 1;
            const word = src.slice(start, i);
            out.push(word);
            // A word reached through `.` is a member name (`obj.return / 2` divides), never a keyword.
            const member = start > 0 && src[start - 1] === '.';
            exprEnds = member || !REGEX_AFTER_WORD.has(word);
            continue;
        }
        if (ch === '{') {
            frame.depth += 1;
            out.push(ch);
            i += 1;
            exprEnds = false;
            continue;
        }
        if (ch === '}') {
            if (stack.length > 1 && frame.depth === 0)
                stack.pop(); // the end of a `${…}`: text resumes
            else
                frame.depth -= 1;
            out.push(ch);
            i += 1;
            exprEnds = false; // a block can be followed by a pattern
            continue;
        }
        // A postfix operator ends its operand: `n++ / 2` and `value! / 2` divide.
        if ((ch === '+' || ch === '-') && src[i + 1] === ch && exprEnds) {
            out.push(ch, ch);
            i += 2;
            continue;
        }
        if (ch === '!' && exprEnds) {
            out.push(ch);
            i += 1;
            continue;
        }
        // Whitespace is not a token: it neither ends nor begins an expression, so the space between a
        // word and the `/` after it must not turn that slash into a pattern.
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
            out.push(ch);
            i += 1;
            continue;
        }
        out.push(ch);
        i += 1;
        exprEnds = ch === ')' || ch === ']';
    }
    return out.join('');
}
/**
 * Every banned API one file uses, in table order. `rel` is only the name the finding carries, so a
 * caller can scan text that is not on disk - the suite does exactly that.
 *
 * The `Node 18` entry keeps its exemption here rather than in the loop that uses it: the boundary is
 * a property of the API, not of one caller, and a second copy of that rule is how the two drift.
 */
function scanSource(rel, src) {
    const code = maskNonCode(src);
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
