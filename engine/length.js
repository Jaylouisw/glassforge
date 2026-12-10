'use strict';
/**
 * How much cable to buy.
 *
 * The number that goes on the purchase order is never the number the map measures. A route drawn
 * over a street is the *straight* length between bends; the cable that gets pulled has to climb
 * poles, follow a duct's actual path, and be long enough to reach a splice tray and back out again.
 * The allowances here are the ones an FTTH planner applies, each one named and separable:
 *
 *   design length = route + overlength% + splice reserves + closure reserves + drops
 *
 * and then the purchase is rounded up to whole drums, because cable is sold by the drum.
 *
 * Every term is reported as its own line. A BOM whose total is 248 m and whose justification is
 * "trust me" is exactly the number a site engineer will over-order against.
 */

const geo = require('./geo');
const network = require('./network');
const designFields = require('./design-fields');

const DEFAULTS = {
  overlengthPct: 3,
  spliceReserveM: 30,
  closureReserveM: 20,
  drumM: 2000
};

/**
 * The nine options a cable calculation reads - and a near miss of one is refused by name.
 *
 * The answer here is a purchase order, so a key the calculation does not read is the worst kind of
 * typo: it removes a term without removing a number from the order. Measured on this engine before
 * the guard, on `routeM: 1000`:
 *
 *   `{"overlengthpct": 10}`  answered `designM` 1030, the 3% default - 70 m of the overlength the
 *                            caller named, missing from the order;
 *   `{"drumm": 500}`         priced the 2000 m drum, so 2000 m were bought where 3 x 500 m was asked,
 *                            and the line read "Purchase (1 x 2000 m drum)";
 *   `{"closure": 2}`         (singular) dropped both 20 m closure reserves, 40 m short.
 *
 * The budget endpoints have refused a near-miss field by name since #137 and #192; this is the same
 * narrow rule - case, singular/plural, a prefix, one letter or a unit slip - at the one endpoint whose
 * answer is money. A key that is not near a field it reads (`name`, `notes`, `network`) is still
 * ignored, so a caller's own bookkeeping passes through.
 */
const OPTION_FIELDS = ['routeM', 'overlengthPct', 'splices', 'spliceReserveM', 'closures',
  'closureReserveM', 'dropReserveM', 'drumM', 'minimumPurchaseM'];

/**
 * The drawn-route form's own key, named to the near-miss guard beside the options it prices.
 *
 * `points` is a field this module reads - `cableToBuyForRoute` measures it and hands `routeM` in - but
 * it was not on the list the guard compared against, so a key one character from it was not a near
 * miss of anything. Measured on `main` at 91b0b92 through `POST /api/design/length`:
 *
 *   {"point":[{"lat":1,"lon":2},{"lat":1.001,"lon":2}]}   -> 400 `routeM is required` - a field the
 *                                                            caller believes they sent, named while
 *                                                            the array they did send is not mentioned
 *   {"routeM":1000,"point":[...]}                          -> 200 `designM` 1030, the 1,000 m route
 *                                                            priced and the drawn route dropped
 *
 * The second is the one that costs a purchase order: the caller's own points left the calculation
 * without leaving a line, and the answer still read complete. `link.js` keeps `splitters` on its
 * option list for exactly this reason - a singular `splitter` has to be a near miss of it to be
 * refused by name - and this is the same reading at the module that measures a route.
 *
 * It is not appended to `OPTION_FIELDS` itself: the refusal's "Fields it reads:" tail is the nine
 * priced options first, and the route form's key follows them, because it is a list of points to
 * measure rather than an option that changes what is bought.
 */
const ROUTE_FORM_FIELDS = ['points'];

/**
 * The five options `billOfMaterials` reads for itself - and the wording its refusal uses.
 *
 * Same rule, one layer up. The BOM used to hand these five to `cableToBuy` in a fresh object with
 * every key spelled correctly, so the guard there could never see the caller's typo: measured on
 * `main` at c3ebcc3, one 1000 m span of g652d-loose-12 with two splices answered `designM` 1090 (the
 * 3% default) for `{"overlengthpct": 10}`, bought 2000 m for `{"minimumPurchase": 5000}`, and
 * dropped both 30 m reserves for `{"spliceReserves": 5}`. `drumM` is accepted although a cable that
 * states its own drum wins (`cable.drumM || o.drumM`): it is the fallback for a cable that states
 * none, which is a live path, not an option the BOM ignores.
 *
 * A single adjacent transposition (`{"overlenghtPct": 10}`) is refused by the same matcher: a swap
 * is one keystroke, so it is one edit, and the BOM does not buy the 3% default instead.
 */
const BOM_OPTION_FIELDS = ['overlengthPct', 'spliceReserveM', 'closureReserveM', 'drumM',
  'minimumPurchaseM'];

