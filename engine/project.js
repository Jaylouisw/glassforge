'use strict';
/**
 * A project is the design: nodes, spans, and enough history to take back the last 50 things.
 *
 * Deliberately pure data and pure functions. The server persists the JSON; this module never
 * touches the disk, never generates a timestamp it cannot be told, and never mutates the project it
 * is handed - `apply` returns a new object. That is what makes undo a copy rather than a `git reset`
 * and what lets two callers (the HTTP API and a test) drive the same design without stepping on
 * each other.
 */

const network = require('./network');
// The same `suggestField` every other near miss in the engine is answered with: a key the op does
// not read is either a typo of one it does (`nmae`, `modle`) or a field in the wrong place, and the
// suggestion is what tells the caller which.
const designFields = require('./design-fields');

// A project's `nodes`/`spans` come from a JSON file and from `PUT` bodies, either of which can hold
// `null` where an object belongs. `network.validate` names that entry; the summary below is built
// for the same project - `GET /api/projects/:id` asks for both - so it skips what it cannot read
// instead of dereferencing it (that threw a 500 out of the endpoint the user opens to fix the file).
const isEntry = network.isEntry;

const MAX_HISTORY = 50;
const NODE_TYPES = network.NODE_TYPES;

function nowIso(clock) {
  return (clock ? new Date(clock) : new Date()).toISOString();
}

/**
 * A placement is a pair, and an edit is where half a pair used to be stored.
 *
 * `network.validate` checks `lat` and `lon` one at a time, and `null` on both means "not on a map
 * yet" - a legitimate state for a node added from the palette. One coordinate is neither state: the
 * canvas draws an unplaced node at the centre of the map (`web/scene.js`, `placed: false`), so
 * `{ lat: 51.5, lng: -0.1 }` was stored as a node at 51.5 with no longitude, answered 200, passed
 * `validate` because a null longitude looks like "not placed yet", and was drawn in the middle of an
 * arbitrary view rather than on its street. `lng` is the key every map library but GeoJSON uses, and
 * `engine/demand.js` already reads it on an imported demand list - so the edit names it instead of
 * dropping it. `PUT` and a hand-edited file reach the same half through `network.validate`; this is
 * the writer refusing it while the value is still visible.
 *
 * `what` is the label the range and `lng` refusals quote (`node.lat`, `move-node.lng`) - the field a
 * caller greps for, and the one docs/API.md quotes. The half-pair clause answers a question about a
 * *node*, so it takes an optional `subject`; `move-node` is the op whose `what` is not a node
 * (`move-node is placed with a latitude and no longitude` claimed an operation stood somewhere,
 * gh#687), and it passes `node "n1"` while keeping `move-node.lat` / `move-node.lng` as its labels.
 * The subject defaults to `what`, which is already the node for `add-node` and `update-node`.
 */
const LAT_LIMIT = 90;
const LON_LIMIT = 180;

/**
 * A value as the caller sent it: JSON where JSON can say it, `String` otherwise (`JSON.stringify(NaN)`
 * is `null`). Shared with `network.validate`, which describes the same span fields on a `PUT` body or
 * a hand-edited file - one value, one rendering, whichever writer refused it.
 */
const showValue = network.showValue;

/** One coordinate the plant can hold, or a sentence naming the one it cannot. */
function coordinateProblem(label, value, limit) {
  if (typeof value !== 'number' || !isFinite(value) || Math.abs(value) > limit) {
    return label + ' must be a number between -' + limit + ' and ' + limit + ', got ' + showValue(value);
  }
  return null;
}

/** `lat` and `lon` together, or neither - never one, and never a `lng` that quietly places nothing. */
function placementProblem(input, what, subject) {
  const placed = subject === undefined ? what : subject;
  if (input.lng !== undefined) {
    return what + '.lng is not a field this model reads - did you mean "lon"? A node is placed at lat and lon, or at neither: a longitude under another name was dropped, so the node was drawn at the centre of the canvas, not where it is';
  }
  const hasLat = input.lat !== undefined && input.lat !== null;
  const hasLon = input.lon !== undefined && input.lon !== null;
  if (hasLat !== hasLon) {
    return placed + ' is placed with ' + (hasLat ? 'a latitude and no longitude' : 'a longitude and no latitude') +
      ' - lat and lon are one placement (null on both means "not on a map yet"), so a node is placed at both or neither, and half a pair is drawn at the centre of the canvas';
  }
  if (!hasLat) return null;
  return coordinateProblem(what + '.lat', input.lat, LAT_LIMIT) ||
    coordinateProblem(what + '.lon', input.lon, LON_LIMIT);
}

/**
 * The `id` an operation acts on, or the sentence that names the field it never carried.
 *
 * Four ops target an entry that already exists - `update-node`, `move-node`, `remove-node`,
 * `remove-span` - and each looked up `operation.id` directly. With no `id` that is `undefined`, so
 * the lookup missed and the refusal read `unknown node "undefined"`: a sentence that names a node
 * the caller never wrote, sends them through the plant looking for it, and never says the field is
 * the thing missing. `id: ""` (an untouched `<select>`, a row nobody picked) answered
 * `unknown node ""` for the same reason. `add-span` refuses a missing `from` by naming the field
 * and `rename` says `rename needs a name`; this is the same sentence for the same mistake.
 *
 * A real id that names nothing is still the caller's target being gone, and that message keeps
 * quoting the id (`unknown node "n9"`) - the two cases are different mistakes. The id is rendered by
 * `network.unknownNodeProblem`, which shows the JSON that arrived: a node sent instead of its id
 * reads `unknown node {"id":"n1"}` rather than `[object Object]`, and `[]` or `5` keeps the shape
 * that says which mistake it is.
 */
function opIdProblem(operation, op, action) {
  const id = operation.id;
  if (id !== undefined && id !== null && id !== '') return null;
  return 'operation.id is required - ' + op + ' takes the id of the ' + action;
}

/**
 * What is wrong with an `update-node`'s fields block - or `null` when it can be applied.
 *
 * `update-node` has one place for what it changes: `patch`, as the header above and the operations
 * block in `docs/API.md` both say. Every other key on the op used to be *ignored*, so a field one
 * level too high (`{ op:'update-node', id:'n2', model:'nap-16' }`) answered 200, changed no node
 * and appended a history entry that undoes nothing. That is the same silence `/api/design/synthesise`
 * was fixed for ("a key added to the design and forgotten here is a setting that never arrives"),
 * one layer under it: the caller reads 200 as "the edit landed" and the model it named is on no
 * node. Measured through `project.apply` on a healthy 1:8 estate before this guard: a flat `model`,
 * a flat `name`, `patch: 'x'`, `patch: {}`, and `patch: { nmae: 'NAP 12' }` all answered with the
 * unchanged plant.
 *
 * A patch that names a field the op does not read is refused rather than skipped, with the
 * suggestion `design-fields` gives every other near miss: `nmae` is not a field, and applying
 * nothing while saying 200 is how a rename goes missing. `type` and `lng` are left to the two
 * refusals in `update-node` itself, whose sentences name the node and the field they belong to.
 */
