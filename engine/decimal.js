"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.decimalLiteral = decimalLiteral;
exports.describeJson = describeJson;
exports.assertPrecision = assertPrecision;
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
 *
 * The module also carries the two helpers a *refusal* needs to read a figure the same way every time:
 * `assertPrecision`, the decimal-place count `demand.dedupe` and `kml.classify` both key on, and
 * `describeJson`, the quote a refusal writes. A refusal is a second reading of the caller's figure,
 * and it drifted exactly like the first one did - `assertPrecision` lived in `demand` alone until
 * `kml.classify` was found handing the same option to `toFixed` unguarded (gh#1133).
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
/**
 * A value as the JSON a refusal can quote, never `[object Object]`.
 *
 * A refusal that quotes what it refused is only useful if the quote is the caller's value. `NaN`
 * and `Infinity` have no JSON spelling (`JSON.stringify(NaN)` is the string `null`), so a refusal
 * that ran them through it answered "got null" for a figure the caller plainly sent - the same
 * species of wrong name as a `RangeError` about `toFixed`. They are printed as what they are.
 */
function describeJson(value) {
    if (typeof value === 'number' && !isFinite(value))
        return String(value);
    try {
        const text = JSON.stringify(value);
        return text === undefined ? String(value) : text;
    }
    catch (err) {
        return String(value);
    }
}
/**
 * The decimal places a coordinate key is written to - refused by name when the caller named one
 * `toFixed` cannot write.
 *
 * A point's identity in `demand.dedupe` is `coordinateKey` and in `kml.classify` is `keyOf` /
 * `routeKey`, and every one of them writes the latitude and the longitude with `toFixed(p)`.
 * `precision` reached `toFixed` exactly as the caller wrote it, so one option was read two ways in
 * one engine: measured on main, `dedupe(points, -1)` and `classify(parsed, { precision: -1 })` threw
 * `RangeError: toFixed() digits argument must be between 0 and 100` - a refusal that names a
 * language function rather than the option the caller sent - while `1.5` and `'6'` were coerced to
 * 1 and 6 places, a dedupe radius nobody asked for, and `NaN` to 0 places, which folded two houses
 * 400 m apart into one point, one ONT and one drop (gh#827, then gh#1133 for `kml`).
 *
 * The range is `toFixed`'s own, because the key is the only thing `precision` decides: a whole
 * number of decimal places from none to a hundred. The default (6, about 0.11 m) is unchanged, and
 * `undefined` is "no option" on both paths. One definition, so the two importers cannot drift apart.
 */
function assertPrecision(value) {
    if (value === undefined)
        return;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) {
        throw new TypeError('precision must be a whole number of decimal places between 0 and 100 - a ' +
            'point\'s identity is its coordinate written with toFixed(precision), so a precision the key ' +
            'cannot be written at is refused rather than run - got ' + describeJson(value));
    }
}