const PURCHASE_NEAR_MISS = {
  noun: 'option',
  consequence: 'A term the calculation ignores buys cable without the metres it names, so a near ' +
    'miss is refused rather than skipped.'
};

function isNum(v) { return typeof v === 'number' && isFinite(v); }
function round(n, places) {
  const f = Math.pow(10, places === undefined ? 1 : places);
  const scaled = n * f;
  // `1e308 * 100` is Infinity, and scaling is the only thing a length with no fractional metres can
  // lose itself to: every figure here arrived finite, so a finite figure is returned as it is rather
  // than as a number `JSON.stringify` writes as null. Measured on main at b77f289: a 1e308 m route
  // answered `routeM: null, designM: null, drums: null, purchaseM: null` - a purchase order with no
  // numbers on it - because the four-decimal round overflowed before the first term was added.
  if (!isFinite(scaled)) return n;
  return Math.round(scaled) / f;
}

/**
 * Why a measured length is not a length, in the words the caller needs.
 *
 * Two answers both round to 0.00 m and are different mistakes: a route whose points are all in one
 * place was not drawn across the ground, and a route a few millimetres long was drawn but cannot be
 * quoted at the 2 dp this calculation rounds to. Below a tenth of a millimetre even the printed
 * figure reads zero, so the sentence says the length is under the floor rather than claiming it
 * measured 0 m.
 */
function unmeasuredWhy(measuredM) {
  if (measuredM === 0) return 'every point is in the same place';
  const shown = round(measuredM, 4);
  return shown > 0
    ? 'it measures ' + shown + ' m, which rounds to 0.00 m'
    : 'it measures under 0.0001 m, which rounds to 0.00 m';
}

function nonNegative(value, field, fallback) {
  if (value === undefined || value === null) return fallback;
  // The value is rendered as the JSON that carried it, the way a span field is (`network.showValue`):
  // `got 3` for the text "3" describes the number 3, which the option accepts, so the quotes - the
  // caller's actual fault - are invisible. `engine/project.js` and `engine/network.js` have rendered
  // this rule that way since gh#438; a second reading of one rule is how a value changes shape
  // between the edit that writes it and the bill of materials that prices it.
  if (!isNum(value) || value < 0) {
    throw new TypeError(field + ' must be a non-negative number, got ' + network.showValue(value));
  }
  return value;
}

/**
 * The purchase, in whole drums.
 *
 * Cable is sold by the drum, so a purchase is always a whole number of them - which means a supplier
 * minimum, stated in metres, is a floor that has to be *lifted* to the next whole drum rather than
 * taken literally. Taking it literally produced a line reading "Purchase (1 x 2000 m drum)" with a
 * total of 5000 m: a label and a number that disagree on what goes on the order, which is the one
 * thing a BOM line cannot do.
 *
 * `drumM: 0` means the cable is bought by the metre (a cut reel), so there is no drum to round and the
 * floor is the plain maximum. Both `cableToBuy` and `billOfMaterials` call this: the second used to do
 * its own rounding and never read the minimum at all, quoting a purchase below a supplier's floor.
 */
function purchaseOf(designM, drumM, minimumPurchaseM) {
  if (!(drumM > 0)) {
    const purchaseM = round(Math.max(designM, minimumPurchaseM), 2);
    return { drums: 0, purchaseM: purchaseM, spareM: round(purchaseM - designM, 2) };
  }
  let drums = Math.ceil(designM / drumM);
  if (drums * drumM < minimumPurchaseM) drums = Math.ceil(minimumPurchaseM / drumM);
  const purchaseM = round(drums * drumM, 2);
  // A drum is bought whole, so the count is a number the order prints. A subnormal drum divides the
  // design length into a count no double holds, and `ceil(Infinity)` is Infinity: the line read
  // "Purchase (Infinity x 1e-320 m drum)" and every metre of the answer was null in JSON. A purchase
  // that cannot be expressed is refused by the figure that cannot be expressed - never quoted as null,
  // which reads as "nothing to buy" on the one number this function exists to produce.
  if (!isFinite(drums) || !isFinite(purchaseM)) {
    throw new TypeError('a purchase of ' + designM + ' m at a ' + drumM + ' m drum is beyond what this ' +
      'calculation can price: the drum count overflows to Infinity, and a purchase order cannot carry a ' +
      'number it cannot print. A purchase that cannot be expressed is refused, not quoted as null');
  }
  return { drums: drums, purchaseM: purchaseM, spareM: round(purchaseM - designM, 2) };
}

