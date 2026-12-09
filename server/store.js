'use strict';
/**
 * Project persistence: one JSON file per project under `GF_DATA` (default `data/`).
 *
 * The directory is user work, not source, so it is gitignored. Writes go through a temp file and a
 * rename, because a half-written JSON file is a project the user cannot open - and the app is a
 * planner, so the design in that file may be a week of survey.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_DATA_DIR = path.join(__dirname, '..', 'data');

/**
 * The id a project is addressed by: the name of its file, and nothing narrower than that.
 *
 * `withFileId` below makes one rule for the whole store - "a file is addressed by the name it
 * already has" - but this guard was written for the ids `newId()` mints and read every other name as
 * an attack: `[a-z0-9-]{4,64}` refused the space and capital in `Barrio Norte.json`, the name a copy
 * makes in the Windows file manager, so the picker listed a row (`listProjects` reads the directory)
 * that no door could open (`GET /api/projects/Barrio%20Norte` answered `404 no such endpoint`). The
 * id is therefore any **one file name**: what has to be refused is what makes a name stop being one
 * name - a separator, a control character, or a value that is not a name at all - not the characters
 * a user is free to type.
 *
 * Refused, and why:
 *
 *   `/` `\` and U+0000-U+001F  a separator or a control character is a path, not a name;
 *   `.` `..`                     the two directory entries `path.join` resolves away;
 *   leading/trailing space or dot  Windows opens the trimmed name, so `foo.` and `foo` are one file
 *                                on the host that wrote it and two names here - one of them a lie;
 *   `< > : " | ? *`              characters the host refuses in a file name (a project file was made
 *                                by a file manager, so a name it cannot make is not a project id);
 *   `CON`, `PRN`, `COM1` ...      device names Windows reserves: `CON.json` is not a file on Windows.
 *
 * `#` and `%` stay: they are legal names, and a client that puts a name in a URL is expected to
 * percent-encode it - the server decodes the path before this guard sees it.
 */
const ID_MAX_CHARS = 200;
const ID_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * True when a name holds a control character or a path separator, either direction.
 *
 * Spelled as character codes rather than a regex class: a class that has to escape the forward
 * slash and the backslash beside the control range is a line nobody can read back, and those two
 * separators are the whole rule. A name is one path segment; a control character never was one.
 */
function hasControlOrSeparator(s) {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 32) return true;
    if (code === 47 || code === 92) return true;
  }
  return false;
}