// `ratio` is on the node model (`network.NODE_FIELDS`) because a splitter may echo its part's
// figure, so it is patchable for the same reason `model` is: correcting a stale echo must not be a
// remove and an add, and `remove-node` deletes every span attached to the node. A figure that
// disagrees with the part is stored and refused by `network.validate`, the same write gate that
// reads an unknown `model`; ops does not validate a plant.
const UPDATE_NODE_READS = ['name', 'model', 'lat', 'lon', 'ratio'];

/**
 * The fields the two `add-*` ops store, and the refusal for a key they do not.
 *
 * Both ops build their entry from a fixed list, so every other key on the request was read by
 * nobody and dropped without a word: `add-node { type:'ont', model:'gpon-ont-1ge', lable:'House A' }`
 * answered 200 with `name: null`, and `add-span { ..., strnads:[1,2] }` answered 200 with
 * `strands: []` - the label the caller added the node for, and the strand list the ledger and the
 * splice sheet count, both saved absent on a 200. `add-node { types:'ont' }` was worse: the typo was
 * answered with `node.type must be one of olt, headend, closure, splitter, ont`, which reads as a
 * missing type and sends the caller to the enum, when the field is in the body under a key nothing
 * reads.
 *
 * `update-node` already refuses a patch field it does not read (`patchProblem` below), on the rule
 * `test/project-span-fields.test.js` states: "A dropped field is worse than a refused one: the
 * caller sees a 200 and the number is quietly short." The same rule is applied here, to the two
 * writers that were the exception, and the stray key is named **before** the rule it broke - a
 * typo is the cause and "span.lengthM is required" the symptom (`cableToBuy` says the same about
 * `routeKM`).
 *
 * `feedsOnts`/`feedsSplitters` are on the span list because a designed plant writes them
 * (docs/AUTO-DESIGN.md), and `PUT` stores a span body whole: a caller re-adding a designed span
 * must not be refused for a field the plant genuinely holds.
 *
 * `answered` names the keys a neighbouring refusal already owns, so this guard does not pre-empt a
 * better sentence: `lng` on a node is `placementProblem`'s, which names `lon` and says why a
 * longitude under another name is a broken placement - `update-node` leaves `type` and `lng` to its
 * own two refusals for the same reason.
 */
// One list per entry, defined by the validator both write doors share (`engine/network.js`): an op
// that stored a field the gate does not read, or the reverse, would make two writers describe one
// span two ways. gh#667 put the lists there so `/ops` and `PUT` cannot drift apart on them.
const NODE_STORES = network.NODE_FIELDS;
const SPAN_STORES = network.SPAN_FIELDS;

function strayFieldProblem(input, op, noun, stores, answered) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return null;
  const owned = answered || [];
  for (const key of Object.keys(input)) {
    if (stores.indexOf(key) !== -1 || owned.indexOf(key) !== -1) continue;
    const suggestion = designFields.suggestField(key, stores);
    return op + ' stores the fields of a ' + noun + ' and nothing else, and "' + key + '" is not one of them' +
      (suggestion ? ' - did you mean "' + suggestion + '"?' : '.') +
      ' A field the op cannot hold is dropped, so the caller holds a 200 for a ' + noun +
      ' saved without it and nothing says so: the fields it stores are ' + stores.join(', ') + '.';
  }
  return null;
}

/**
 * The payload object an `add-*` op builds its entry from - or the refusal that names it.
 *
 * `add-node` and `add-span` read `operation.node` / `operation.span` field by field, and an absent
 * or non-object payload was read as `{}` (or as the string/list itself), so the caller was answered
 * by a field *inside* an object they never sent:
 *
 *   { op: 'add-node' }                node.type must be one of olt, headend, closure, splitter, ont
 *   { op: 'add-node', node: 'n1' }    node.type must be one of ...
 *   { op: 'add-span' }                span.from and span.to are required
 *   { op: 'add-span', span: 5 }       span.from and span.to are required
 *
 * The payload is the cause and the field sentence is the symptom: `node.type` sends the caller to
 * add a type to an object that is not there, and two `span` fields read as missing rather than one
 * span. The shape is checked first, with the sentence `update-node`'s `patch` already gets
 * (`patchProblem`): what the op needs, the value that arrived, and the shape to send - the same
 * rule the server's own doors keep for `ontId`, `applyToProject` and a create's `olt`.
 *
 * A **present empty object is not this refusal**: `{}` is a node whose `type` was left out (or a
 * span with no `from`/`to`), and the field sentence names exactly the field to add. Only a payload
 * that is absent or cannot hold fields at all is refused here.
 */
const OP_PAYLOADS = {
  'add-node': {
    field: 'node',
    shape: '{ type, model?, name?, lat?, lon? }',
    example: '{"op":"add-node","node":{"type":"closure","model":"nap-8"}}'
  },
  'add-span': {
    field: 'span',
    shape: '{ from, to, cable, lengthM, splices?, closures?, bundles? }',
    example: '{"op":"add-span","span":{"from":"n1","to":"n2","cable":"g652d-loose-12","lengthM":240}}'
  }
};

function payloadProblem(operation, op) {
  const def = OP_PAYLOADS[op];
  const value = operation[def.field];
  if (value === undefined) {
    return op + ' needs a ' + def.field + ' object - a ' + def.field + ' is ' + def.shape +
      ', e.g. ' + def.example;
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return op + '.' + def.field + ' must be a ' + def.field + ' object and got ' +
      describeValue(value) + ' - a ' + def.field + ' is ' + def.shape + ', e.g. ' + def.example;
  }
  return null;
}

/** A value said back as the caller sent it, for the refusals that answer a shape. */
function describeValue(value) {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return 'a list';
  return String(value);
}

function patchProblem(operation) {
  const example = '{"op":"update-node","id":"<node>","patch":{"name":"NAP 12"}}';
  const reads = "patch takes name, model, lat, lon and ratio (a node’s type is a remove and an add)";
  // The op's envelope is `op`, `id`, `patch`; anything else is a field that was meant for the patch
  // and is answered rather than dropped.
  const stray = Object.keys(operation).filter(function (key) {
    return ['op', 'id', 'patch'].indexOf(key) === -1;
  });
  if (stray.length) {
    const key = stray[0];
    const suggestion = UPDATE_NODE_READS.indexOf(key) === -1
      ? designFields.suggestField(key, UPDATE_NODE_READS)
      : null;
    return 'update-node reads "op", "id" and "patch" and has no top-level field "' + key + '"' +
      (suggestion ? ' - did you mean "' + suggestion + '"?' : '.') +
      ' A field outside the patch is applied to nothing, so the node is left as it was: send ' +
      example + ' - ' + reads;
  }
  if (operation.patch === undefined) {
    return 'update-node needs a patch of the fields it changes, e.g. ' + example + ' - ' + reads;
  }
  const patch = operation.patch;
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) {
    return 'update-node.patch must be an object of the fields it changes, got ' +
      describeValue(patch) + ' - ' + reads;
  }
  const keys = Object.keys(patch);
  if (!keys.length) {
    return 'update-node.patch names no field - an edit that changes nothing is not recorded, ' +
      'so send the field to change, e.g. ' + example + ' - ' + reads;
  }
  for (const key of keys) {
    if (UPDATE_NODE_READS.indexOf(key) !== -1 || key === 'type' || key === 'lng') continue;
    const suggestion = designFields.suggestField(key, UPDATE_NODE_READS);
    return 'update-node.patch does not read the field "' + key + '"' +
      (suggestion ? ' - did you mean "' + suggestion + '"?' : '.') +
      ' Fields it reads: ' + UPDATE_NODE_READS.join(', ') + '.';
  }
  return null;
}