/**
 * The keys a cable calculation *answers* under, which are not options it reads.
 *
 * A response is meant to be a valid input - `spliceReserveM` is echoed as a rate for exactly that
 * reason - but the near-miss guard read every key against the nine options, and `drums` is one edit
 * from `drumM`, so the calculation refused its own figure (gh#313):
 *
 *   cableToBuy(cableToBuy({ routeM: 1000 }))
 *   TypeError: the cable calculation does not read the option "drums" - did you mean "drumM"?
 *
 * and `/api/design/length`, which hands the body straight in, answered `400` to a client re-posting
 * an answer it had just been sent. Two rules, both needed: an answer key is skipped by the near-miss
 * search (a typo is a name the calculation never answers under), and it is not read as an option
 * either (accepting `drums: 5` silently would be the drop the guard exists to prevent). So a re-sent
 * answer is accepted when its figures agree with what the input prices, and refused by name -
 * carrying both numbers - when they do not, which is what a stale answer beside a changed
 * `overlengthPct` needs to hear.
 */
const ANSWER_FIELDS = ['overlengthM', 'spliceReserveTotalM', 'closureReserveTotalM', 'designM', 'drums',
  'purchaseM', 'spareM', 'lines'];
const ANSWER_UNITS = {
  overlengthM: 'm', spliceReserveTotalM: 'm', closureReserveTotalM: 'm', designM: 'm',
  drums: 'drum', purchaseM: 'm', spareM: 'm'
};

/** A body without its answer keys, for the near-miss guard: `Fields it reads:` stays the options. */
function optionView(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return o;
  const view = {};
  Object.keys(o).forEach(function (key) {
    if (ANSWER_FIELDS.indexOf(key) === -1) view[key] = o[key];
  });
  return view;
}

/** A figure as a refusal prints it, in the unit that key is counted in. */
function answerFigure(value, field) {
  if (field === 'lines') {
    return Array.isArray(value) ? value.length + '-line plan' : 'a plan that is not a list';
  }
  const unit = ANSWER_UNITS[field] || '';
  const shown = typeof value === 'number' && isFinite(value) ? String(value) : JSON.stringify(value);
  if (unit === 'drum') return shown + (value === 1 ? ' drum' : ' drums');
  return unit ? shown + ' ' + unit : shown;
}

/**
 * Refuse a re-sent answer whose figures disagree with the input it arrived beside.
 *
 * Exact equality is the test: the answer is rounded to the places it reports, so a body copied from
 * a response carries its figures exactly. A number that merely rounds to the same figure is a
 * different request - `overlengthM: 30.4` beside a 3% overlength prices 30 - and it is refused by
 * both figures rather than silently spending the one the caller typed.
 */
function assertAnswerEcho(o, answer) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return;
  Object.keys(o).forEach(function (key) {
    if (ANSWER_FIELDS.indexOf(key) === -1) return;
    const sent = o[key];
    const priced = answer[key];
    const same = typeof sent === 'number' && typeof priced === 'number'
      ? sent === priced
      : JSON.stringify(sent) === JSON.stringify(priced);
    if (same) return;
    throw new TypeError('an answer is not an option: the cable calculation prices ' +
      answerFigure(priced, key) + ' here, and the request carried ' + answerFigure(sent, key) +
      ' under "' + key + '". A re-sent answer is accepted only where its figures agree with the ' +
      'input, so drop "' + key + '" and let the calculation price it');
  });
}

/**
 * Itemised cable requirement.
 *
 * opts:
 *   routeM              measured route length (required)
 *   overlengthPct       slack for terrain and pulling        (default 3%)
 *   splices             splice count                         (reserve per splice, default 30 m)
 *   spliceReserveM      reserve per splice                   (default 30)
 *   closures            closure/box count                    (default 0)
 *   closureReserveM     reserve per closure                  (default 20)
 *   dropReserveM        explicit additional reserve          (default 0)
 *   drumM               drum length                          (default 2000)
 *   minimumPurchaseM    floor, e.g. a supplier's minimum     (default 0)
 */
