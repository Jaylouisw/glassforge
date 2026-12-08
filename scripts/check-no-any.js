"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.findAny = findAny;
exports.main = main;
/**
 * Refuse the `any` type in TypeScript sources.
 *
 * Jay's rule is that `any` is never used: it switches off the checking that is the entire reason for
 * writing TypeScript. `unknown` plus a narrowing guard is the replacement.
 *
 * This started life as six regular expressions and had two measured false negatives - `satisfies any`
 * and `${value as any}` - because a type position cannot be found reliably by looking at punctuation.
 * In TypeScript the word `any` almost never appears as anything other than the type, so the check now
 * walks the file as a small state machine, ignores comments and string text, and reports the bare
 * identifier anywhere else.
 *
 * **A regex literal is its own state.** It was not, and a `/.../` was read as code: measured,
 * `/\bany\b/` was refused as a use of the type, while `/'/` started a string that never closed and
 * every `any` after it went unreported - the guard printed a clean count for a file it had stopped
 * reading, and `/https:\/\//` did the same by opening a line comment (gh#419). The repo's own
 * sources carry regex literals (`engine/fiber.ts`, `engine/kml.ts`), so the hole was one quote away
 * from live. Inside a pattern: the escape character skips the next character, a `[...]` class holds
 * `/` without ending the literal, and the flags after the closing `/` are part of it.
 *
 * Whether a `/` starts a pattern is a question about the previous token, not about punctuation
 * alone: a regex may begin where an expression may (`(`, `,`, `=`, `:`, `[`, `{`, `}`, `;`, `!`, `&`,
 * `|`, `?`, `+`, `-`, `*`, `%`, `^`, `~`, `<`, `>`, the start of the file, and after the keywords
 * that are followed by an expression), and division appears after an identifier, a number, `)` or
 * `]`. That is the same class of decision the two false negatives above were about, one token wider.
 * The slash after a *member* name is division too (`obj.return / 2`), so a word reached through `.`
 * is never read as a keyword.
 *
 * **A postfix operator ends an expression, so the slash after it divides.** TypeScript's non-null
 * assertion and the increment operators look like the operators that begin one - `!`, `+` and `-`
 * are in the pattern set above - but `value! / 2` and `n++ / 2` are division, and reading the slash
 * as the start of a pattern let the pattern swallow the rest of the line: measured on this scanner,
 * a line holding `const half = total! / 2; const a: any = 1;` answered **no hits at all**, so a
 * file with a type in it passed the gate. A single `+` after an operand is the binary operator and
 * not a postfix one, so `a + b / 2` is unaffected; a leading `!`, `+` or `-` still begins an
 * expression (`const ok = !/x/.test(s)`), so its slash is still a pattern.
 *
 * An unterminated `'...'`, `"..."` or `/.../` ends at the newline, because none of the three may span
 * one. A template literal may, so it does not. That is the difference between a scan that stops early
 * without saying so and one that reports the `any` on the line after a typo.
 *
 *   node scripts/check-no-any.js
 *   node scripts/check-no-any.js --list     # print every scanned file
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, '..');
const EXTS = new Set(['.ts', '.mts', '.cts']);
const SKIP_DIRS = new Set(['node_modules', '.git', 'data']);
function walk(dir, out) {
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    }
    catch {
        return out;
    }
    for (const entry of entries) {
        if (entry.isDirectory()) {
            if (SKIP_DIRS.has(entry.name))
                continue;
            walk(path.join(dir, entry.name), out);
        }
        else if (EXTS.has(path.extname(entry.name))) {
            out.push(path.join(dir, entry.name));
        }
    }
    return out;
}
const IDENT = /[A-Za-z0-9_$]/;
/** The escape character, named so this file never holds a bare one inside a string literal. */
const BACKSLASH = String.fromCharCode(0x5c);
/**
 * Characters a `/` may follow and still begin a regex literal: every one can be followed by an
 * expression. `}` is here because a block can; an object literal divided by something is not code
 * this project writes, and reading that slash as division costs the rest of the file when the
 * pattern holds a quote.
 */