function cloneState(project) {
  return {
    name: project.name,
    nodes: JSON.parse(JSON.stringify(project.nodes || [])),
    spans: JSON.parse(JSON.stringify(project.spans || []))
  };
}

/**
 * The row a writer hands back: every top-level field the file carries, so an edit cannot delete
 * bookkeeping it does not own - minus the `derived` cache, which every `GET` recomputes and which
 * must never be written back stale.
 *
 * `PUT /api/projects/<id>` merges the body key by key, so a caller's own field (`notes`, `owner`,
 * `phase`) is *written*; `apply`, `replacePlant` and `undo` rebuilt the row from a fixed key list,
 * so the next edit erased it and answered 200 with nothing said (gh#795). Measured over the real
 * server on `0d19bdb`: `PUT {"notes":"North estate, phase 2"}` -> 200, `GET` -> notes present,
 * `POST /ops {"op":"rename"}` -> 200 and `GET` -> notes gone - and `/undo` does the same, so the
 * Undo button was a second door that deleted it.
 *
 * The module already refuses this shape one layer down: `add-span` keeps `feedsOnts` and
 * `feedsSplitters` because "`PUT` stores a span body whole, so dropping them here would make the two
 * writers describe one plant two ways". This is the project-level half of that sentence.
 *
 * A writer overwrites the fields it owns (`nodes`, `spans`, `history`, `updatedAt`, and `name` on an
 * undo) after this returns, so only the fields it does not own ride through. Key order is the file's,
 * and a project with no extra fields comes back with the key list it had.
 */
const NOT_CARRIED = ['derived'];

function carriedFields(project) {
  const out = {};
  for (const key of Object.keys(project || {})) {
    if (NOT_CARRIED.indexOf(key) === -1) out[key] = project[key];
  }
  return out;
}

function createProject(name, opts) {
  const o = opts || {};
  const created = nowIso(o.now);
  return {
    id: o.id || null,
    name: name || 'Untitled project',
    createdAt: created,
    updatedAt: created,
    nodes: [],
    spans: [],
    history: [],
    version: 1
  };
}

function nextId(list, prefix) {
  let max = 0;
  for (const item of list || []) {
    const m = new RegExp('^' + prefix + '(\\d+)$').exec(String(item.id || ''));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return prefix + (max + 1);
}

/**
 * What is wrong with a project's `history`, in the caller's words - or `null` when it can be undone.
 *
 * `history` is the list this engine writes: an array of `{ at, op, state: { name, nodes, spans } }`,
 * one entry per edit, capped at 50. An undo restores the last entry's `state`, so a history that is
 * not a list is not "no history" - it is a field nothing can be restored from.
 *
 * Two doors write it. `PUT /api/projects/:id` merges the caller's body into the saved project, so a
 * client that posted its own bookkeeping (`{"history": "x"}`) stored a string and answered 200; the
 * next `/undo` answered 500 `history.pop is not a function` and the next `/ops` answered 500
 * `project.history.slice is not a function` - the server blamed for the shape of a field the caller
 * sent, with the internal method named instead of the field. A project file is the other door: it is
 * JSON somebody can edit, and it never met the write gate.
 *
 * The sentence names the field, what arrived and the entry it needs, the way every other refusal on
 * this model does; the server turns it into a 400 because the caller's body is the cause.
 */
function historyProblem(project) {
  const history = project ? project.history : undefined;
  // Absent is the empty history: `createProject` writes `[]`, and a project saved before undo
  // existed has no field at all - both mean "nothing to go back to".
  if (history === undefined || history === null) return null;
  if (!Array.isArray(history)) {
    return 'history must be an array of undo entries, got ' + showValue(history) +
      ' - an undo restores the state an entry records, and the list this engine writes is ' +
      '{ at, op, state: { name, nodes, spans } }; a history that is not a list cannot be undone';
  }
  for (let i = 0; i < history.length; i++) {
    const entry = history[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return 'history[' + i + '] is not an undo entry, got ' + showValue(entry) +
        ' - each entry is { at, op, state: { name, nodes, spans } }';
    }
    const state = entry.state;
    if (!state || typeof state !== 'object' || Array.isArray(state) ||
        !Array.isArray(state.nodes) || !Array.isArray(state.spans)) {
      return 'history[' + i + '] has no state with nodes and spans - an undo restores that state, ' +
        'so an entry without one is not a previous plant to go back to';
    }
  }
  return null;
}

/**
 * A whole plant sent under `plant` on a `PUT` - the one field the merge stores and nothing applies.
 *
 * `PUT /api/projects/:id` merges the caller's body into the saved project (`Object.assign({},
 * project, body, { id })`), so a key it does not *read* is not ignored - it is **written**. Almost
 * every key a caller could send is harmless there, but `plant` is not: it is the word this API uses
 * for a plant (`POST /api/design/synthesise` answers `plant`, `applyToProject` swaps one in), and
 * `POST /api/projects` refuses an unstored `plant` by name and sends the caller to *this* endpoint
 * "to send the plant". Measured on main at 057a1fb: a `PUT {"plant": {nodes:[<one OLT>], spans:[]}}`
 * answered `200`, left the saved two-node plant untouched, and wrote the sent plant into the project
 * file as a key nothing reads - every later GET, `/bom`, `/budget` and `/print` then described the
 * plant the caller thought they had replaced. A 200 beside a write that did not happen is the one
 * answer a write gate may not give, and this is the same rule `historyProblem` applies to `history`
 * (`{"history": "x"}` stored a string and answered 200).
 *
 * The rule stays narrow. `derived` is *not* refused: `GET` returns it, so a `GET -> modify -> PUT`
 * round trip carries it back and refusing it would break that round trip. `plant` is refused in its
 * case variants and the plural slip (`plants`), because those are the same keystroke mistake; a key
 * that is merely bookkeeping (`notes`, `vendor`) is still ignored. The caller's own plant, sent the
 * way the write reads it, is plain `nodes` and `spans`.
 */
function plantKeyProblem(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const lower = key.toLowerCase();
    if (lower !== 'plant' && lower !== 'plants') continue;
    return 'this body carries a whole plant under "' + key + '", and the write reads "nodes" and ' +
      '"spans" - a "' + key + '" key is stored as a field nothing reads, so the plant in this request ' +
      'would be saved beside the one already on the project and never applied, and the PUT would answer ' +
      '200 for a plant it did not save. Send { "nodes": [...], "spans": [...] } instead';
  }
  return null;
}