function cableToBuy(opts) {
  const o = opts || {};
  // Before the route is read, because a typo is the cause and "routeM is required" would be the
  // symptom: a caller who sent `routeKM` has a route, just not in a unit this reads.
  designFields.assertKnownFields(optionView(o), OPTION_FIELDS.concat(ROUTE_FORM_FIELDS),
    'the cable calculation', PURCHASE_NEAR_MISS);
  // An absent field is named as required, and a field that was sent is named with the value that
  // arrived: `routeM: "300"` is a route in metres sent as text, not a missing route. One sentence
  // for both shapes ("routeM is required and must be a non-negative number") told the caller to add
  // a field they had already sent, and left them no way to see that the quotes were the fault.
  if (o.routeM === undefined) {
    throw new TypeError('routeM is required - the measured route in metres, which the bill of materials prices');
  }
  if (!isNum(o.routeM) || o.routeM < 0) {
    throw new TypeError('routeM must be a non-negative number of metres, got ' + network.showValue(o.routeM));
  }
  // gh#164. `routeM: 0` is a figure the caller measured - 0 m of route is 0 m of cable, and reserves
  // are priced against it - but a *positive* route that rounds to 0.00 m is a route this answer
  // cannot express. Measured on 19269af: `cableToBuy({ routeM: 0.004 })` answered `drums: 0` with a
  // line reading "Purchase (0 x 2000 m drum)", the same purchase order for nothing gh#151 refused on
  // the drawn-route form. The two doors left open were this one and the BOM's, and both are shut
  // here and in `billOfMaterials` with the sentence the drawn form already used.
  if (o.routeM > 0 && round(o.routeM, 2) <= 0) {
    const shown = round(o.routeM, 4);
    throw new TypeError('routeM ' + (shown > 0 ? shown + ' m' : 'is under 0.0001 m and') +
      ' rounds to 0.00 m. A route that cannot be measured is not a purchase of 0 m: a sub-centimetre ' +
      'route is a unit slip (metres sent as kilometres) or a route that was never drawn, so measure it again');
  }

  const overlengthPct = nonNegative(o.overlengthPct, 'overlengthPct', DEFAULTS.overlengthPct);
  const spliceReserveM = nonNegative(o.spliceReserveM, 'spliceReserveM', DEFAULTS.spliceReserveM);
  const closureReserveM = nonNegative(o.closureReserveM, 'closureReserveM', DEFAULTS.closureReserveM);
  const drumM = nonNegative(o.drumM, 'drumM', DEFAULTS.drumM);
  const minimumPurchaseM = nonNegative(o.minimumPurchaseM, 'minimumPurchaseM', 0);

  let splices = 0;
  if (Array.isArray(o.splices)) splices = o.splices.length;
  else if (isNum(o.splices)) {
    if (!Number.isInteger(o.splices) || o.splices < 0) {
      throw new TypeError('splices must be a non-negative integer or an array, got ' + network.showValue(o.splices));
    }
    splices = o.splices;
  } else if (o.splices !== undefined) {
    throw new TypeError('splices must be a number or an array, got ' + network.showValue(o.splices));
  }

  let closures = 0;
  if (Array.isArray(o.closures)) closures = o.closures.length;
  else if (isNum(o.closures)) {
    if (!Number.isInteger(o.closures) || o.closures < 0) {
      throw new TypeError('closures must be a non-negative integer or an array, got ' + network.showValue(o.closures));
    }
    closures = o.closures;
  } else if (o.closures !== undefined) {
    throw new TypeError('closures must be a number or an array, got ' + network.showValue(o.closures));
  }

  const dropReserveM = nonNegative(o.dropReserveM, 'dropReserveM', 0);

  const routeM = round(o.routeM, 2);
  const overlengthM = round(routeM * (overlengthPct / 100), 2);
  const spliceReserveTotalM = round(splices * spliceReserveM, 2);
  const closureReserveTotalM = round(closures * closureReserveM, 2);
  const designM = round(routeM + overlengthM + spliceReserveTotalM + closureReserveTotalM + dropReserveM, 2);
  // The sum of finite terms can still leave the range a double holds - a route at an overlength
  // percentage that is itself enormous, for instance - and every figure below is read off it. Refused
  // here, naming the two figures that produced it, so the answer is never a design length of null.
  if (!isFinite(designM)) {
    throw new TypeError('the design length is beyond what this calculation can price: ' + routeM +
      ' m of route at ' + overlengthPct + '% overlength plus the reserves overflows to Infinity. A ' +
      'length the calculation cannot represent is refused, not quoted as null metres');
  }

  const purchase = purchaseOf(designM, drumM, minimumPurchaseM);
  const drums = purchase.drums;
  const purchaseM = purchase.purchaseM;
  const spareM = purchase.spareM;

  const lines = [
    { label: 'Route (measured on the map)', m: routeM },
    { label: 'Overlength ' + overlengthPct + '%', m: overlengthM },
    { label: 'Splice reserve (' + splices + ' x ' + spliceReserveM + ' m)', m: spliceReserveTotalM },
    { label: 'Closure reserve (' + closures + ' x ' + closureReserveM + ' m)', m: closureReserveTotalM }
  ];
  if (dropReserveM > 0) lines.push({ label: 'Additional reserve', m: round(dropReserveM, 2) });
  lines.push({ label: 'Design length', m: designM, total: true });
  // The purchase is a line for every cable, drummed or not: this list is what explains `purchaseM`,
  // and a cut reel used to leave it out - a 100 m route with a 500 m supplier minimum answered
  // `purchaseM: 500` beside a plan that stopped at 103 m, with the 397 m of spare unnamed (gh#340).
  // `purchaseOf` applies the minimum to a cut reel too, so the line has to say what was bought and
  // why it is more than the design.
  if (drumM > 0) {
    lines.push({ label: 'Purchase (' + drums + ' x ' + drumM + ' m drum)', m: purchaseM, total: true });
  } else {
    lines.push({
      label: minimumPurchaseM > designM
        ? 'Purchase (cut reel, ' + minimumPurchaseM + ' m supplier minimum)'
        : 'Purchase (cut reel)',
      m: purchaseM,
      total: true
    });
  }
  lines.push({ label: 'Spare on site', m: spareM });

  const answer = {
    routeM: routeM,
    overlengthPct: overlengthPct,
    overlengthM: overlengthM,
    splices: splices,
    // The rate, not the total. These two keys are what the caller sets (`spliceReserveM: 30` means
    // 30 m per splice), so the answer has to echo the same quantity under the same name or the
    // response cannot be fed back: it used to return 2 x 30 = 60 under `spliceReserveM`, and
    // re-sending that answer doubled the reserve (designM 1150 -> 1330 on a 1 km route). The totals
    // carry their own names, the way `overlengthPct` (rate) and `overlengthM` (total) already did.
    spliceReserveM: spliceReserveM,
    spliceReserveTotalM: spliceReserveTotalM,
    closures: closures,
    closureReserveM: closureReserveM,
    closureReserveTotalM: closureReserveTotalM,
    dropReserveM: round(dropReserveM, 2),
    minimumPurchaseM: minimumPurchaseM,
    designM: designM,
    drumM: drumM,
    drums: drums,
    purchaseM: purchaseM,
    spareM: spareM,
    lines: lines
  };
  assertAnswerEcho(o, answer);
  return answer;
}

