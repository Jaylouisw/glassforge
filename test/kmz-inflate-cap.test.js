'use strict';
// A KMZ is a zip, and a zip entry states how big it will be once inflated - a figure the reader
// used to read and then not use. `POST /api/import/kml` and `/api/import/network` accept up to
// MAX_UPLOAD_BYTES (25 MiB) of body, and text deflates about 1000:1, so a 25 MiB upload could ask
// this single-threaded server to allocate gigabytes: measured on main, a 150 MiB document deflated
// to 149 KiB and inflated again in 104 ms, and `Buffer.toString` refuses past 512 MiB anyway - the
// caller's file is then answered with Node's own sentence, not this engine's.
//
// The rule is one figure: an entry may inflate to 64 MiB, and past that the upload is refused by
// name before the document is read. The cap is on the entry that is read, not on the archive, so a
// KMZ that ships a large image or overlay beside `doc.kml` still imports.
const { test, assert, throws, done } = require('./harness');
const zlib = require('zlib');
const kml = require('../engine/kml');

const DRAWING = '<?xml version="1.0" encoding="UTF-8"?>' +
  '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Barrio Norte</name>' +
  '<Placemark><name>Main St</name><LineString><coordinates>' +
  '-0.1000,51.5000,0 -0.1010,51.5000,0</coordinates></LineString></Placemark>' +
  '</Document></kml>';

/**
 * A zip whose entries are deflated (method 8) unless they say `method: 0`.
 *
 * `declared` is the uncompressed figure the central directory states, and it is deliberately
 * settable: a writer that streams an entry leaves it 0 and fills it in with a data descriptor, so a
 * reader cannot trust it, and the case under test is a directory that states one figure while the
 * data inflates to another.
 */
function zip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, 'utf8');
    const stored = entry.method === 0;
    const data = stored ? raw : zlib.deflateRawSync(raw);
    const declared = entry.declared === undefined ? (stored ? raw.length : raw.length) : entry.declared;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(declared, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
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

test('a KMZ entry that declares more than the cap is refused by name, before it is inflated', function () {
  // 1 GiB declared on a 30-byte payload: the refusal must come from the figure, not from trying.
  // Nothing here allocates a gigabyte, which is the point - the guard reads the directory.
  const buf = zip([{ name: 'doc.kml', data: DRAWING, declared: 1024 * 1024 * 1024 }]);
  throws(function () { kml.parseKmz(buf); }, 'declares');
  throws(function () { kml.parseKmz(buf); }, '64 MiB');
  throws(function () { kml.parseKmz(buf); }, 'doc.kml');
});

test('a KMZ entry with no stated size that inflates past the cap is refused, not expanded', function () {
  // The directory says 0 - what a streaming writer leaves behind - so the only defence left is the
  // inflater's own output limit. 65 MiB of spaces compresses to about 65 KiB: a planner's 25 MiB
  // upload can carry this file a hundred times over.
  const buf = zip([{ name: 'doc.kml', data: Buffer.alloc(65 * 1024 * 1024, 0x20), declared: 0 }]);
  assert.ok(buf.length < 25 * 1024 * 1024, 'the archive is an ordinary upload size (' + buf.length + ' bytes)');
  throws(function () { kml.parseKmz(buf); }, 'inflates past');
  throws(function () { kml.parseKmz(buf); }, '64 MiB');
});

test('a large entry beside doc.kml does not refuse the drawing', function () {
  // The cap is the read entry's, not the archive's: a KMZ that carries a big overlay is still a
  // drawing. `doc.kml` here is small and the second entry declares 1 GiB.
  const buf = zip([
    { name: 'overlay.png', data: Buffer.alloc(64, 0x89), declared: 1024 * 1024 * 1024 },
    { name: 'doc.kml', data: DRAWING }
  ]);
  const parsed = kml.parseKmz(buf);
  assert.strictEqual(parsed.name, 'Barrio Norte');
  assert.strictEqual(parsed.placemarks.length, 1);
});

test('a stored entry larger than the cap is refused too', function () {
  // Method 0 states its size as its own length; the same figure bounds it. The data is not built -
  // the declaration is the whole test - so the fixture stays small.
  const buf = zip([{ name: 'doc.kml', data: DRAWING, method: 0, declared: 0x7fffffff }]);
  throws(function () { kml.parseKmz(buf); }, '64 MiB');
});

test('an ordinary deflated KMZ still parses', function () {
  const parsed = kml.parseKmz(zip([{ name: 'doc.kml', data: DRAWING }]));
  assert.strictEqual(parsed.name, 'Barrio Norte');
  assert.strictEqual(parsed.placemarks[0].geometry.coords.length, 2);
});

done();