/**
 * The two fields a PUT merge *reads*, and the list a near miss of one is matched against.
 *
 * `plantKeyProblem` refuses the one exact spelling whose value the merge could not apply and
 * `historyProblem` refuses a `history` of the wrong shape, but neither can see a *typo* - and the
 * merge writes every key it is given, so a typo is stored as a field nothing reads and answered
 * `200`. Measured on main at c9107bc, against the real server:
 *
 *   PUT {"nmae":"Site A"}   -> 200, the project still called what it was called, "nmae" in the file
 *   PUT {"Name":"Site B"}   -> 200, the same, because the merge reads the lower-case spelling only
 *   PUT {"histor":[]}       -> 200, "histor" stored, no undo step recorded
 *
 * The caller is told the rename happened and nothing on the next GET says otherwise. That is the
 * defect gh#755 fixed at the create door (`{"nmae": ...}` answered `201` with "Untitled project"),
 * one door over, on a project the caller already has - where a name that did not change is harder
 * to notice because nothing about the project looks new. The matcher is
 * `engine/design-fields.js` `suggestField`, the same one the create, the budget, the cable
 * calculation and the BOM use, so a case slip, a plural, a transposition and one character are the
 * shapes it catches here too.
 *
 * The list is deliberately two fields. `nodes` and `spans` are the plant, and `notes` - a
 * documented bookkeeping key - is a single substitution from `nodes`, so matching the plant fields
 * would refuse a key the API promises to ignore; their exact spellings are still read, and a real
 * typo of a node or span is refused by the validator that reads the lists it was sent instead of
 * the typo. `derived` is not matched either: `GET` returns it, so a GET-modify-PUT round trip
 * carries it back. `notes`, `vendor` and a client's own keys pass untouched.
 */
const MERGE_NEAR_MISS_FIELDS = ['name', 'history'];

/**
 * A near miss of a field the PUT merge reads, refused by name before anything is written.
 *
 * `body` is `unknown` because it arrives as API JSON. A non-object is not this guard's business -
 * the write refuses it as a body that is not an object long before a key is read.
 */
function mergeFieldProblem(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (MERGE_NEAR_MISS_FIELDS.indexOf(key) !== -1) continue;
    const meant = designFields.suggestField(key, MERGE_NEAR_MISS_FIELDS);
    if (meant === null) continue;
    const quoted = MERGE_NEAR_MISS_FIELDS.map(function (field) { return '"' + field + '"'; }).join(' and ');
    return 'the PUT merge does not read the field "' + key + '" - did you mean "' + meant + '"? A ' +
      'merge writes every key in the body into the project file, so a near miss is stored as a ' +
      'field nothing applies and the PUT answers 200 for an edit that did not happen. The fields ' +
      'this write reads are ' + quoted + ', beside "nodes" and "spans" (the plant) and "derived", ' +
      'which GET returns and a round trip carries back - send the spelling it meant.';
  }
  return null;
}

/**
 * A project name the PUT merge would store but no surface can show.
 *
 * `mergeFieldProblem` above refuses a key the merge would write inertly; this refuses a *value* the
 * merge would write visibly wrong. The merge stores every key the body carries, so `{"name": null}`
 * and `{"name": ""}` reached the file as the project's name - and `web/app.js` draws the picker row
 * from `project.name` with no id fallback, so the row had no text. Measured on main at a5d4195 over
 * the real server: `PUT {"name":null}` and `PUT {"name":""}` both answered 200 and `GET /api/projects`
 * drew `"name":null` / `"name":""` for a project whose name had been `"Barrio Norte"`.
 *
 * The validator cannot catch them: `network.nameProblem` reads `null` as absent (`createProject`
 * defaults it and a design candidate has no name at all) and `blankProjectNameProblem` leaves the
 * empty string out (a create reads it as an untouched field, `rename` as no name). A merge is the
 * third reading of the same two values and it *stores* them, so they are refused here, by name,
 * before the merge - beside `mergeFieldProblem`, which is asked at the same moment.
 *
 * Whitespace-only names are left to `network.validate`, which already refuses them at this door with
 * its own sentence in `errors`; this guard adds only the two values it cannot see. A body with no
 * `name` at all is the ordinary merge (the stored name is kept) and passes.
 */
function mergeNameProblem(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (!Object.prototype.hasOwnProperty.call(body, 'name')) return null;
  const name = body.name;
  if (name === null) {
    // The create's shape sentence with the door named: `network.nameProblem` reads null as absent
    // because a create defaults it, and this is the one reader that would store it.
    return 'the project name must be a string, got null - the PUT merge stores the value it is sent, ' +
      'and a stored null is a project the picker draws as a row with no text; send a name, or omit ' +
      'the field to keep the one the project has';
  }
  if (name === '') {
    return network.blankProjectNameProblem(name, { emptyIsBlank: true });
  }
  return null;
}

/**
 * The four fields the server stamps, and why a PUT body's value for one is not a setting.
 *
 * `PUT /api/projects/:id` merges the body into the saved project key by key, so these four arrived
 * through the same door as `name` - and each was treated differently, none of them correctly.
 * Measured on main at 5398aff through the real server, reading the project file back after every
 * request:
 *
 *   PUT {"createdAt":"1999-01-01T00:00:00.000Z"}   -> 200, the file's createdAt is 1999
 *   PUT {"version":"banana"}                       -> 200, the file's version is "banana"
 *   PUT {"id":"zzzz"}                              -> 200, the id silently dropped
 *   PUT {"updatedAt":"1999-01-01T00:00:00.000Z"}   -> 200, the value silently dropped
 *
 * The first two are *stored*, and stored for good: `replacePlant`, `recordEdit` and `undo` each carry
 * the value forward (`next.createdAt = project.createdAt`, `next.version = project.version || 1`), so
 * a creation time that never happened and a schema marker no reader can compare outlive every later
 * write. The last two are the "a field nothing applies, answered 200" class this door already
 * refuses for `plant` (`plantKeyProblem`), a typo of `name`/`history` (`mergeFieldProblem`) and a
 * `name` no surface can show (`mergeNameProblem`).
 *
 * One rule covers all four: a body value **equal** to the stored project's is the GET-modify-PUT
 * round trip - `GET` returns these fields, so a round trip carries them back - and is accepted; a
 * value that disagrees is refused by name, quoting what the body sent beside what the project holds.
 * The comparison is strict, because `version: "1"` is not the number a reader compares against.
 *
 * `project` is the stored object the body is about to be merged into, so this guard is asked at the
 * door with both in hand, beside the three above. A body with no stamped field is the ordinary merge
 * and passes.
 */
const STAMPED_FIELDS = ['id', 'createdAt', 'updatedAt', 'version'];

/** Why one stamp is the server's, in the sentence the refusal carries. */
const STAMPED_WHY = {
  id: 'the id is the file name the project is stored under and the URL that reads it, so a merge ' +
    'cannot move it - the path names the project',
  createdAt: 'the creation time is stamped when the project is first saved and every write carries ' +
    'the stored one forward, so a body value would record a creation time that never happened, ' +
    'permanently',
  updatedAt: 'the write stamps the moment it stores the project, so a body value is overwritten and ' +
    'the 200 would report an edit at a time the project does not hold',
  version: 'the schema marker is assigned by the server and every write carries the stored one ' +
    'forward, so a value no reader can compare would outlive the request'
};

/**
 * A stamped field a PUT body disagrees with, refused by name before the merge - or null.
 *
 * Both arguments arrive untyped - one from an API body, one from a stored project file - so a value
 * that is not an object is not this guard's business: the door refuses it before asking.
 */