/**
 * How a route point that is not `{ lat, lon }` is described in the refusal.
 *
 * An array has no `lat` or `lon` property, so a caller who wrote a real coordinate pair - KML orders
 * a coordinate `lon,lat`, and GeoJSON does the same - was told the point "is not a coordinate", a
 * sentence about the reader's lookup rather than about the value that arrived. `engine/street.js`
 * already answers the same mistake by naming the array and the shape a point has
 * (`a 2-value array - a point is { lat, lon }, not [lon, lat]`); one engine must not describe a route
 * point two ways depending on which reader looked at it.
 *
 * The pair is named, never reordered: `[51.5, -0.1]` reads as a valid coordinate in either axis
 * order, so a guessed swap printed as a fact would be right half the time.
 *
 * A point that has two numeric fields and is still not a coordinate has one thing left wrong - the
 * range - so the sentence names it instead of sending the caller to look for a typo in a field name
 * that is spelled correctly. `showValue` renders `"51.5"` and `51.5` differently, which is the
 * difference between a form post and a script, and is the whole point of quoting the value.
 */
function pointShape(p) {
  if (Array.isArray(p)) {
    return (p.length ? 'a ' + p.length + '-value array' : 'an empty array') +
      ' (a route point is { lat, lon }, not [lon, lat])';
  }
  if (p !== null && typeof p === 'object') {
    const lat = p.lat;
    const lon = p.lon;
    const shown = 'lat ' + network.showValue(lat) + ', lon ' + network.showValue(lon);
    const numeric = typeof lat === 'number' && isFinite(lat) &&
      typeof lon === 'number' && isFinite(lon);
    return numeric
      ? shown + ' - which is off the globe: a latitude is within 90 deg and a longitude within 180'
      : shown;
  }
  return p === null ? 'null' : 'a ' + typeof p;
}

/**
 * Same calculation, starting from a freshly drawn route on a map.
 *
 * A route is measured *between* coordinates, so a route that cannot be measured is not a short route
 * - and it is certainly not a purchase of zero metres. `pathLengthM` answers 0 for fewer than two
 * points on purpose (it is geometry, and a single point has no length); through this function that 0
 * became a BOM the caller could spend: `POST /api/design/length {"points":[]}` answered 200 with
 * `routeM: 0, drums: 0, purchaseM: 0`, and a route of one point did the same. `billOfMaterials`
 * already refuses a span with no measured length for this reason; this is the same refusal on the
 * drawn-route form, naming what a route needs.
 *
 * A route that has the points but measures nothing - every tap on the same spot - is the same answer
 * one step further in: measured on 03a7f81, `{"points":[{"lat":52,"lon":4},{"lat":52,"lon":4}]}`
 * answered 200 with `routeM: 0, drums: 0, purchaseM: 0`, because the count guard above only caught a
 * route too short to have points. A drawn route with no length is refused by what it measured, and a
 * route whose measured length rounds away (four millimetres) is refused by that figure rather than
 * priced as 0.00 m, for the same reason `billOfMaterials` refuses a span with no measured length.
 *
 * A point the route cannot place is refused by its index. `distanceM` checks both ends of a segment
 * and says "distanceM needs two { lat, lon } coordinates", which names an internal function, no
 * position and no file - on an imported 40-point route that is a hunt. The empty cell is the classic
 * one: `Number('')` is 0, so `{"lat":"","lon":""}` reads as a coordinate unless it is tested as a
 * raw value, and at lat 0, lon 0 it would measure a route across the Gulf of Guinea. The sentence
 * names the shape that arrived (`pointShape`): a `[lon, lat]` tuple is not silently reordered, and a
 * numeric lat outside +/-90 is named as off the globe rather than as "not a coordinate".
 */
