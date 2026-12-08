"use strict";
(function (root, factory) {
    const api = factory();
    if (typeof module !== 'undefined' && module.exports)
        module.exports = api;
    else if (root)
        root.GFSignal = api;
})(typeof self !== 'undefined' ? self : undefined, function () {
    'use strict';
    /** The heading of one direction: the engine's own words for it, never a constant of ours. */
    function title(result) {
        return (result.direction === 'up' ? 'Upstream' : 'Downstream') + ' · ' + result.wavelength + ' nm';
    }
    /**
     * The figures one direction's verdict was made from, as `[label, value]` pairs.
     *
     * The class row is a PON row. An active pair is budgeted by `budget.pointToPoint`, which carries no
     * `pon` and no `oltClass` - its budget is the optic pair's, not an ODN class - and asking it for
     * one printed `ODN loss 0.35 dB of 9.8 dB undefined undefined` on every head-end plant.
     */
    function rows(result) {
        const out = [
            ['Rx power', result.rxPowerDbm + ' dBm'],
            ['Sensitivity', result.sensitivityDbm + ' dBm (overload ' + result.overloadDbm + ')'],
            ['Headroom', result.headroomDb + ' dB (margin ' + result.marginDb + ')']
        ];
        out.push(['ODN loss', result.pon
                ? result.odnLossDb + ' dB of ' + result.budgetDb + ' dB ' + result.pon + ' ' + result.oltClass
                : result.odnLossDb + ' dB of ' + result.budgetDb + ' dB']);
        out.push(['Class headroom', result.classHeadroomDb + ' dB']);
        out.push(['Cascade', '1:' + result.cascadeRatio]);
        return out;
    }
    /**
     * The notes under one direction card: why a `marginal` verdict is marginal, and every warning.
     *
     * `reasons` is deliberately not read here: it is the `fail` list and the card already prints it.
     * A `marginal` verdict carries `reasons: []` by definition, so before this the band verdict had a
     * sentence in the payload and none on screen - the engine's `marginalReason` never reached the
     * page (gh#790). A null or absent sentence stays absent: the card does not invent one.
     */
    function footnotes(result) {
        const out = [];
        if (result.verdict === 'marginal' &&
            typeof result.marginalReason === 'string' && result.marginalReason) {
            out.push({ kind: 'marginal', text: result.marginalReason });
        }
        for (const warning of result.warnings || [])
            out.push({ kind: 'warning', text: warning });
        return out;
    }
    /**
     * Join the two passes onto the downstream rows.
     *
     * The downstream pass is the row list: it is the set of ONTs, in the plant's order. An upstream
     * row is matched by ONT id and rides on its card.
     *
     * - An ONT that cannot be budgeted at all carries `error` downstream, and that is a fault in the
     *   path, not in one direction: the upstream pass fails on the same path. `up` and `upError` stay
     *   null so the card says it once.
     * - An upstream pass that returned nothing (`upRows` null, or a shorter list) leaves `up` null on
     *   the cards it did not answer, rather than inventing a verdict for them.
     */
    function merge(downRows, upRows) {
        const upstream = new Map();
        for (const row of upRows || [])
            upstream.set(String(row.ont), row);
        return (downRows || []).map(function (row) {
            const other = upstream.get(String(row.ont)) || null;
            const broken = !!row.error;
            return {
                ont: row.ont,
                name: row.name === undefined ? null : row.name,
                error: row.error || null,
                down: broken ? null : (row.result || null),
                up: broken || !other || !other.result ? null : other.result,
                upError: broken || !other || !other.error ? null : other.error
            };
        });
    }
    return { title: title, rows: rows, footnotes: footnotes, merge: merge };
});