function stampedFieldProblem(project, body) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) return null;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  for (let i = 0; i < STAMPED_FIELDS.length; i++) {
    const field = STAMPED_FIELDS[i];
    if (!Object.prototype.hasOwnProperty.call(body, field)) continue;
    const sent = body[field];
    const stored = project[field];
    // The round trip: `GET` returns these fields, so a GET-modify-PUT carries them back unchanged.
    // Strict on purpose - `version: "1"` is not the number 1, and a form that stringified it is not
    // the body the GET returned.
    if (sent === stored) continue;
    return 'the PUT merge does not read "' + field + '": ' + STAMPED_WHY[field] + '. This body sends ' +
      network.showValue(sent) + ' and the stored project holds ' + network.showValue(stored) +
      ' - send the stored value back (the GET-modify-PUT round trip), or omit "' + field +
      '" to keep it.';
  }
  return null;
}

function snapshot(project, op, clock) {
  const history = (project.history || []).concat([{
    at: nowIso(clock),
    op: op,
    state: cloneState(project)
  }]);
  return history.slice(Math.max(0, history.length - MAX_HISTORY));
}

/**
 * The ops `apply` reads, in the order the block below lists them.
 *
 * One list, because the refusal's vocabulary and the `switch` are the same fact: an op added to the
 * `switch` without a line here would be an op `unknown op` tells the caller does not exist.
 */
const OPS = ['add-node', 'add-span', 'update-node', 'move-node', 'remove-node', 'remove-span', 'rename'];

/**
 * An op this engine does not read, refused with the vocabulary and the near miss (#584's family).
 *
 * The sentence was `'unknown op "' + operation.op + '"'` - string concatenation, so the three shapes
 * a caller actually sends each lost the one word that names the fix:
 *
 *   `{}`          read `unknown op "[object Object]"`, the shape no other refusal shows a caller
 *   `5`           read `unknown op "5"`, quoted, so the number looked like a word the engine knows
 *   `add-spann`   read `unknown op "add-spann"`, one keystroke from an op and told nothing
 *
 * It is the same value class as a node type (#584) and a design field (`suggestField`): a word from
 * a fixed list, so the refusal renders the value that arrived (`showValue`), offers the word that was
 * meant when it is one keystroke away, and names the list every time - a caller who wrote `ONU`-style
 * shorthand (or `add-olt`, an op this model has never had) can work their mistake out from the list.
 * Case is not the mistake `suggestField` protects against, it lowercases both sides, so `ADD-NODE`
 * is answered with `add-node` rather than the list alone.
 */
function unknownOpProblem(value) {
  const opened = 'unknown op ' + showValue(value);
  const list = 'one of ' + OPS.join(', ') + '.';
  const suggestion = typeof value === 'string' ? designFields.suggestField(value, OPS) : null;
  if (suggestion !== null) return opened + ' - did you mean "' + suggestion + '"? An op is ' + list;
  return opened + ' - an op is ' + list;
}

/**
 * Apply one operation. Returns `{ project, error }` and never throws for bad input: an API that
 * rejects a bad edit with a reason is more useful than a 500, and the caller keeps the old project.
 *
 * Ops:
 *   { op: 'add-node',  node: { type, model?, name?, lat?, lon? } }
 *   { op: 'add-span',  span: { from, to, cable, lengthM, strands?, splices?, closures?,
 *                                 bundles?, dropReserveM?, purpose?, route? } }
 *   { op: 'update-node', id, patch: { name?, model?, lat?, lon? } }
 *   { op: 'move-node', id, lat, lon }
 *   { op: 'remove-node', id }
 *   { op: 'remove-span', id }
 *   { op: 'rename', name }
 */