function cableToBuyForRoute(points, opts) {
  if (!Array.isArray(points)) {
    // The value that arrived, because the route it was meant to be is the thing to fix: a client
    // that stringified its array, or a caller who pasted "51.5,-0.1;51.6,-0.1", was answered
    // `points must be an array` with no sight of the string they sent, and at the endpoint this
    // case used to be refused by the other form ("routeM is required") - a field they never meant
    // to send. `null` is "no points", which the caller reads as the `routeM` form, so it is not
    // this refusal.
    const shown = JSON.stringify(points);
    throw new TypeError('points must be an array of { lat, lon } points, and this request carries ' +
      (shown === undefined ? 'undefined' : shown) +
      ' - the route form measures a list of points; send routeM directly for a length you already have');
  }
  if (points.length < 2) {
    throw new TypeError('a route needs at least two { lat, lon } points to measure - got ' + points.length +
      '. A route with no measurable length is not a purchase of 0 m: draw the route, or send `routeM` directly');
  }
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (geo.isCoordinate(point)) continue;
    // gh#895. `lng` is the key every map library but GeoJSON writes, and every other coordinate
    // object an API body carries already refuses it by name (a demand row, a design head-end, a link
    // site, a project node - `designFields.longitudeAliasProblem`). The shape sentence below read the
    // key this function does not look for as an axis that is absent: `{ lat: 51.5, lng: -0.1 }`
    // answered "lon undefined", a longitude the body carries reported missing, and a caller greps
    // their request for that sentence and finds the key they wrote. `latitude` is the CSV header's
    // word and answers "lat undefined" the same way. Both are named here, before the shape sentence,
    // which keeps the point that really is short an axis.
    const alias = designFields.latitudeAliasProblem(point, 'route point ' + i) ||
      designFields.longitudeAliasProblem(point, 'route point ' + i);
    if (alias) {
      throw new TypeError(alias + ' Every point is measured, so a point the route cannot place is ' +
        'refused rather than skipped: skipping it would shorten the cable without shortening the plan');
    }
    throw new TypeError('route point ' + i + ' of ' + points.length +
      ' is not a { lat, lon } coordinate - got ' + pointShape(point) +
      '. Every point is measured, so a point the route cannot place is refused rather than skipped: ' +
      'skipping it would shorten the cable without shortening the plan');
  }
  const measuredM = geo.pathLengthM(points);
  // A route that measures nothing is not measured - two taps on one spot are a route the caller drew
  // and a length of 0.00 m, and the purchase that came out of it was zero drums of cable. The two
  // clauses are told apart because they are different mistakes: coincident points say the route was
  // not drawn across the ground, and a sub-centimetre route says the figure the calculation rounds
  // to is zero.
  if (round(measuredM, 2) <= 0) {
    // Printed to four places, and below that floor it says so: a route 0.011 mm long is not
    // "0 m", and a sentence whose two clauses both read zero explains nothing.
    throw new TypeError('the drawn route has no measurable length - ' + unmeasuredWhy(measuredM) +
      '. A route that cannot be measured is not a purchase of 0 m: draw it across the ground, or send `routeM` directly');
  }
  return cableToBuy(Object.assign({}, opts || {}, { routeM: measuredM }));
}

/**
 * Bill of materials for a whole plant: one cable line per span, reserves applied per span, then
 * aggregated per cable model and per drum. A span with no measured length is an error, not a zero:
 * the BOM is the number someone spends money against.
 */
/**
 * A span's count of splices or closures, charged once for every cable it pulls.
 *
 * A bundle is B cables down one route, and each cable leaves its own slack at a splice and its own
 * coil at a closure - so the reserves the BOM prices are the span's count times the bundle. The
 * value itself is read exactly as `cableToBuy` reads it: a list counts by its length, a whole count
 * is itself, and anything else is handed back unchanged so that function refuses the value that
 * actually arrived (a hand-edited `"2"` is still `got "2"`, not a silent 2). Scaling a value the BOM
 * cannot read would turn that refusal into a number - the one reading this file does not do.
 */
function perCableCount(value, bundles) {
  if (Array.isArray(value)) return value.length * bundles;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return value * bundles;
  return value;
}

