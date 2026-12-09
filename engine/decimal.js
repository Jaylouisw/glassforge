"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decimalLiteral = decimalLiteral;
/**
 * A figure has to be the decimal literal the caller wrote, not whatever `Number()` makes of it.
 *
 * `Number()` reads three syntaxes a planner never writes: `Number('0x33')` is 51, `Number('0o17')`
 * is 15 and `Number('0b110011')` is 51. Converting before testing the text turned a CSV cell that
 * is not a coordinate into a plausible Dutch latitude, inside every range check (gh#759), a KML
 * tuple into a point in the North Sea (gh#848), and a split ratio into whichever integer the
 * spelling happened to encode (gh#840) - three readers, one leniency, and each was fixed only when
 * a test pointed at it.
 *
 * The grammar is the one a spreadsheet writes - sign, digits, optional fraction, optional exponent
 * - and nothing else. `8`, `8.0`, `1e1` and `+0.10` read; `0x10` does not.
 */
const DECIMAL_LITERAL = /^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)([eE][+-]?[0-9]+)?$/;
/**
 * The number `text` spells as a decimal literal, or null when it is not one.
 *
 * Surrounding whitespace is not part of the figure (`' 8 '` is 8), because a cell or a query
 * parameter arrives trimmed by nothing in particular. `1e400` is a decimal literal that overflows a
 * double and answers null, not `Infinity`: a figure too large for the model is not a figure.
 */
function decimalLiteral(text) {
    const trimmed = text.trim();
    if (!DECIMAL_LITERAL.test(trimmed))
        return null;
    const n = Number(trimmed);
    return isFinite(n) ? n : null;
}