function apply(project, operation, opts) {
  const o = opts || {};
  if (!project) return { error: 'no project' };
  if (!operation || !operation.op) return { error: 'operation.op is required' };
  // `snapshot` appends to the history, so a field that is not a list used to make this op *throw* -
  // `project.history.slice is not a function` out of `/ops` (or, worse, `concat` on a string wrote
  // `x[object Object]` back as the history). `apply` returns a refusal for bad input instead.
  const historyIssue = historyProblem(project);
  if (historyIssue) return { error: historyIssue };
  // The copy below and every op read `nodes` and `spans` as arrays. A file holding `{}` where a list
  // belongs was refused by `validate` and then thrown at by `snapshot`/`.some` anyway - `/ops`
  // answered 500 `next.nodes.some is not a function` for the caller own file. The field is named
  // here in the same words `validate` uses, and the old project is left untouched.
  if (!Array.isArray(project.nodes)) return { error: 'nodes must be an array' };
  if (!Array.isArray(project.spans)) return { error: 'spans must be an array' };

  // Carried first, so a field this module does not read (`notes`, `owner`) is not deleted by an edit
  // that has nothing to do with it; the fields below are the ones this writer owns.
  const next = carriedFields(project);
  next.id = project.id;
  next.name = project.name;
  next.createdAt = project.createdAt;
  next.updatedAt = project.updatedAt;
  next.nodes = JSON.parse(JSON.stringify(project.nodes || []));
  next.spans = JSON.parse(JSON.stringify(project.spans || []));
  next.history = (project.history || []).slice();
  next.version = project.version || 1;

  const fail = function (message) { return { error: message }; };

  switch (operation.op) {
    case 'add-node': {
      // The payload's shape before its fields: an absent or non-object `node` is the cause, and
      // `node.type must be one of ...` named a field inside an object the caller never sent.
      const nodeFault = payloadProblem(operation, 'add-node');
      if (nodeFault) return fail(nodeFault);
      const input = operation.node || {};
      // Before the type enum and the placement pair: a key this op cannot store is the cause, and
      // `node.type must be one of ...` the symptom a misspelt `types` used to produce. See
      // `strayFieldProblem`.
      const strayNode = strayFieldProblem(input, 'add-node', 'node', NODE_STORES, ['lng']);
      if (strayNode) return fail(strayNode);
      if (NODE_TYPES.indexOf(input.type) === -1) return fail('node.type must be one of ' + NODE_TYPES.join(', '));
      // Before the root check and the id: a node with half a placement is not a node, however well
      // it lists its type. See `placementProblem`.
      const coordFault = placementProblem(input, 'node');
      if (coordFault) return fail(coordFault);
      // The refusal names the root that EXISTS, not the one the caller asked for. A project holding
      // an OLT answered an `add-node` of a headend with "this project already has a head-end node" -
      // a node it does not hold, so the caller (and the UI's remove dialog) was sent to look for
      // something that is not there. Both types are the same one-root rule (SPEC 4): the root's type
      // picks the technology, so the sentence says which root to remove before the other can be added.
      const rootTypes = ['olt', 'headend'];
      const existingRoot = next.nodes.filter(function (n) { return rootTypes.indexOf(n.type) !== -1; })[0];
      if (rootTypes.indexOf(input.type) !== -1 && existingRoot) {
        const there = existingRoot.type === 'olt' ? 'an OLT node' : 'a head-end node';
        if (existingRoot.type === input.type) return fail('this project already has ' + there);
        return fail('this project already has ' + there + ' - a plant has one root, and the root type ' +
          'picks the technology (' + (existingRoot.type === 'olt' ? 'olt is PON' : 'headend is active') +
          '), so a ' + (input.type === 'olt' ? 'OLT' : 'head-end') + ' cannot be added beside it: remove the ' +
          (existingRoot.type === 'olt' ? 'OLT' : 'head-end') + ' first');
      }
      // A supplied id is the name every later edit addresses the node by, so an object or a list
      // is refused here rather than stored - see `network.idProblem`. An id the caller left empty
      // still reads as "number this one", which is what an untouched form sends.
      const nodeIdFault = network.idProblem(input.id, 'node.id');
      if (nodeIdFault) return fail(nodeIdFault);
      const node = {
        id: input.id || nextId(next.nodes, 'n'),
        type: input.type,
        model: input.model || null,
        name: input.name || null,
        lat: input.lat === undefined ? null : input.lat,
        lon: input.lon === undefined ? null : input.lon
      };
      // The splitter's echoed ratio, carried the way `add-span` carries `bundles`: it is a field of
      // the node model (`network.NODE_FIELDS`), `PUT` stores it whole, and `validate` refuses an echo
      // that disagrees with the part. A figure the plant cannot hold is not this op's refusal - it
      // does not check `model` either - but dropping the key made the two writers disagree.
      if (input.ratio !== undefined) node.ratio = input.ratio;
      if (next.nodes.some(function (n) { return n.id === node.id; })) return fail('node id "' + node.id + '" already exists');
      next.history = snapshot(project, operation.op + ' ' + node.id, o.now);
      next.nodes.push(node);
      next.updatedAt = nowIso(o.now);
      return { project: next };
    }

    case 'add-span': {
      // Same rule one op over: `span.from and span.to are required` named two fields of a span that
      // was never sent. See `payloadProblem`.
      const spanFault = payloadProblem(operation, 'add-span');
      if (spanFault) return fail(spanFault);
      const input = operation.span || {};
      // Before `from`/`to` and the length: `lenghtM` is a length the caller sent, and
      // "span.lengthM is required" would send them to add a field that is already there.
      const straySpan = strayFieldProblem(input, 'add-span', 'span', SPAN_STORES);
      if (straySpan) return fail(straySpan);
      if (!input.from || !input.to) return fail('span.from and span.to are required');
      if (!next.nodes.some(function (n) { return n.id === input.from; })) return fail(network.unknownNodeProblem(input.from));
      if (!next.nodes.some(function (n) { return n.id === input.to; })) return fail(network.unknownNodeProblem(input.to));
      if (input.from === input.to) return fail('a span cannot start and end at the same node');
      if (!input.cable) return fail('span.cable is required');
      // A missing length and a length that is not one are two different mistakes. The old sentence
      // was the second for both, and named no value: `0`, `"300"` (a form posting text) and an
      // absent key all read `must be a positive number of metres`, which told the caller 300 m was
      // wrong rather than that the 300 arrived quoted. The two are refused separately, and the value
      // is shown the way it arrived (`0` is a number, `"0"` is text).
      if (input.lengthM === undefined) {
        return fail('span.lengthM is required - the measured route in metres, which the bill of materials prices');
      }
      if (typeof input.lengthM !== 'number' || !isFinite(input.lengthM) || input.lengthM <= 0) {
        return fail('span.lengthM must be a positive number of metres, got ' + showValue(input.lengthM));
      }
      // A count, not whatever the caller's form sent. `input.splices || 0` used to copy text straight
      // through, and cableToBuy refuses text - so the edit was saved with a 200 and every later /bom
      // call for the project was a 500, blaming the server for a typo made at save time.
      const splices = input.splices === undefined ? 0 : input.splices;
      const closures = input.closures === undefined ? 0 : input.closures;
      if (!network.isSpanCount(splices)) {
        return fail('span.splices must be a non-negative whole number or a list of splices, got ' +
          showValue(input.splices));
      }
      if (!network.isSpanCount(closures)) {
        return fail('span.closures must be a non-negative whole number or a list of closures, got ' +
          showValue(input.closures));
      }
      // The rest of the span model, carried rather than dropped. `bundles` is the one that costs
      // money: the BOM multiplies the measured route by it, so a span that really runs two cables
      // was billed as one and the order came up half the cable - answered 200, no field in the
      // saved span, nothing said. `dropReserveM` is a term of the same BOM, and `purpose` is what
      // the splice schedule reads to know a 1 m tail is a splitter's input. `PUT` keeps all three
      // from the same body, so this op losing them made two writers disagree about one plant. A
      // value the plant cannot hold is refused by name - the validator's own bundle rule - instead
      // of being dropped, because a dropped field is a 200 that hides a short order.
      if (input.bundles !== undefined && !network.isBundleCount(input.bundles)) {
        return fail('span.bundles must be a positive whole number of cables, got ' +
          showValue(input.bundles) + ' - a span runs one cable or more');
      }
      // The two run-table counts the designer writes are whole counts or null (gh#1112). They are on
      // `SPAN_FIELDS`, so both writers keep them; a value the summary reads with `||` must be one
      // the gate would accept, or one door stores what the other refuses. Same predicate as
      // `network.feedsCountProblem`, in the wording of the count sentences above (the span has no
      // id to name yet, so the field is named instead).
      if (input.feedsOnts !== undefined && !network.isFeedsCount(input.feedsOnts)) {
        return fail('span.feedsOnts must be a whole count at or above 0, or null for "not recorded", got ' +
          showValue(input.feedsOnts) + ' - feedsOnts is the number of ONTs a span feeds');
      }
      if (input.feedsSplitters !== undefined && !network.isFeedsCount(input.feedsSplitters)) {
        return fail('span.feedsSplitters must be a whole count at or above 0, or null for "not recorded", got ' +
          showValue(input.feedsSplitters) + ' - feedsSplitters is the number of splitters a span feeds');
      }
      // The validator's own rule, not a second copy of it: a predicate that refused `null` while
      // `network.validate` and the BOM read it as "no reserve" made `add-span` the one writer that
      // rejected a span the purchase prices (1030 m for a 1000 m route). One gate, one reading.
      if (!network.isReserveM(input.dropReserveM)) {
        return fail('span.dropReserveM must be a non-negative number of metres, got ' +
          showValue(input.dropReserveM));
      }
      if (input.purpose !== undefined &&
          (typeof input.purpose !== 'string' || !input.purpose.trim())) {
        return fail('span.purpose must be a non-empty word, got ' + showValue(input.purpose));
      }
      // One rule for both writers: `add-span` used to store `{ id: {} }` and the span could never be
      // removed, budgeted by name or printed without `[object Object]` - see `network.idProblem`.
      const spanIdFault = network.idProblem(input.id, 'span.id');
      if (spanIdFault) return fail(spanIdFault);
      const span = {
        id: input.id || nextId(next.spans, 's'),
        from: input.from,
        to: input.to,
        cable: input.cable,
        lengthM: input.lengthM,
        // A strand list is a list, or absent. The array is copied; anything else goes through
        // untouched so the write gate names it - coercing it to `[]` here was a 200 that dropped
        // the caller's strands in silence, and `PUT` stored the same value raw. One rule, one
        // sentence, whichever writer met it first.
        strands: input.strands === undefined
          ? []
          : Array.isArray(input.strands) ? input.strands.slice() : input.strands,
        splices: splices,
        closures: closures,
        // The drawn route is geometry, and the gate (network.validate) is what reads it - the
        // same rule as strands above. Coercing a non-list to null here was a 200 that dropped the
        // caller's field; a list is copied so the stored plant does not alias the request body,
        // and anything else goes through untouched so the write names it.
        route: input.route === undefined ? null
          : Array.isArray(input.route) ? input.route.slice() : input.route
      };
      if (input.bundles !== undefined) span.bundles = input.bundles;
      if (input.dropReserveM !== undefined) span.dropReserveM = input.dropReserveM;
      if (input.purpose !== undefined) span.purpose = input.purpose.trim();
      // The two annotations a designed plant writes on its spans (docs/AUTO-DESIGN.md). Nothing in
      // the project path reads them for money or loss, but `PUT` stores a span body whole, so
      // dropping them here would make the two writers describe one plant two ways.
      if (input.feedsOnts !== undefined) span.feedsOnts = input.feedsOnts;
      if (input.feedsSplitters !== undefined) span.feedsSplitters = input.feedsSplitters;
      if (next.spans.some(function (s) { return s.id === span.id; })) return fail('span id "' + span.id + '" already exists');
      next.history = snapshot(project, operation.op + ' ' + span.id, o.now);
      next.spans.push(span);
      next.updatedAt = nowIso(o.now);
      return { project: next };
    }

    case 'update-node': {
      const idFault = opIdProblem(operation, 'update-node', 'node to update');
      if (idFault) return fail(idFault);
      const node = next.nodes.find(function (n) { return n.id === operation.id; });
      if (!node) return fail(network.unknownNodeProblem(operation.id));
      const patchFault = patchProblem(operation);
      if (patchFault) return fail(patchFault);
      const patch = operation.patch;
      // `type` is not part of this op - `patch` takes name, model, lat and lon - yet the copy below
      // used to store it, and a node's type is not a cosmetic label: the root's type picks the
      // technology (olt budgets a PON, headend an active link) and `trace`/`computeOdn` charge a
      // splitter's loss only on a node of type splitter. Retyping the splitter of a healthy 1:8
      // estate to a closure kept its splitter model as a warning, dropped the 10.5 dB from the ODN
      // (11.53 -> 1.03) and answered 200 on a plant that now reads "fail - too loud, fit a 14 dB
      // pad"; retyping the only ONT deleted the customer from /budget and the BOM the same way.
      // A different kind of node is a remove and an add. The same value echoed back is not a change,
      // so a writer that sends the whole node keeps working.
      if (patch.type !== undefined && patch.type !== node.type) {
        // The type is quoted, never spliced after an article: `'is a ' + 'olt'` reads `is a olt`, and
        // two of the five node kinds (`olt`, `ont`) are the two a planner meets first. `network.trace`
        // already answers `has type "olt", not "ont"` for the same reason, so a caller reading either
        // sentence sees one wording.
        return fail('node "' + node.id + '" has type "' + node.type + '", not "' + String(patch.type) +
          '" - update-node cannot change the type of a node; patch takes name, model, lat, lon and ratio, and a node of another kind is a remove and an add');
      }
      // The pair as the patch would leave it, not just the keys it names: setting one axis of an
      // unplaced node is the same half an `add-node` refuses, and `lng` here is a patch that moves
      // nothing. `{ lat: null, lon: null }` is still how a node is taken off the map. A patch that
      // does not touch a coordinate is not asked about the pair, so a legacy half can still be
      // renamed - `validate` is what names it, and `{ lon }` is how it is fixed.
      if (patch.lat !== undefined || patch.lon !== undefined || patch.lng !== undefined) {
        const placedFault = placementProblem({
          lat: patch.lat !== undefined ? patch.lat : node.lat,
          lon: patch.lon !== undefined ? patch.lon : node.lon,
          lng: patch.lng
        }, 'node "' + node.id + '"');
        if (placedFault) return fail(placedFault);
      }
      for (const key of ['name', 'model', 'lat', 'lon', 'ratio']) {
        if (patch[key] !== undefined) node[key] = patch[key];
      }
      next.history = snapshot(project, operation.op + ' ' + node.id, o.now);
      next.updatedAt = nowIso(o.now);
      return { project: next };
    }

    case 'move-node': {
      const idFault = opIdProblem(operation, 'move-node', 'node to move');
      if (idFault) return fail(idFault);
      const node = next.nodes.find(function (n) { return n.id === operation.id; });
      if (!node) return fail(network.unknownNodeProblem(operation.id));
      // A move is a placement too: `lat: 999` was stored and read back as an invalid latitude only
      // on the next `GET`, so the edit that made it answered 200. It is also the op a map drag
      // calls, so it meets the two shapes `add-node` and `update-node` already name - a longitude
      // under `lng`, and half a pair - and it used to answer both with "move-node.lon ... got
      // undefined": the axis the caller never wrote, never the key they did. `placementProblem`
      // carries the range checks under the same `move-node.lat` label, and the coordinate check
      // after it keeps `{ lat: null, lon: null }` a refusal here, since a move is not the op that
      // unplaces a node (`update-node` is).
      const pairFault = placementProblem({ lat: operation.lat, lon: operation.lon, lng: operation.lng },
        'move-node', 'node "' + node.id + '"');
      if (pairFault) return fail(pairFault);
      // A move that names neither axis is not a bad coordinate - there is no coordinate. The check
      // below answered it `move-node.lat must be a number between -90 and 90, got undefined`: a
      // value the caller never wrote, and no field named as the thing missing. `operation.id is
      // required` and `span.from and span.to are required` are that sentence for that mistake, and
      // this is the same one. An explicit `null` pair keeps the coordinate sentence, because the
      // caller did write it - and stays a refusal, since a move is not the op that unplaces a node
      // (`update-node` is; its `{ lat: null, lon: null }` is the way off the map).
      if (operation.lat === undefined && operation.lon === undefined) {
        return fail('move-node.lat and move-node.lon are required - a move places a node at both ' +
          'axes; to take a node off the map send update-node with { "lat": null, "lon": null }');
      }
      const movedFault = coordinateProblem('move-node.lat', operation.lat, LAT_LIMIT) ||
        coordinateProblem('move-node.lon', operation.lon, LON_LIMIT);
      if (movedFault) return fail(movedFault);
      next.history = snapshot(project, operation.op + ' ' + node.id, o.now);
      node.lat = operation.lat;
      node.lon = operation.lon;
      next.updatedAt = nowIso(o.now);
      return { project: next };
    }

    case 'remove-node': {
      const idFault = opIdProblem(operation, 'remove-node', 'node to remove');
      if (idFault) return fail(idFault);
      const exists = next.nodes.some(function (n) { return n.id === operation.id; });
      if (!exists) return fail(network.unknownNodeProblem(operation.id));
      next.history = snapshot(project, operation.op + ' ' + operation.id, o.now);
      next.nodes = next.nodes.filter(function (n) { return n.id !== operation.id; });
      next.spans = next.spans.filter(function (s) { return s.from !== operation.id && s.to !== operation.id; });
      next.updatedAt = nowIso(o.now);
      return { project: next };
    }

    case 'remove-span': {
      const idFault = opIdProblem(operation, 'remove-span', 'span to remove');
      if (idFault) return fail(idFault);
      const exists = next.spans.some(function (s) { return s.id === operation.id; });
      // The node sentence's renderer, for the span list: `{ id: {} }` used to answer
      // `unknown span "[object Object]"` - see `network.unknownSpanProblem`.
      if (!exists) return fail(network.unknownSpanProblem(operation.id));
      next.history = snapshot(project, operation.op + ' ' + operation.id, o.now);
      next.spans = next.spans.filter(function (s) { return s.id !== operation.id; });
      next.updatedAt = nowIso(o.now);
      return { project: next };
    }

    case 'rename': {
      // A name is a string or it is absent - the rule `createProject` and `PUT` keep (#129) - and this
      // op was the way around it: `String(name).trim()` turned `{ name: {} }` into "[object Object]"
      // and the printed plan titled itself with it. The trim stays for a real name.
      if (operation.name === undefined || operation.name === null) return fail('rename needs a name');
      const nameFault = network.nameProblem(operation.name);
      if (nameFault) return fail(nameFault);
      // A run of spaces is a name this op has refused since #129, but as `rename needs a name` - the
      // sentence for a field that was not sent, for a field the caller sent. The create and `PUT`
      // stored the same value; the sentence now quotes it, and the three doors share it.
      const blankFault = network.blankProjectNameProblem(operation.name);
      if (blankFault) return fail(blankFault);
      if (!operation.name.trim()) return fail('rename needs a name');
      next.history = snapshot(project, operation.op, o.now);
      next.name = operation.name.trim();
      next.updatedAt = nowIso(o.now);
      return { project: next };
    }

    default:
      return fail(unknownOpProblem(operation.op));
  }
}