function billOfMaterials(plant, registry, opts) {
  const o = opts || {};
  // Before the plant is read, because a typo is the cause and "needs a plant with spans" would be the
  // symptom: the caller who sent `minimumPurchase` has a plant, just a purchase below the floor they
  // named. Same narrow rule and same words as the cable page, since both answers are a purchase order.
  designFields.assertKnownFields(o, BOM_OPTION_FIELDS, 'the bill of materials', PURCHASE_NEAR_MISS);
  if (!plant || !Array.isArray(plant.spans)) throw new TypeError('billOfMaterials needs a plant with spans');
  // Resolved once, here, so a plant with no spans still refuses a minimum that is not a number
  // instead of quietly returning an empty BOM that never looked at it.
  const minimumPurchaseM = nonNegative(o.minimumPurchaseM, 'minimumPurchaseM', 0);
  const byModel = new Map();
  const lines = [];

  plant.spans.forEach(function (span, i) {
    // A BOM is a purchase order, so it cannot price an entry it cannot read - and it must not skip
    // it either (a skipped span is a drum nobody orders). Measured: a project file holding `null`
    // among its spans answered `500 Cannot read properties of null (reading 'cable')` out of
    // `/api/projects/:id/bom` and out of the printed plan, where the file was the caller's own.
    if (!network.isEntry(span)) {
      throw new Error('span #' + i + ' is not a span object - the bill of materials prices objects ' +
        'with an id, a cable and a length in metres');
    }
    // A span with no cable model is the field the file is missing, not a lookup for a model called
    // "null": `registry.get` refused `null` and `""` as `unknown cable model "null"`, which the
    // printed plan showed as "Cable to buy unavailable: unknown cable model \"null\"" and
    // `/api/projects/:id/bom` answered as a 500. `network.validate` already calls it
    // `span "s1" has no cable model`; the BOM says the same, so one span is not described two ways.
    if (!span.cable) {
      throw new Error('span "' + (span.id || '#' + i) + '" has no cable model');
    }
    const cable = registry.get('cable', span.cable);
    // The value that arrived, in the sentence the validator and the `/bom` scan use: a span holding
    // `"300"` is a route in metres sent as text, not a route nobody measured, and `-5` is a number
    // the caller can act on. Reporting either as "no measured length" told the caller to measure a
    // route they had already drawn (gh#517), and the two other readers of this field had already
    // stopped doing it - one field is refused one way.
    const lengthFault = network.measuredLengthProblem(span, '#' + i);
    if (lengthFault) throw new Error(lengthFault);
    const splices = span.splices === undefined ? 0 : span.splices;
    const closures = span.closures === undefined ? 0 : span.closures;
    // A span is one route, not always one cable: `bundles` is how many cables run it, set by
    // auto-design when the span's fibres do not fit the largest cable in the ladder. The purchase is
    // every cable it pulls - reading the map length once bought half the cable for a 160-fibre trunk,
    // and the design that produced the plant had already ranked it on both. Absent means one cable; a
    // count that is not a positive whole number is refused by name, never read as one or as zero.
    const bundles = span.bundles === undefined ? 1 : span.bundles;
    if (!network.isBundleCount(bundles)) {
      // The same sentence the validator gives, and the same renderer: a number is shown as a number
      // and a file holding text is shown quoted, so the BOM and `GET /api/projects/:id` describe one
      // span one way.
      throw new Error('span "' + (span.id || '#' + i) + '" has an invalid bundles count ' +
        network.showValue(span.bundles) + ' - a span runs one whole cable or more');
    }
    // gh#164. The check above refuses a span with no length at all; a span longer than 0 but shorter
    // than half a centimetre passed it and was priced at zero: on 19269af a 0.004 m span answered a
    // line reading `{ routeM: 0, designM: 0 }` and a row reading `drums: 0, purchaseM: 0`, so the
    // trace-back line disagreed with the map it is there to explain. Refused by the figure it
    // measured, the way the drawn-route form refuses one that rounds away.
    // `network.pulledRouteM` is the one place the product is taken, so this refusal and the warning
    // `network.validate` raises about the same span (gh#1071) read the same figure - the shape
    // `routeRoundsAwayM` below already has (gh#743).
    const spanRouteM = network.pulledRouteM(span);
    // Two finite figures, an unrepresentable product: 1e308 m over two cables is Infinity. It used to
    // arrive at `cableToBuy` as `routeM: Infinity`, which refused with "routeM is required and must
    // be a non-negative number" - a missing field named for a span that has one - and at
    // `/api/projects/:id/bom` that sentence was a 500 blaming the server. The span is named here,
    // where the route it produced is still in hand.
    if (!isFinite(spanRouteM)) {
      throw new Error('span "' + (span.id || '#' + i) + '" runs ' + bundles + ' cable(s) over ' +
        span.lengthM + ' m, so its route is beyond what this bill of materials can price: the product ' +
        'overflows to Infinity, and a purchase order cannot carry it');
    }
    // The threshold is `network.routeRoundsAwayM`, the predicate `network.validate` warns on, so the
    // span a saved plant is warned about and the span this purchase order refuses are one figure
    // (gh#743). The arithmetic is unchanged: `Math.round(routeM * 100) <= 0`.
    if (network.routeRoundsAwayM(spanRouteM)) {
      const shown = round(spanRouteM, 4);
      // Marked with the span it priced: `/bom` answers 400 to a span-marked refusal instead of the
      // 500 this sentence used to arrive as, for a project the API had just saved (gh#444).
      const refusal = new Error('span "' + (span.id || '#' + i) + '" measures ' +
        (shown > 0 ? shown + ' m' : 'under 0.0001 m') +
        ', which rounds to 0.00 m - a span that cannot be measured is not a purchase of 0 m: ' +
        'measure the route before building a BOM');
      refusal.spanId = span.id || '#' + i;
      throw refusal;
    }
    let calc;
    try {
      calc = cableToBuy({
        routeM: round(spanRouteM, 2),
        overlengthPct: o.overlengthPct,
        // The reserves are per cable as well. Charging them once bought the bundle's route twice and
        // the second cable's 30 m per splice and 20 m per closure never: on 1,900 m of
        // g652d-loose-12 with bundles 2, one splice and one closure the order read 3,964 m - two
        // drums with 36 m of spare - where the two cables need 2 x (1,900 x 1.03 + 30 + 20) =
        // 4,014 m, so it was a 2,000 m drum short. `dropReserveM` stays once: it is metres the caller
        // adds to the span, not a per-cable term (SPEC section 5).
        splices: perCableCount(splices, bundles),
        spliceReserveM: o.spliceReserveM,
        closures: perCableCount(closures, bundles),
        closureReserveM: o.closureReserveM,
        dropReserveM: span.dropReserveM,
        drumM: cable.drumM || o.drumM,
        minimumPurchaseM: minimumPurchaseM
      });
    } catch (err) {
      // `cableToBuy` prices one route and is never told which span it came from, and a term the span
      // states can still run the design length past what a double holds (1e308 splices at 30 m of
      // reserve each). Its sentence names the arithmetic and not the map, and `/bom` answered 500
      // for a project it had just saved (gh#444): put the span in front of the sentence and mark it,
      // so the endpoint answers 400 with the same cause. The marker is what `server/index.js` reads;
      // an error without it still escapes as a 500, because a real fault is not caller input.
      const named = new Error('span "' + (span.id || '#' + i) + '": ' + err.message);
      named.spanId = span.id || '#' + i;
      throw named;
    }
    // Metres only. A span line is here to trace the aggregate back to the map; the drum count and the
    // purchase belong to the per-model row below, because rounding each span would buy a drum per run.
    // (This line used to carry `drums`/`purchaseM`/`spareM` computed per span, so two 500 m runs of one
    // cable read as "1 drum, 2000 m bought" each while the model line correctly said one drum.)
    lines.push({
      span: span.id || '#' + i,
      from: span.from,
      to: span.to,
      cable: cable.model,
      fiberCount: cable.fiberCount,
      bundles: bundles,
      // The measured route, so the line still traces back to the map; `designM` is what is bought,
      // which covers every cable in the bundle.
      routeM: round(span.lengthM, 2),
      designM: calc.designM
    });
    // The row carries the drum the span calculation actually used (`calc.drumM`: the cable's, then
    // the caller's, then the 2000 m default), never a re-derived `cable.drumM || o.drumM || 0`:
    // that turned "no drum stated anywhere" - the two indoor rows publish none on purpose - into 0,
    // which `purchaseOf` reads as a cut reel, so the row bought exactly the design metres while the
    // span calculation beside it and the design's cost had both priced 2000 m drums (gh#107).
    const prev = byModel.get(cable.model) || { model: cable.model, label: cable.label, fiberCount: cable.fiberCount, designM: 0, drumM: calc.drumM, lengths: 0 };
    prev.designM = round(prev.designM + calc.designM, 2);
    prev.lengths += 1;
    byModel.set(cable.model, prev);
  });

  // Drums are rounded ONCE per cable model, on the total design length. Rounding per span and
  // adding the drums up buys a spare drum for every short run on the map.
  const byCable = Array.from(byModel.values()).map(function (row) {
    // Resolved by the span calculation, default included: a cable with no drum and a caller with no
    // `drumM` is the engine's 2000 m assumption, and the row says so rather than claiming 0.
    const drumM = row.drumM;
    // The same purchase arithmetic as a single route, including the supplier minimum: two definitions
    // of "how many drums" is how the BOM came to quote less than the floor it was given.
    const purchase = purchaseOf(row.designM, drumM, minimumPurchaseM);
    return {
      model: row.model,
      label: row.label,
      fiberCount: row.fiberCount,
      designM: row.designM,
      lengths: row.lengths,
      drumM: drumM,
      drums: purchase.drums,
      purchaseM: purchase.purchaseM,
      spareM: purchase.spareM
    };
  }).sort(function (a, b) { return a.model < b.model ? -1 : 1; });

  return { lines: lines, byCable: byCable, spanCount: lines.length };
}

module.exports = {
  DEFAULTS: DEFAULTS,
  cableToBuy: cableToBuy,
  cableToBuyForRoute: cableToBuyForRoute,
  billOfMaterials: billOfMaterials
};
