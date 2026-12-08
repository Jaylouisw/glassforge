'use strict';
// A KMZ is a zip, and on a Mac it is usually not only the drawing: Finder's "Compress", or
// `zip -r estate.kmz estate/`, adds an AppleDouble companion for every file - `__MACOSX/._doc.kml`,
// a binary resource fork whose name ends in `.kml`. The reader picked an entry by its extension
// alone, so it read the fork instead of the drawing: on this engine a two-entry archive answered
// `not a KML document: no <kml> root element`, and `POST /api/import/kml` answered that as a 400 -
// a refusal that blames a file which is intact. Measured on main at e4e0d59: the same drawing as a
// plain `doc.kml` KMZ parsed one street; zipped beside its AppleDouble it parsed nothing and was
// refused.
//
// The rule is by name, not by content: an entry under `__MACOSX/` or with a `._` basename is the
// archive's bookkeeping, never the document. A KMZ that names `doc.kml` - the name OGC 12-007 gives
// the main document - is read from it even when another `.kml` sits beside it.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { test, assert, throws, done } = require('./harness');
const kml = require('../engine/kml');
const { createServer } = require('../server/index');

const DRAWING = '<?xml version="1.0" encoding="UTF-8"?>' +
  '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Barrio Norte</name>' +
  '<Placemark><name>Main St</name><LineString><coordinates>' +
  '-0.1000,51.5000,0 -0.1010,51.5000,0</coordinates></LineString></Placemark>' +
  '</Document></kml>';

const LEGEND = '<?xml version="1.0" encoding="UTF-8"?>' +
  '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>legend</name>' +
  '<Placemark><name>Legend edge</name><LineString><coordinates>' +
  '-0.5,51.4,0 -0.51,51.4,0</coordinates></LineString></Placemark>' +
  '</Document></kml>';

// An AppleDouble file is a 4-byte magic, a 2-byte version, the 16-byte "Mac OS X" filler and the
// resource fork behind it. The bytes are never parsed - only the name matters here - but a reader
// that skips the entry must skip a real one, so it is written as the header macOS writes.
const APPLEDOUBLE = Buffer.concat([
  Buffer.from([0x00, 0x05, 0x16, 0x07, 0x00, 0x02, 0x00, 0x00]),
  Buffer.from('Mac OS X        ', 'utf8'),
  Buffer.alloc(40, 0),
  Buffer.from('resource fork, not a drawing', 'utf8')
]);

/**
 * A zip of stored (method 0) entries - enough for the reader under test, which inflates method 8
 * separately, and small enough to keep the fixture readable. Offset is patched per entry because a
 * central-directory record has to know where its local header is.
 */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);              // method 0: stored
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 10);           // method 0
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);      // where this entry's local header starts
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(directory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat(locals.concat([directory, eocd]));
}

test('a KMZ zipped on a Mac reads doc.kml, not the __MACOSX AppleDouble beside it', function () {
  // The fork sorts ahead of the drawing, so extension-order selection reads it first - the shape
  // that refused a good file.
  const buf = zip([
    { name: '__MACOSX/._doc.kml', data: APPLEDOUBLE },
    { name: 'doc.kml', data: DRAWING }
  ]);
  const parsed = kml.parseKmz(buf);
  assert.strictEqual(parsed.name, 'Barrio Norte', 'the drawing, not the fork, is parsed');
  assert.strictEqual(parsed.placemarks.length, 1);
  assert.strictEqual(parsed.unsupported, 0);
});

test('an AppleDouble stored beside its file, not under __MACOSX, is skipped too', function () {
  const buf = zip([
    { name: '._estate.kml', data: APPLEDOUBLE },
    { name: 'estate.kml', data: DRAWING }
  ]);
  const parsed = kml.parseKmz(buf);
  assert.strictEqual(parsed.placemarks.length, 1);
});

test('a KMZ whose only .kml name is an AppleDouble fork is refused as having no drawing', function () {
  // It is not "not a KML document" - there is no document in it. The sentence names the state the
  // caller can act on: the archive was made from a folder with no KML in it.
  throws(function () { kml.parseKmz(zip([{ name: '__MACOSX/._doc.kml', data: APPLEDOUBLE }])); },
    'no .kml file');
});

test('a KMZ with two drawings reads doc.kml, the name the KML convention gives the main document', function () {
  // OGC 12-007: the archive contains one KML file named doc.kml. `legend.kml` sorts first, so this
  // pins the preference rather than the order.
  const buf = zip([
    { name: 'legend.kml', data: LEGEND },
    { name: 'doc.kml', data: DRAWING }
  ]);
  const parsed = kml.parseKmz(buf);
  assert.strictEqual(parsed.name, 'Barrio Norte');
  assert.strictEqual(parsed.placemarks.length, 1, 'the legend is not imported beside it');
});

// The refusal was user-facing: a planner who zipped a KMZ on a Mac and imported it got the 400 that
// described their drawing as broken. Drive the endpoint they actually use.
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'glassforge-kmz-appledouble-'));
const server = createServer({ dataRoot: dataRoot });
let base = null;

function upload(buffer) {
  return new Promise(function (resolve, reject) {
    const req = http.request(base + '/api/import/kml', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/vnd.google-earth.kmz',
        'Content-Length': buffer.length
      }
    }, function (res) {
      const chunks = [];
      res.on('data', function (c) { chunks.push(c); });
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (err) { /* the refusal is JSON, the plan is HTML */ }
        resolve({ status: res.statusCode, body: json, text: text });
      });
    });
    req.on('error', reject);
    req.end(buffer);
  });
}

async function main() {
  await new Promise(function (resolve) { server.listen(0, '127.0.0.1', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;

  const mac = zip([
    { name: '__MACOSX/._doc.kml', data: APPLEDOUBLE },
    { name: 'doc.kml', data: DRAWING }
  ]);
  const answer = await upload(mac);
  test('POST /api/import/kml reads a Mac-made KMZ instead of refusing the drawing', function () {
    assert.strictEqual(answer.status, 200, answer.text.slice(0, 200));
    assert.strictEqual(answer.body.name, 'Barrio Norte');
    assert.strictEqual(answer.body.routes.length, 1, 'one street, imported');
    assert.ok(answer.body.routeM > 50, 'two thousandths of a degree is over 50 m, got ' + answer.body.routeM);
  });

  await new Promise(function (resolve) { server.close(resolve); });
  fs.rmSync(dataRoot, { recursive: true, force: true });
  done();
}

main().catch(function (err) {
  console.error('FAIL suite crashed: ' + (err && err.stack ? err.stack : err));
  require('./harness').state.failed++;
  try { server.close(); } catch (e) { /* already closed */ }
  done();
  process.exitCode = 1;
});