/**
 * Replace the whole plant, as one edit with one undo step.
 *
 * Auto-design produces nodes and spans wholesale; applying them through `add-node` fifty times would
 * fill the undo history with the machinery and leave the user pressing undo for a minute to get back
 * to the design they had. One operation, one step.
 */
function replacePlant(project, plant, opts) {
  const o = opts || {};
  if (!project) return { error: 'no project' };
  if (!plant || !Array.isArray(plant.nodes) || !Array.isArray(plant.spans)) {
    return { error: 'replacePlant needs a plant with nodes and spans' };
  }
  // The snapshot below appends to the history; a string history made `concat` answer
  // `x[object Object]` and saved it, so an applied design could corrupt a project it was applied to.
  const historyIssue = historyProblem(project);
  if (historyIssue) return { error: historyIssue };
  // The plant is what this writer owns; the rest of the row is the caller's (gh#795).
  const next = carriedFields(project);
  next.id = project.id;
  next.name = project.name;
  next.createdAt = project.createdAt;
  next.updatedAt = nowIso(o.now);
  next.nodes = JSON.parse(JSON.stringify(plant.nodes));
  next.spans = JSON.parse(JSON.stringify(plant.spans));
  next.history = snapshot(project, 'replace-plant', o.now);
  next.version = project.version || 1;
  return { project: next };
}