function isProjectId(value) {
  const s = String(value === undefined || value === null ? '' : value);
  if (!s || s.length > ID_MAX_CHARS) return false;
  if (hasControlOrSeparator(s)) return false;
  if (/[<>:"|?*]/.test(s)) return false;
  if (s === '.' || s === '..') return false;
  if (/^[ .]/.test(s) || /[ .]$/.test(s)) return false;
  if (ID_DEVICE.test(s)) return false;
  return true;
}

function dataDir() {
  return process.env.GF_DATA || DEFAULT_DATA_DIR;
}

function projectsDir(root) {
  return path.join(root || dataDir(), 'projects');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/**
 * A stored list entry that can be read as a node or a span.
 *
 * The same guard `engine/network.js` carries: a project file may hold `null` where an object belongs
 * (a hand edit, a merge), `validate` names that entry by position, and every reader skips it. This
 * one did not, so `node.type` on the `null` threw inside the JSON.parse loop below and the catch
 * labelled the whole file `(unreadable) <id>.json` with a TypeError for a message - a project that
 * `GET /api/projects/:id` opens and refuses by name was drawn in the picker as a corrupt file, with
 * the name the user recognises replaced by the filename.
 */
function isEntry(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * A project list, read as the list it is.
 *
 * `nodes: {}` or `spans: "oops"` is a fault `validate` names by field, not a file the picker should
 * call unreadable: `.filter` on the object threw into the catch below, and the project the user
 * recognises was drawn as "(unreadable) <id>.json" with a TypeError for a name. The list entry skips
 * an entry it cannot read (`isEntry`); this skips a list it cannot read, and the project opens with
 * the named fault on its own page.
 */
function listOf(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * A file whose whole content is not a project - and the sentence that says so.
 *
 * `listOf` and `isEntry` above guard the lists and entries *inside* a file. One level up is the
 * value `JSON.parse` returns for the file itself, and that value was trusted: measured on main at
 * 8802b98, a `data/projects/x.json` holding `null` (an interrupted save, an editor writing an empty
 * buffer) answered `GET /api/projects/x` with `500 Cannot read properties of null (reading 'id')`,
 * a JSON array holding a project answered `200 {"0":1,"1":2,"derived":{...}}` - the array's indices
 * spread into a project object - and a file holding `"glassforge"` answered `200` with `{"0":"g",...}`,
 * five "nodes" in a project with no plant. In the picker those last two were rows with no id, no
 * name and no `error` field: nothing said the file was wrong.
 *
 * A project file is user work, so a fault in it is a sentence naming what the file holds and what a
 * project is - docs/API.md reserves the `500` for the server breaking. The readers that compose the
 * sentence are `readProject` (which refuses the file) and `listProjects` (which labels the row
 * `(unreadable)`), so the picker, the detail, the printed plan and every `/ops` edit agree.
 */
function projectProblem(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return 'does not hold a project - a project is a JSON object with an id, nodes and spans, and ' +
      'this file holds ' + shapeOf(value);
  }
  // An object root is a project root, and the plant inside it is `nodes` + `spans`. A file carrying
  // neither list - a GeoJSON export dropped in the data directory, a saved API error - is still an
  // object, and it used to be read as a project: `GET /api/projects/<id>` answered 200 for a body
  // with no `nodes` or `spans` at all, `/print/project/<id>` printed a plant with none, and the
  // picker drew a row with no name and no error. That is the blank row a `null`, an array and a bare
  // string were already refused for, one shape further out (`{"type":"FeatureCollection",...}`
  // measured exactly so). One list is enough to be a project with a fault the validator names
  // (`spans must be an array`), so the rule is "no plant list at all" - never "not a clean plant",
  // which would refuse the half-written files `/ops` can still repair.
  if (!Array.isArray(value.nodes) && !Array.isArray(value.spans)) {
    return 'does not hold a project - a project is a JSON object with an id, nodes and spans, and ' +
      'this file holds an object with neither a "nodes" nor a "spans" list';
  }
  return null;
}

/**
 * The sentence both readers of one file answer with when its root is not a project.
 *
 * `readProject` and the picker row describe the same fault, and docs/API.md says the row carries
 * "that sentence". Built in two places they drifted: the row began at "does not hold a project",
 * a clause naming no file, where the door answered `the project file "x.json" does not hold a
 * project`. One fault, one sentence, two readers.
 */
function notProjectProblem(file, rootProblem) {
  return 'the project file "' + file + '" ' + rootProblem;
}

/** How a value looks in that sentence: `null`, `an array`, `a string`, `the number 42`. */
function shapeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'an array';
  if (typeof value === 'string') return 'a string';
  if (typeof value === 'number') return 'the number ' + value;
  if (typeof value === 'boolean') return 'the value ' + value;
  return typeof value;
}

/**
 * A file the parser cannot read is a file that does not hold a project.
 *
 * `projectProblem` below reads the value `JSON.parse` returns, so it never sees a file the parser
 * throws on: the `SyntaxError` escaped both readers. Measured on main at 8854ce5, a
 * `projects/trunc1.json` holding `{"id": "trunc1", "name": "Week 42` (a hand edit saved mid-string)
 * answered `GET /api/projects/trunc1` `404 {"error":"Expected property name or '}' in JSON at
 * position 1 (line 1 column 2)"}` - the status right, the sentence not: no file named, nothing said
 * about what a project is, no way out, and the engine's own wording in a page a person reads.
 *
 * Bad bytes are the same fault as a bad root (a `null` from an interrupted save), so they take the
 * same sentence; the parser's position is kept because where a file stopped being JSON is the one
 * thing a parser knows that the store does not. `file` is the name on disk.
 */
function notJsonProblem(file, err) {
  return 'the project file "' + file + '" does not hold a project - a project is a JSON object with ' +
    'an id, nodes and spans, and this file is not JSON: ' + err.message;
}

/** The picker row for a file that cannot be opened: named, labelled, and carrying the sentence. */
/**
 * The id of a stored project is the name of its file.
 *
 * The store is addressed by file name: `readProject(id)` opens `<id>.json`, `removeProject` deletes
 * that file, and `/undo` has written the file's name back onto a project since it learned to undo a
 * hand edit. A file that holds a plant but no `id` - a copy made by hand, an export that dropped the
 * field, a merge that kept only the plant - was read as-is, and the three readers then described one
 * file three ways. Measured over the real server against the same valid PON with its `id` line
 * deleted:
 *
 *   GET  /api/projects             a row with no `id` and no `error` field: the picker has nothing
 *                                  to open, which is the failure `projectProblem` above exists to
 *                                  prevent;
 *   GET  /api/projects/noid1       a project whose own `id` is missing;
 *   POST /api/projects/noid1/ops   500 `project.id is required before saving` - a 500, which
 *                                  docs/API.md reserves for the server breaking, for a file the
 *                                  user can fix.
 *
 * The plant is not corrupt, so this is not a fault to label `(unreadable)`: the file's name is the
 * identity every door already uses, and reading it as the project's id makes the picker, the
 * detail, `/ops` and the printed plan agree without touching the plant.
 *
 * That covers a file whose `id` disagrees with its name too - a copy made by hand, a rename in the
 * file manager, two exports of one estate. Keeping the stated id was the one state that broke the
 * picker: measured over the real server with `copied.json` holding `"id": "original"`,
 * `GET /api/projects` listed `original` - the row a planner clicks - while
 * `GET /api/projects/original` answered `404 no project with id "original"`. A project on the list
 * that cannot be opened, for a plant that is entirely valid. A file is never renamed by being read;
 * it is addressed by the name it already has, so the name is the id.
 */
function withFileId(project, file) {
  const id = String(file).replace(/\.json$/, '');
  // The same value for a file that agrees with itself, so a healthy read is not rebuilt. A stated
  // id that differs - or a non-string one a hand edit wrote - is replaced by the name, never
  // trusted: `writeProject` refuses an id that is not a slug, so a number or `Barrio Norte` in the
  // bytes is a file its own `/ops` could not save under.
  if (project.id === id) return project;
  return Object.assign({}, project, { id: id });
}

function unreadableRow(file, sentence) {
  return { id: file.replace(/\.json$/, ''), name: '(unreadable) ' + file, error: sentence };
}

function safeId(id) {
  const s = String(id === undefined || id === null ? '' : id);
  if (!isProjectId(s)) throw new Error('invalid project id "' + s + '"');
  return s;
}

function newId() {
  const stamp = Date.now().toString(36);
  const rand = Math.floor(Math.random() * 46656).toString(36).padStart(3, '0');
  return 'p' + stamp + rand;
}

function projectPath(id, root) {
  return path.join(projectsDir(root), safeId(id) + '.json');
}

function listProjects(root) {
  const dir = projectsDir(root);
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    // A name no door can address is not a row. `isProjectId` refuses a separator, a control
    // character and the names the host reserves, so the row would be a project the picker draws and
    // every endpoint answers `no such endpoint` for - the same failure `withFileId` exists to
    // prevent, from the other side. Such a name cannot be made on Windows (where a `:`, a `?` or
    // `CON` never reached the disk) and is a hand edit elsewhere; the file itself is untouched, and
    // renaming it to a name a file may have puts it back on the list.
    if (!isProjectId(file.slice(0, -'.json'.length))) continue;
    // Read, parse, then read the value: three faults that answer three sentences. A file the
    // server cannot open at all is a disk fault, not a project whose bytes are "not JSON".
    let bytes;
    try {
      bytes = fs.readFileSync(path.join(dir, file), 'utf8');
    } catch (err) {
      out.push(unreadableRow(file, err.message));
      continue;
    }
    let parsed;
    try {
      parsed = JSON.parse(bytes);
    } catch (err) {
      out.push(unreadableRow(file, notJsonProblem(file, err)));
      continue;
    }
    try {
      // The file's root is the value a project is; a `null`, an array or a bare string is the
      // fault named here rather than a row the picker draws with no id and no error.
      const rootProblem = projectProblem(parsed);
      if (rootProblem) throw new Error(notProjectProblem(file, rootProblem));
      // Readable entries only: a `null` among the nodes is a fault `validate` names by position, not
      // a node, and counting it as one plus crashing on its `.type` are the same mistake twice.
      // The row is addressed by the id a reader will open, so a file with no `id` of its own is
      // listed under its name - a row with no id is a project the picker cannot open.
      const project = withFileId(parsed, file);
      const nodes = listOf(project.nodes).filter(isEntry);
      out.push({
        id: project.id,
        name: project.name,
        updatedAt: project.updatedAt,
        nodes: nodes.length,
        spans: listOf(parsed.spans).filter(isEntry).length,
        onts: nodes.filter(function (n) { return n.type === 'ont'; }).length
      });
    } catch (err) {
      out.push(unreadableRow(file, err.message));
    }
  }
  return out.sort(function (a, b) { return String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')); });
}

function readProject(id, root) {
  const file = projectPath(id, root);
  if (!fs.existsSync(file)) {
    const err = new Error('no project with id "' + id + '"');
    err.code = 'ENOENT';
    throw err;
  }
  // The bytes are read outside the parse guard: a file the server cannot open is a disk fault, not a
  // project the sentence below describes.
  const bytes = fs.readFileSync(file, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(bytes);
  } catch (err) {
    const bad = new Error(notJsonProblem(safeId(id) + '.json', err));
    bad.code = 'ENOTPROJECT';
    throw bad;
  }
  // Refused by name, so the detail, the printed plan and every edit answer one sentence about the
  // file instead of a 500 out of a reader that expected an object.
  const rootProblem = projectProblem(parsed);
  if (rootProblem) {
    const err = new Error(notProjectProblem(safeId(id) + '.json', rootProblem));
    err.code = 'ENOTPROJECT';
    throw err;
  }
  // A stored project's id is its file's name (see `withFileId`): a file that holds the plant but no
  // `id` answered `/ops` with a 500 asking for the field the file's name already supplies.
  return withFileId(parsed, safeId(id) + '.json');
}

function writeProject(project, root) {
  if (!project || !project.id) throw new Error('project.id is required before saving');
  const file = projectPath(project.id, root);
  ensureDir(projectsDir(root));
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(project, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return project;
}

function removeProject(id, root) {
  const file = projectPath(id, root);
  if (!fs.existsSync(file)) {
    const err = new Error('no project with id "' + id + '"');
    err.code = 'ENOENT';
    throw err;
  }
  fs.unlinkSync(file);
  return { id: id, removed: true };
}

module.exports = {
  DEFAULT_DATA_DIR: DEFAULT_DATA_DIR,
  dataDir: dataDir,
  projectsDir: projectsDir,
  newId: newId,
  safeId: safeId,
  listProjects: listProjects,
  readProject: readProject,
  writeProject: writeProject,
  removeProject: removeProject
};