const REGEX_AFTER_PUNCT = new Set([
    '(', '[', '{', '}', ',', ';', ':', '=', '!', '&', '|', '?', '+', '-', '*', '%', '^', '~', '<', '>'
]);
/** Keywords after which an expression - and so a regex - begins. */
const REGEX_AFTER_WORD = new Set([
    'return', 'typeof', 'case', 'in', 'of', 'do', 'else', 'yield', 'await', 'void', 'delete', 'new',
    'instanceof', 'throw'
]);
/**
 * Return one hit for every occurrence of the identifier `any` that is not inside a comment, a string,
 * or a regex literal.
 */
function findAny(source) {
    const hits = [];
    const lines = source.split('\n');
    const inTemplateExpr = [];
    let state = 'code';
    let line = 1;
    let column = 0;
    let ident = '';
    let identStart = null;
    let identAfterMember = false;
    let braceDepth = 0;
    /** The last significant character in code: what decides `/` as division against a pattern. */
    let lastChar = null;
    /** The last word in code, when it is a token in its own right (not a member name). */
    let lastWord = null;
    /**
     * Did the token just ended leave a complete expression behind (a word, a literal, `)` or `]`)? It
     * is what tells a postfix `!`, `++` or `--` from the operator that begins an expression, and so a
     * division from a pattern.
     */
    let lastWasOperand = false;
    /** Was the last token a postfix operator? Then the slash after it divides, whatever `lastChar` is. */
    let lastWasPostfix = false;
    /** Inside `[...]` of a regex literal, where `/` does not close it. */
    let regexClass = false;
    function record() {
        if (ident !== '') {
            lastWord = identAfterMember ? null : ident;
            // A word is an operand unless it is one of the keywords an expression follows. A member name
            // (`obj.any`) is one too, which is why `obj.return / 2` was already division.
            lastWasOperand = identAfterMember || !REGEX_AFTER_WORD.has(ident);
            lastWasPostfix = false;
            if (ident === 'any' && identStart !== null) {
                hits.push({ line: line, column: identStart + 1, text: (lines[line - 1] || '').trim() });
            }
        }
        ident = '';
        identStart = null;
        identAfterMember = false;
    }
    function regexAllowed() {
        if (lastWasPostfix)
            return false;
        if (lastChar === null)
            return true;
        if (REGEX_AFTER_PUNCT.has(lastChar))
            return true;
        return lastWord !== null && REGEX_AFTER_WORD.has(lastWord);
    }
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        const next = source[i + 1];
        if (ch === '\n') {
            record();
            line++;
            column = 0;
            // None of these may span a newline. Ending them here is what stops a typo from hiding every
            // `any` below it; a template literal may span one, so it is left open.
            if (state === 'line-comment' || state === 'single' || state === 'double' || state === 'regex') {
                state = 'code';
                regexClass = false;
                lastChar = 'x';
            }
            continue;
        }
        column++;
        if (state === 'line-comment')
            continue;
        if (state === 'block-comment') {
            if (ch === '*' && next === '/') {
                state = 'code';
                i++;
                column++;
            }
            continue;
        }
        if (state === 'single' || state === 'double') {
            if (ch === BACKSLASH) {
                i++;
                column++;
                continue;
            }
            if ((state === 'single' && ch === "'") || (state === 'double' && ch === '"')) {
                state = 'code';
                lastChar = 'x';
                lastWasOperand = true;
                lastWasPostfix = false;
            }
            continue;
        }
        if (state === 'regex') {
            if (ch === BACKSLASH) {
                i++;
                column++;
                continue;
            }
            if (ch === '[') {
                regexClass = true;
                continue;
            }
            if (ch === ']' && regexClass) {
                regexClass = false;
                continue;
            }
            if (ch === '/' && !regexClass) {
                state = 'code';
                lastChar = 'x';
                lastWasOperand = true;
                lastWasPostfix = false;
                // The flags are part of the literal: they are not an identifier beside a division.
                while (i + 1 < source.length && /[A-Za-z]/.test(source[i + 1])) {
                    i++;
                    column++;
                }
            }
            continue;
        }
        if (state === 'template') {
            if (ch === BACKSLASH) {
                i++;
                column++;
                continue;
            }
            if (ch === '`') {
                state = 'code';
                lastChar = 'x';
                lastWasOperand = true;
                lastWasPostfix = false;
                continue;
            }
            if (ch === '$' && next === '{') {
                inTemplateExpr.push(braceDepth);
                braceDepth = 0;
                state = 'code';
                i++;
                column++;
            }
            continue;
        }
        // state === 'code'
        if (ch === '/' && next === '/') {
            record();
            state = 'line-comment';
            i++;
            column++;
            continue;
        }
        if (ch === '/' && next === '*') {
            record();
            state = 'block-comment';
            i++;
            column++;
            continue;
        }
        if (ch === '/' && regexAllowed()) {
            record();
            state = 'regex';
            regexClass = false;
            continue;
        }
        if (ch === "'") {
            record();
            state = 'single';
            lastChar = 'x';
            continue;
        }
        if (ch === '"') {
            record();
            state = 'double';
            lastChar = 'x';
            continue;
        }
        if (ch === '`') {
            record();
            state = 'template';
            lastChar = 'x';
            continue;
        }
        if (ch === '{') {
            record();
            braceDepth++;
            lastChar = ch;
            lastWasOperand = false;
            lastWasPostfix = false;
            continue;
        }
        if (ch === '}') {
            record();
            // A block closes a statement, not an expression, so a pattern may begin here - the choice the
            // pattern set above already makes. A closing brace is never an operand for the division rule.
            lastWasOperand = false;
            lastWasPostfix = false;
            if (braceDepth === 0 && inTemplateExpr.length) {
                const depth = inTemplateExpr.pop();
                braceDepth = depth === undefined ? 0 : depth;
                state = 'template';
            }
            else if (braceDepth > 0) {
                braceDepth--;
            }
            lastChar = ch;
            continue;
        }
        if (ch === '!') {
            record();
            // `value!` is TypeScript's non-null assertion and it ends an expression; `!value` begins one.
            // Whether an operand came just before is the only way to tell them apart without a parser.
            lastWasPostfix = lastWasOperand;
            lastWasOperand = false;
            lastChar = ch;
            continue;
        }
        if (ch === '+' || ch === '-') {
            record();
            // `n++` and `n--` are postfix after an operand - the expression still ends there - while a
            // single `+` or `-` is the binary or the unary operator and begins one.
            if (next === ch && lastWasOperand) {
                lastWasPostfix = true;
                lastChar = ch;
                i++;
                column++;
                continue;
            }
            lastWasPostfix = false;
            lastWasOperand = false;
            lastChar = ch;
            continue;
        }
        if (IDENT.test(ch)) {
            if (identStart === null) {
                identStart = column - 1;
                identAfterMember = lastChar === '.';
            }
            ident += ch;
            lastChar = ch;
            continue;
        }
        record();
        if (ch !== ' ' && ch !== '\t' && ch !== '\r') {
            lastChar = ch;
            // `)` and `]` complete an expression, so the slash after either divides; any other punctuation
            // here begins an expression or separates tokens, and cannot be a postfix operator.
            lastWasOperand = ch === ')' || ch === ']';
            lastWasPostfix = false;
        }
    }
    record();
    return hits;
}
function main(argv) {
    const list = argv.indexOf('--list') !== -1;
    const files = walk(ROOT, []).sort();
    if (list)
        for (const file of files)
            console.log('  ' + path.relative(ROOT, file).split(path.sep).join('/'));
    let bad = 0;
    let total = 0;
    for (const file of files) {
        const relative = path.relative(ROOT, file).split(path.sep).join('/');
        const hits = findAny(fs.readFileSync(file, 'utf8'));
        if (!hits.length)
            continue;
        bad++;
        for (const hit of hits) {
            total++;
            console.log(relative + ':' + hit.line + ':' + hit.column + '  ' + JSON.stringify(hit.text));
        }
    }
    if (!bad) {
        console.log('No `any` in ' + files.length + ' TypeScript file(s).');
        return 0;
    }
    console.log('\n' + total + ' use(s) of `any` in ' + bad + ' file(s). Use `unknown` and narrow it, or name the real type.');
    return 1;
}
if (require.main === module)
    process.exit(main(process.argv.slice(2)));