/**
 * Record a whole-project write as one undo step.
 *
 * `PUT /api/projects/:id` is an edit - it is the endpoint the UI's name field calls on every rename -
 * but it wrote the merged project straight to disk without appending the state it replaced. The next
 * `/undo` then skipped the write and popped an older entry: measured on main at 69f6719 over a socket,
 * create `{name:"alpha", olt}`, `PUT {name:"beta"}`, `POST /undo` answered name `alpha` with **no
 * nodes** - the rename the user made and the OLT they created both taken back by one click, and
 * `undone` naming the old `add-node`. `docs/API.md` calls `/undo` "take back the last edit" and
 * `docs/SPEC.md` section 7 calls history "one entry per edit", so a write that skips the list is the
 * edit that goes missing.
 *
 * The entry holds the state *before* the write (`cloneState(previous)`), which is what every other
 * entry holds: `apply` snapshots the project it was handed. It is appended to the history the next
 * project carries, so a body that posts an explicit history keeps it and gains this step; the 50-entry
 * cap is the same one `snapshot` applies.
 */
function recordEdit(previous, next, label, opts) {
  const o = opts || {};
  if (!previous || !next) throw new TypeError('recordEdit needs the project before and after the write');
  const historyIssue = historyProblem(next);
  if (historyIssue) throw new TypeError(historyIssue);
  const history = (Array.isArray(next.history) ? next.history : []).concat([{
    at: nowIso(o.now),
    op: label,
    state: cloneState(previous)
  }]);
  return Object.assign({}, next, { history: history.slice(Math.max(0, history.length - MAX_HISTORY)) });
}

/** Take back the last edit. Returns `{ project, undone }`; the oldest state falls off at 50.
 * A project whose `history` is not the list of entries this engine writes is refused with a
 * TypeError naming the field (`historyProblem`) - the server answers it as a 400, because a
 * project file is the caller's JSON and a shape nothing can be restored from is their body. */
function undo(project) {
  const historyIssue = historyProblem(project);
  if (historyIssue) throw new TypeError(historyIssue);
  const history = (project.history || []).slice();
  if (!history.length) return { project: project, undone: null };
  const last = history.pop();
  // A history entry holds `{ name, nodes, spans }` only, so an undo has no recorded value for the
  // caller's own fields - carrying the current one is the only answer that does not delete them
  // (gh#795). The plant and the name come from the snapshot, which is what undo restores.
  const next = carriedFields(project);
  next.id = project.id;
  next.name = last.state.name;
  next.createdAt = project.createdAt;
  next.updatedAt = nowIso();
  next.nodes = last.state.nodes;
  next.spans = last.state.spans;
  next.history = history;
  next.version = project.version || 1;
  return { project: next, undone: last };
}

function check(project, registry) {
  const structural = network.validate(project, registry);
  const errors = structural.errors.slice();
  const warnings = structural.warnings.slice();
  if (!project.id) warnings.push('project has no id yet');
  return { ok: errors.length === 0, errors: errors, warnings: warnings };
}

function summary(project, registry) {
  return {
    id: project.id,
    name: project.name,
    updatedAt: project.updatedAt,
    // A list that is not a list has no entries, however many keys the object holds: the counts read
    // the list, and `validate` names the field (`nodes must be an array`). Reading `.length` off a
    // string made `nodes: "oops"` four nodes and `spans: "oops"` four spans.
    nodes: network.listOf(project, 'nodes').length,
    spans: network.listOf(project, 'spans').length,
    onts: network.listOf(project, 'nodes').filter(function (n) { return isEntry(n) && n.type === 'ont'; }).length,
    // The plant's own sum, not a second rule: `n + "100"` concatenates, so this line read two
    // hand-edited 100 m spans as 100100 m while `stats.routeM` beside it read 0 (both are under
    // `GET /api/projects/:id`'s `derived`). See `network.routeLengthM` - one definition.
    routeM: Math.round(network.routeLengthM(project) * 10) / 10,
    capacity: registry ? network.capacity(project, registry) : null
  };
}

module.exports = {
  MAX_HISTORY: MAX_HISTORY,
  createProject: createProject,
  apply: apply,
  replacePlant: replacePlant,
  recordEdit: recordEdit,
  undo: undo,
  historyProblem: historyProblem,
  plantKeyProblem: plantKeyProblem,
  mergeFieldProblem: mergeFieldProblem,
  mergeNameProblem: mergeNameProblem,
  stampedFieldProblem: stampedFieldProblem,
  check: check,
  summary: summary,
  nextId: nextId
};
