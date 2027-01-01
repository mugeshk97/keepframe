'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseWallClock, parseFilename, resolveDate } = require('../src/dates');
const { Library, summarize } = require('../src/library');

const utc = (...a) => Date.UTC(...a);
const tmp = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-viewer-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test('parses EXIF and ISO dates as wall clock, ignoring offsets', () => {
  assert.equal(parseWallClock('2024:05:01 10:11:12'), utc(2024, 4, 1, 10, 11, 12));
  assert.equal(parseWallClock('2024-05-01T23:11:12.5+09:00'), utc(2024, 4, 1, 23, 11, 12, 500));
  assert.equal(parseWallClock('0000:00:00 00:00:00'), null);
  assert.equal(parseWallClock('2024:02:31 10:00:00'), null);
  assert.equal(parseWallClock(undefined), null);
});

test('reads dates from common file names', () => {
  assert.equal(parseFilename('IMG_20240501_101112.jpg'), utc(2024, 4, 1, 10, 11, 12));
  assert.equal(parseFilename('IMG-20240501-WA0003.jpg'), utc(2024, 4, 1));
  assert.equal(parseFilename('Screenshot 2024-05-01 at 10.11.12.png'), utc(2024, 4, 1, 10, 11, 12));
  assert.equal(parseFilename('IMG_1234.HEIC'), null);
  assert.equal(parseFilename('IMG_20249901.jpg'), null);
});

test('capture date wins over file name, which wins over modified date', () => {
  const tags = { DateTimeOriginal: '2020:01:02 03:04:05', CreateDate: '2021:01:01 00:00:00' };
  assert.deepEqual(resolveDate(tags, 'IMG_20240501.jpg', 0), { time: utc(2020, 0, 2, 3, 4, 5), source: 'DateTimeOriginal' });
  assert.equal(resolveDate({}, 'IMG_20240501.jpg', 0).source, 'file name');
  assert.equal(resolveDate({}, 'a.jpg', 0).source, 'file modified date');
});

test('swaps dimensions for rotated photos and avoids repeating the make', () => {
  const stat = { mtimeMs: 0 };
  const j = summarize({ ImageWidth: 40, ImageHeight: 30, Orientation: 6, Make: 'Canon', Model: 'Canon R5' }, 'a.jpg', stat);
  assert.deepEqual([j.width, j.height, j.camera], [30, 40, 'Canon R5']);
  const h = summarize({ ImageWidth: 40, ImageHeight: 30, Rotation: 'Rotate 90 CW', Make: 'Apple', Model: 'iPhone 15' }, 'a.heic', stat);
  assert.deepEqual([h.width, h.height, h.camera], [30, 40, 'Apple iPhone 15']);
});

test('scan includes subfolders and unreadable metadata, skips other files, caches tags', async (t) => {
  const dir = tmp(t), data = tmp(t);
  fs.mkdirSync(path.join(dir, 'sub'));
  for (const f of ['a.jpg', 'sub/b.HEIC', 'bad.png', 'notes.txt', '._a.jpg']) fs.writeFileSync(path.join(dir, f), f);
  let reads = 0;
  const read = async (f) => { reads++; if (f.endsWith('bad.png')) throw new Error('corrupt'); return {}; };
  const seen = [];
  const result = await new Library(data, read).scan(dir, (b) => seen.push(...b.photos));
  assert.equal(result.total, 3);
  assert.deepEqual(seen.map((p) => p.name).sort(), ['a.jpg', 'b.HEIC', 'bad.png']);
  assert.equal(reads, 3);
  await new Library(data, read).scan(dir, () => {});
  assert.equal(reads, 4); // only the failed one is retried
});

test('favorites persist and are cleared when a photo is removed', async (t) => {
  const dir = tmp(t), data = tmp(t);
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'x');
  const open = async () => {
    const lib = new Library(data, async () => ({}));
    let photo;
    await lib.scan(dir, (b) => { photo = b.photos[0] || photo; });
    return { lib, photo };
  };
  const one = await open();
  one.lib.setMark([one.photo.id], 'favorite');
  const two = await open();
  assert.equal(two.photo.favorite, true);
  two.lib.remove([two.photo.id]);
  assert.equal((await open()).photo.favorite, false);
  assert.throws(() => two.lib.get('nope'), /Unknown photo/);
});

test('marks many photos at once, keeps one mark per photo, and persists', async (t) => {
  const dir = tmp(t), data = tmp(t);
  for (const f of ['a.jpg', 'b.jpg', 'c.jpg']) fs.writeFileSync(path.join(dir, f), f);
  const open = async () => {
    const lib = new Library(data, async () => ({}));
    const photos = [];
    await lib.scan(dir, (b) => photos.push(...b.photos));
    photos.sort((x, y) => x.name.localeCompare(y.name));
    return { lib, photos, marks: photos.map((p) => (p.favorite ? 'F' : '') + (p.rejected ? 'R' : '')) };
  };
  const { lib, photos: [a, b, c] } = await open();
  lib.setMark([a.id, b.id], 'favorite');
  lib.setMark([b.id, c.id], 'rejected');
  assert.deepEqual((await open()).marks, ['F', 'R', 'R']);
  lib.setMark([c.id], null);
  assert.throws(() => lib.setMark([a.id, 'nope'], 'rejected'), /Unknown photo/);
  assert.deepEqual((await open()).marks, ['F', 'R', '']);
  assert.throws(() => lib.setMark([a.id], 'other'), /Unknown mark/);
});

test('dates videos by local recording time, then by UTC creation time', () => {
  const iphone = resolveDate({ CreationDate: '2024-06-16T21:15:00+09:00', CreateDate: '2024:06:16 12:15:00' }, 'a.mov', 0, true);
  assert.deepEqual(iphone, { time: utc(2024, 5, 16, 21, 15), source: 'CreationDate' });
  const d = new Date(utc(2024, 5, 17, 20)); // the same instant on this computer's clock
  const local = utc(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
  assert.equal(resolveDate({ CreateDate: '2024-06-17T20:00:00Z' }, 'a.mp4', 0, true).time, local);
  assert.equal(resolveDate({ CreateDate: '2024-06-17T22:00:00+02:00' }, 'a.mp4', 0, true).time, local);
  assert.equal(resolveDate({ CreateDate: '1904:01:01 00:00:00' }, 'VID_20240501_101112.mp4', 0, true).source, 'file name');
});

test('pairs a Live Photo with its clip only when the identifiers match', async (t) => {
  const dir = tmp(t), data = tmp(t);
  const ids = { 'IMG_1.HEIC': 'A', 'IMG_1.MOV': 'A', 'IMG_2.HEIC': 'B', 'IMG_2.MOV': 'C', 'IMG_3.JPG': '', 'IMG_3.MOV': '' };
  for (const f of Object.keys(ids)) fs.writeFileSync(path.join(dir, f), f);
  const lib = new Library(data, async (f) => ({ ContentIdentifier: ids[path.basename(f)], Duration: '0:01:05' }));
  const seen = [];
  await lib.scan(dir, (b) => seen.push(...b.photos));
  seen.sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(seen.map((p) => p.name), ['IMG_1.HEIC', 'IMG_2.HEIC', 'IMG_2.MOV', 'IMG_3.JPG', 'IMG_3.MOV']);
  assert.deepEqual(seen.map((p) => p.live), [true, false, false, false, false]);
  assert.equal(seen[2].duration, 65);
  assert.equal(path.basename(lib.get(seen[0].id).live.file), 'IMG_1.MOV');
});

test('serves byte ranges for seeking', async (t) => {
  const { serveFile } = require('../src/serve');
  const file = path.join(tmp(t), 'v.mp4');
  fs.writeFileSync(file, '0123456789');
  const get = async (range) => {
    const r = await serveFile(file, 'video/mp4', { headers: new Headers(range ? { range } : {}) });
    return [r.status, r.headers.get('content-range'), await r.text()];
  };
  assert.deepEqual(await get(), [200, null, '0123456789']);
  assert.deepEqual(await get('bytes=2-4'), [206, 'bytes 2-4/10', '234']);
  assert.deepEqual(await get('bytes=7-'), [206, 'bytes 7-9/10', '789']);
  assert.deepEqual(await get('bytes=-3'), [206, 'bytes 7-9/10', '789']);
  assert.equal((await get('bytes=20-'))[0], 416);
});

test('moves without overwriting, keeping Live Photo names matched', async (t) => {
  const { moveTogether } = require('../src/move');
  const from = tmp(t), to = tmp(t);
  for (const f of ['a.HEIC', 'a.MOV']) fs.writeFileSync(path.join(from, f), `new ${f}`);
  fs.writeFileSync(path.join(to, 'a.MOV'), 'existing');
  const files = ['a.HEIC', 'a.MOV'].map((f) => path.join(from, f));
  const targets = await moveTogether(files, to);
  assert.deepEqual(targets.map((f) => path.basename(f)), ['a (1).HEIC', 'a (1).MOV']);
  assert.equal(fs.readFileSync(path.join(to, 'a.MOV'), 'utf8'), 'existing');
  assert.equal(fs.readFileSync(targets[1], 'utf8'), 'new a.MOV');
  assert.deepEqual(fs.readdirSync(from), []);
});

test('puts the photo back if its clip cannot be moved', async (t) => {
  const { moveTogether } = require('../src/move');
  const from = tmp(t), to = tmp(t);
  fs.writeFileSync(path.join(from, 'a.HEIC'), 'x');
  await assert.rejects(moveTogether([path.join(from, 'a.HEIC'), path.join(from, 'missing.MOV')], to));
  assert.deepEqual([fs.readdirSync(from), fs.readdirSync(to)], [['a.HEIC'], []]);
});

test('copies when files cannot be linked, keeping the modified date', async (t) => {
  const fsp = require('fs/promises');
  const { moveFile } = require('../src/move');
  const from = tmp(t), to = tmp(t), a = path.join(from, 'a.jpg'), b = path.join(to, 'a.jpg');
  t.mock.method(fsp, 'link', async () => { throw Object.assign(new Error('other drive'), { code: 'EXDEV' }); });
  fs.writeFileSync(a, 'photo');
  fs.utimesSync(a, 1000, 1000);
  await moveFile(a, b);
  assert.deepEqual([fs.existsSync(a), fs.readFileSync(b, 'utf8'), fs.statSync(b).mtimeMs], [false, 'photo', 1000000]);
  fs.writeFileSync(a, 'other');
  await assert.rejects(moveFile(a, b), { code: 'EEXIST' });
  assert.deepEqual([fs.readFileSync(a, 'utf8'), fs.readFileSync(b, 'utf8')], ['other', 'photo']);
});

test('marks follow moved photos, inside or outside the opened folder', async (t) => {
  const dir = tmp(t), out = tmp(t), data = tmp(t);
  for (const f of ['a.jpg', 'b.jpg']) fs.writeFileSync(path.join(dir, f), f);
  fs.mkdirSync(path.join(dir, 'best'));
  const scan = async (root) => {
    const lib = new Library(data, async () => ({}));
    const photos = [];
    await lib.scan(root, (b) => photos.push(...b.photos));
    return { lib, photos: photos.sort((x, y) => x.name.localeCompare(y.name)) };
  };
  const { lib, photos: [a, b] } = await scan(dir);
  lib.setMark([a.id, b.id], 'favorite');
  const targets = [path.join(dir, 'best', 'a.jpg'), path.join(out, 'b.jpg')];
  fs.renameSync(path.join(dir, 'a.jpg'), targets[0]);
  fs.renameSync(path.join(dir, 'b.jpg'), targets[1]);
  const still = lib.relocate([{ id: a.id, files: [targets[0]] }, { id: b.id, files: [targets[1]] }]);
  assert.deepEqual(still.map((p) => [p.name, p.favorite]), [['a.jpg', true]]);
  assert.deepEqual((await scan(dir)).photos.map((p) => [p.name, p.favorite]), [['a.jpg', true]]);
  assert.deepEqual((await scan(out)).photos.map((p) => [p.name, p.favorite]), [['b.jpg', true]]);
});

async function library(t, names) {
  const dir = tmp(t), data = tmp(t);
  for (const f of names) fs.writeFileSync(path.join(dir, f), f);
  const lib = new Library(data, async () => ({}));
  const photos = {};
  await lib.scan(dir, (b) => { for (const p of b.photos) photos[p.name] = p.id; });
  return { dir, data, lib, photos };
}

test('undo reverses marks one step at a time, each photo to its own earlier mark', async (t) => {
  const { lib, photos: p } = await library(t, ['a.jpg', 'b.jpg', 'c.jpg']);
  const marks = () => ['a.jpg', 'b.jpg', 'c.jpg'].map((n) => lib.markOf(lib.get(p[n]).file));
  lib.setMark([p['b.jpg']], 'favorite');
  lib.setMarks([[p['a.jpg'], 'favorite'], [p['b.jpg'], 'rejected'], [p['c.jpg'], 'rejected']]);
  assert.deepEqual(marks(), ['favorite', 'rejected', 'rejected']);
  const undone = await lib.undo();
  assert.equal(undone.changed.length, 3);
  assert.deepEqual(marks(), [null, 'favorite', null]);
  await lib.undo();
  assert.deepEqual(marks(), [null, null, null]);
  assert.equal(await lib.undo(), null);
});

test('undo puts moved photos back under their exact names, then undoes the earlier mark', async (t) => {
  const { moveAll, moveTogether } = require('../src/move');
  const { dir, lib, photos: p } = await library(t, ['a.jpg', 'b.jpg']);
  const out = tmp(t);
  fs.writeFileSync(path.join(out, 'a.jpg'), 'other');
  lib.setMark([p['a.jpg']], 'favorite');
  const [file] = await moveTogether([path.join(dir, 'a.jpg')], out);
  assert.deepEqual(lib.relocate([{ id: p['a.jpg'], files: [file] }]), []);
  const undone = await lib.undo(moveAll);
  assert.deepEqual(undone.restored.map((v) => [v.id, v.favorite]), [[p['a.jpg'], true]]);
  assert.deepEqual([fs.readdirSync(dir).sort(), fs.readdirSync(out)], [['a.jpg', 'b.jpg'], ['a.jpg']]);
  assert.equal((await lib.undo(moveAll)).changed[0].favorite, false);
});

test('undoing a move never overwrites a file that took the old name', async (t) => {
  const { moveAll, moveTogether } = require('../src/move');
  const { dir, lib, photos: p } = await library(t, ['a.jpg']);
  const [file] = await moveTogether([path.join(dir, 'a.jpg')], tmp(t));
  lib.relocate([{ id: p['a.jpg'], files: [file] }]);
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'newcomer');
  const undone = await lib.undo(moveAll);
  assert.deepEqual([undone.restored.length, undone.failed.length], [0, 1]);
  assert.deepEqual([fs.readFileSync(path.join(dir, 'a.jpg'), 'utf8'), fs.readFileSync(file, 'utf8')], ['newcomer', 'a.jpg']);
});

test('undo stops at a deletion instead of reversing something older', async (t) => {
  const { lib, photos: p } = await library(t, ['a.jpg', 'b.jpg']);
  lib.setMark([p['a.jpg']], 'favorite');
  lib.remove([p['b.jpg']]);
  assert.deepEqual(await lib.undo(), { type: 'trash' });
  assert.equal(lib.markOf(lib.get(p['a.jpg']).file), 'favorite');
});

test('fingerprints survive restarts and are dropped when the file changes', async (t) => {
  const { dir, data, lib, photos: p } = await library(t, ['a.jpg']);
  lib.setHash(lib.get(p['a.jpg']), 'ff');
  lib.saveAnalysis();
  const hash = async () => {
    let view;
    await new Library(data, async () => ({})).scan(dir, (b) => { view = b.photos[0] || view; });
    return view.hash;
  };
  assert.equal(await hash(), 'ff');
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'edited');
  assert.equal(await hash(), null);
});

test('groups close, alike shots only', () => {
  const { groupSimilar, candidates } = require('../src/similar');
  const A = '0'.repeat(32), near = `ff${'0'.repeat(30)}`, B = 'f'.repeat(32);
  const shot = (name, s, hash, extra) => ({ name, time: s * 1000, hash, camera: 'x', dateSource: 'DateTimeOriginal', video: false, burst: '', ...extra });
  const names = (list) => groupSimilar(list).map((g) => g.map((p) => p.name).join());
  assert.deepEqual(names([shot('b', 2, near), shot('a', 0, A), shot('c', 3, B), shot('d', 500, A)]), ['a,b']);
  assert.deepEqual(names([shot('a', 0, A), shot('b', 1, A, { camera: 'y' })]), []);
  assert.deepEqual(names([shot('a', 0, A, { burst: 'q' }), shot('b', 1, B, { burst: 'q' })]), ['a,b']);
  const whatsapp = [shot('a', 0, A, { dateSource: 'file name' }), shot('b', 0, A, { dateSource: 'file name' })];
  assert.deepEqual([names(whatsapp), candidates(whatsapp)], [[], []]);
});

const scanAll = async (lib, dir) => { const out = []; await lib.scan(dir, (b) => out.push(...b.photos)); return out; };

test('a different photo at an old path does not inherit its mark', async (t) => {
  const { dir, data, lib, photos: p } = await library(t, ['a.jpg', 'b.jpg']);
  lib.setMarks([[p['a.jpg'], 'rejected'], [p['b.jpg'], 'favorite']]);
  for (const f of ['a.jpg', 'b.jpg']) fs.writeFileSync(path.join(dir, f), 'a completely different photo');
  const views = await scanAll(new Library(data, async () => ({})), dir);
  assert.deepEqual(views.map((v) => [v.rejected, v.favorite]), [[false, false], [false, false]]);
  // Undo must not put an old mark on the new photo either.
  await scanAll(lib, dir);
  lib.setMark([p['a.jpg']], 'favorite');
  await lib.undo();
  await lib.undo();
  assert.equal(lib.markOf(lib.get(p['a.jpg']).file), null);
});

test('marks survive while their folder is missing', async (t) => {
  const { dir, data, lib, photos: p } = await library(t, ['a.jpg']);
  lib.setMark([p['a.jpg']], 'favorite');
  fs.renameSync(path.join(dir, 'a.jpg'), path.join(data, 'away.jpg'));
  assert.equal((await scanAll(lib, dir)).length, 0);
  fs.renameSync(path.join(data, 'away.jpg'), path.join(dir, 'a.jpg'));
  assert.equal((await scanAll(new Library(data, async () => ({})), dir))[0].favorite, true);
});

test('marks saved by earlier versions are kept, then tied to their photo', async (t) => {
  const dir = tmp(t), data = tmp(t), file = path.join(dir, 'a.jpg');
  fs.writeFileSync(file, 'x');
  fs.writeFileSync(path.join(data, 'rejected.json'), JSON.stringify([file]));
  const open = async () => (await scanAll(new Library(data, async () => ({})), dir))[0].rejected;
  assert.equal(await open(), true);
  assert.equal(await open(), true);
  fs.writeFileSync(file, 'a different photo');
  assert.equal(await open(), false);
});

test('earlier marks are not given to a photo replaced since the last scan', async (t) => {
  const { dir, data } = await library(t, ['a.jpg']);
  fs.writeFileSync(path.join(data, 'rejected.json'), JSON.stringify([path.join(dir, 'a.jpg')]));
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'a different photo');
  assert.equal((await scanAll(new Library(data, async () => ({})), dir))[0].rejected, false);
});

test('marks and undo survive a move that changes the modified date', async (t) => {
  const { moveAll } = require('../src/move');
  const { dir, data, lib, photos: p } = await library(t, ['a.jpg']);
  const out = tmp(t), file = path.join(out, 'a.jpg');
  lib.setMark([p['a.jpg']], 'favorite');
  fs.renameSync(path.join(dir, 'a.jpg'), file);
  fs.utimesSync(file, 1000, 1000); // as a drive with coarser times would
  lib.relocate([{ id: p['a.jpg'], files: [file] }]);
  assert.equal((await scanAll(new Library(data, async () => ({})), out))[0].favorite, true);
  assert.equal((await lib.undo(moveAll)).restored[0].favorite, true);
  assert.equal((await lib.undo(moveAll)).changed[0].favorite, false);
});

test('a rescan or early stop during a move keeps marks and undo for what moved', async (t) => {
  const { movePhotos } = require('../src/batch');
  const { moveAll } = require('../src/move');
  const { dir, data, lib, photos: p } = await library(t, ['a.jpg', 'b.jpg', 'c.jpg']);
  const out = tmp(t);
  const ids = Object.values(p);
  lib.setMark(ids, 'favorite');
  let done = 0;
  const result = await movePhotos(lib, ids.map((id) => lib.get(id)), out, {
    onProgress: () => { done++; if (done === 1) return scanAll(lib, dir); },
    stopped: () => done === 2,
  });
  assert.equal(result.moved.length, 2);
  assert.deepEqual([fs.readdirSync(out).length, fs.readdirSync(dir).length], [2, 1]);
  const saved = await scanAll(new Library(data, async () => ({})), out);
  assert.deepEqual(saved.map((v) => v.favorite), [true, true]);
  assert.equal((await lib.undo(moveAll)).restored.length, 2); // one step for the whole move
  assert.equal(fs.readdirSync(dir).length, 3);
});

test('a rescan during trashing still forgets marks, as one undo step', async (t) => {
  const { trashPhotos } = require('../src/batch');
  const { dir, data, lib, photos: p } = await library(t, ['a.jpg', 'b.jpg', 'c.jpg']);
  const ids = Object.values(p);
  lib.setMark(ids, 'rejected');
  let calls = 0;
  const result = await trashPhotos(lib, ids.map((id) => lib.get(id)), {
    trashItem: async (file) => {
      if (file.endsWith('c.jpg')) throw new Error('in use');
      fs.rmSync(file);
      if (++calls === 1) await scanAll(lib, dir);
    },
  });
  assert.deepEqual([result.moved.length, result.failed], [2, [{ name: 'c.jpg', error: 'in use' }]]);
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'rejected.json'), 'utf8'));
  assert.deepEqual(saved.map(([file]) => path.basename(file)), ['c.jpg']);
  assert.deepEqual(await lib.undo(), { type: 'trash' });
  assert.equal((await lib.undo()).type, 'mark');
});

test('copies picks, leaving originals and marks alone, without overwriting', async (t) => {
  const { copyPhotos } = require('../src/batch');
  const { dir, data, lib, photos: p } = await library(t, ['a.jpg', 'b.jpg']);
  const out = tmp(t);
  fs.utimesSync(path.join(dir, 'b.jpg'), 1000, 1000);
  fs.writeFileSync(path.join(out, 'a.jpg'), 'other');
  lib.setMark([p['a.jpg']], 'favorite');
  const copy = () => copyPhotos(lib, Object.values(p).map((id) => lib.get(id)), out);
  const first = await copy();
  assert.deepEqual([first.copied.length, first.already, first.added, first.failed], [2, 0, [], []]);
  assert.deepEqual(fs.readdirSync(out).sort(), ['a (1).jpg', 'a.jpg', 'b.jpg']);
  assert.equal(fs.readFileSync(path.join(out, 'a.jpg'), 'utf8'), 'other');
  assert.equal(fs.statSync(path.join(out, 'b.jpg')).mtimeMs, 1000000);
  assert.deepEqual((await scanAll(new Library(data, async () => ({})), dir)).map((v) => v.favorite).sort(), [false, true]);
  const again = await copy(); // the same picks again make no duplicates
  assert.deepEqual([again.copied.length, again.already, fs.readdirSync(out).length], [0, 2, 3]);
});

test('copies a Live Photo with its clip, both or neither', async (t) => {
  const { copyTogether } = require('../src/move');
  const from = tmp(t), to = tmp(t);
  const files = ['a.HEIC', 'a.MOV'].map((f) => path.join(from, f));
  fs.writeFileSync(files[0], 'photo');
  await assert.rejects(copyTogether(files, to));
  assert.deepEqual(fs.readdirSync(to), []);
  fs.writeFileSync(files[1], 'clip');
  fs.writeFileSync(path.join(to, 'a.MOV'), 'existing');
  assert.deepEqual((await copyTogether(files, to)).map((f) => path.basename(f)), ['a (1).HEIC', 'a (1).MOV']);
  assert.equal(await copyTogether(files, to), null);
  assert.deepEqual(fs.readdirSync(from).sort(), ['a.HEIC', 'a.MOV']);
});

test('copies made inside the opened folder are listed, and copying can stop early', async (t) => {
  const { copyPhotos } = require('../src/batch');
  const { dir, lib, photos: p } = await library(t, ['a.jpg', 'b.jpg']);
  const best = path.join(dir, 'best');
  fs.mkdirSync(best);
  let done = 0;
  const result = await copyPhotos(lib, Object.values(p).map((id) => lib.get(id)), best, { onProgress: () => { done++; }, stopped: () => done === 1 });
  assert.equal(result.copied.length, 1);
  assert.deepEqual(result.added.map((v) => [v.folder, v.favorite]), [[best, false]]);
  assert.equal(lib.get(result.added[0].id).file, path.join(best, result.added[0].name));
});

test('filters by name, by whole days and by camera', () => {
  const { matcher } = require('../src/filter');
  const shot = (name, time, camera) => ({ name, time, camera });
  const list = [
    shot('IMG_1 Beach.jpg', utc(2024, 4, 1, 0, 0), 'Canon R5'),
    shot('IMG_2 café.jpg', utc(2024, 4, 2, 23, 59, 59), 'Apple iPhone 15'),
    shot('scan.png', utc(2024, 4, 3), ''),
  ];
  const names = (f) => list.filter(matcher({ text: '', from: '', to: '', camera: null, ...f })).map((p) => p.name[4] === '.' ? 'scan' : p.name.slice(0, 5));
  assert.equal(matcher({ text: ' ', from: '', to: '', camera: null }), null);
  assert.deepEqual(names({ text: 'beach img' }), ['IMG_1']);
  assert.deepEqual(names({ text: 'CAFE' }), ['IMG_2']);
  assert.deepEqual(names({ from: '2024-05-02' }), ['IMG_2', 'scan']);
  assert.deepEqual(names({ to: '2024-05-02' }), ['IMG_1', 'IMG_2']);
  assert.deepEqual(names({ from: '2024-05-02', to: '2024-05-01' }), ['IMG_1', 'IMG_2']); // either way round
  assert.deepEqual(names({ camera: 'Canon R5' }), ['IMG_1']);
  assert.deepEqual(names({ camera: '' }), ['scan']);
  assert.deepEqual(names({ text: 'img', camera: 'Apple iPhone 15', from: '2024-05-01' }), ['IMG_2']);
});

test('trashing leaves alone a file that was replaced since the folder was read', async (t) => {
  const { trashPhotos } = require('../src/batch');
  const dir = tmp(t);
  for (const f of ['a.jpg', 'b.jpg', 'c.HEIC', 'c.MOV']) fs.writeFileSync(path.join(dir, f), f);
  const lib = new Library(tmp(t), async (f) => ({ ContentIdentifier: path.basename(f).startsWith('c') ? 'C' : '' }));
  const views = await scanAll(lib, dir);
  lib.setMark(views.map((v) => v.id), 'rejected');
  fs.writeFileSync(path.join(dir, 'a.jpg'), 'a different photo');
  fs.writeFileSync(path.join(dir, 'c.MOV'), 'a different clip');
  const trashItem = async (file) => fs.rmSync(file);
  const result = await trashPhotos(lib, views.map((v) => lib.get(v.id)), { trashItem });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['a.jpg', 'c.HEIC', 'c.MOV']);
  assert.equal(result.moved.length, 1);
  assert.deepEqual(result.failed.map((f) => f.name).sort(), ['a.jpg', 'c.HEIC']);
  assert.match(result.failed[0].error, /changed.*Rescan/);
});

test('a missing clip does not keep its photo from being trashed', async (t) => {
  const { trashPhotos } = require('../src/batch');
  const dir = tmp(t);
  for (const f of ['c.HEIC', 'c.MOV']) fs.writeFileSync(path.join(dir, f), f);
  const lib = new Library(tmp(t), async () => ({ ContentIdentifier: 'C' }));
  const [v] = await scanAll(lib, dir);
  fs.rmSync(path.join(dir, 'c.MOV'));
  const result = await trashPhotos(lib, [lib.get(v.id)], { trashItem: async (file) => fs.rmSync(file) });
  assert.deepEqual([result.moved, fs.readdirSync(dir)], [[v.id], []]);
});

test('a moved Live Photo can still be trashed when the drive rounds dates', async (t) => {
  const { trashPhotos } = require('../src/batch');
  const dir = tmp(t);
  for (const f of ['c.HEIC', 'c.MOV']) fs.writeFileSync(path.join(dir, f), f);
  const lib = new Library(tmp(t), async () => ({ ContentIdentifier: 'C' }));
  const [v] = await scanAll(lib, dir);
  const to = ['d.HEIC', 'd.MOV'].map((f) => path.join(dir, f));
  ['c.HEIC', 'c.MOV'].forEach((f, i) => { fs.renameSync(path.join(dir, f), to[i]); fs.utimesSync(to[i], 1000, 1000); });
  const [moved] = lib.relocate([{ id: v.id, files: to }]);
  const result = await trashPhotos(lib, [lib.get(moved.id)], { trashItem: async (file) => fs.rmSync(file) });
  assert.deepEqual([result.failed, fs.readdirSync(dir)], [[], []]);
});

test('display failures are remembered until a retry, but not for missing files', async (t) => {
  const { Renders } = require('../src/renders');
  const dir = tmp(t), file = path.join(dir, 'a.jpg'), out = path.join(dir, 'thumb');
  let tries = 0, broken = true;
  const renders = new Renders(async () => {
    tries++;
    if (broken) throw new Error('unreadable');
    fs.writeFileSync(out, 'x');
  }, () => out);
  const photo = { file };
  await assert.rejects(renders.get(photo, 'thumb')); // the file is missing: perhaps being moved
  await assert.rejects(renders.get(photo, 'thumb'));
  assert.equal(tries, 2);
  fs.writeFileSync(file, 'x');
  await assert.rejects(renders.get(photo, 'thumb'));
  await assert.rejects(renders.get(photo, 'thumb'), /unreadable/);
  assert.equal(tries, 3); // a damaged file is not decoded over and over
  broken = false;
  renders.retry();
  assert.deepEqual(await Promise.all([renders.get(photo, 'thumb'), renders.get(photo, 'thumb')]), [out, out]);
  assert.equal(tries, 4);
});

test('events are remembered with their own name, copy folder and progress', () => {
  const { Events } = require('../src/events');
  let saved;
  const open = (settings) => new Events(settings, (s) => { saved = JSON.stringify(s); });
  const e = open({});
  assert.deepEqual([e.list, e.current], [[], null]);
  e.add('/photos/Goa/');
  e.add('/disk2/Wedding');
  assert.equal(e.add('/photos/Goa').name, 'Goa'); // already there: not added twice
  assert.deepEqual(e.list.map((x) => x.folder), ['/photos/Goa', '/disk2/Wedding']);
  e.open('/disk2/Wedding');
  e.set('/disk2/Wedding', { copyFolder: '/picks/w' });
  e.set('/photos/Goa', { left: 3, total: 9 });
  e.rename('/photos/Goa', '  Goa Trip ');
  assert.throws(() => e.rename('/photos/Goa', '  '), /name/);
  assert.throws(() => e.open('/elsewhere'), /Unknown event/);
  const again = open(JSON.parse(saved));
  assert.deepEqual(again.current, { folder: '/disk2/Wedding', name: 'Wedding', copyFolder: '/picks/w' });
  assert.deepEqual(again.list[0], { folder: '/photos/Goa', name: 'Goa Trip', left: 3, total: 9 });
});

test('the folder used before events existed becomes the first event', () => {
  const { Events } = require('../src/events');
  const e = new Events({ folder: '/photos/Goa', copyFolder: '/picks', moveFolder: '/moved' }, () => {});
  assert.deepEqual(e.list, [{ folder: '/photos/Goa', name: 'Goa', copyFolder: '/picks', moveFolder: '/moved' }]);
  assert.equal(e.current, e.list[0]);
});

test('removing the open event opens its neighbour, and the last one leaves none', () => {
  const { Events } = require('../src/events');
  const e = new Events({}, () => {});
  for (const f of ['/a', '/b', '/c']) e.add(f);
  e.open('/b');
  e.remove('/a');
  assert.equal(e.current.folder, '/b');
  e.remove('/b');
  assert.equal(e.current.folder, '/c');
  e.remove('/c');
  assert.equal(e.current, null);
});

test('counts the photos left to decide', async (t) => {
  const { lib, photos: p } = await library(t, ['a.jpg', 'b.jpg', 'c.jpg']);
  lib.setMarks([[p['a.jpg'], 'favorite'], [p['b.jpg'], 'rejected']]);
  assert.deepEqual(lib.progress(), { left: 1, total: 3 });
});

test('a long first scan that is interrupted keeps what it has read', async (t) => {
  const dir = tmp(t), data = tmp(t);
  const names = Array.from({ length: 60 }, (_, i) => `p${i}.jpg`);
  for (const f of names) fs.writeFileSync(path.join(dir, f), f);
  let reads = 0;
  const lib = new Library(data, async () => { if (++reads > 40) await new Promise(() => {}); return {}; }); // stalls, as if closed here
  lib.saveEvery = 0;
  lib.scan(dir, () => {});
  for (let i = 0; i < 200 && reads < 56; i++) await new Promise((r) => setTimeout(r, 10)); // all 16 lanes stall
  let again = 0;
  await new Library(data, async () => { again++; return {}; }).scan(dir, () => {});
  assert.ok(again > 0 && again <= 40, `${again} read again`);
});

test('closing saves metadata only when something was read', async (t) => {
  const { dir, data, lib } = await library(t, ['a.jpg']);
  const file = path.join(data, 'index.json');
  fs.rmSync(file);
  lib.saveIndexIfChanged();
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(path.join(dir, 'b.jpg'), 'b');
  await lib.load(path.join(dir, 'b.jpg'));
  lib.saveIndexIfChanged();
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).entries.length, 2);
});

test('the cache drops the least recently used files over its limit', async (t) => {
  const { prune } = require('../src/cache');
  const dir = tmp(t), now = Date.now() / 1000, day = 86400;
  const put = (name, age, size = 100) => { fs.writeFileSync(path.join(dir, name), 'x'.repeat(size)); fs.utimesSync(path.join(dir, name), now - age, now - age); };
  put('old', 9 * day); put('older', 10 * day); put('new', 3 * day); put('busy.tmp', 20 * day);
  await prune(dir, 1000);
  assert.equal(fs.readdirSync(dir).length, 4);
  await prune(dir, 200);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['busy.tmp', 'new', 'old']);
  put('today', 60); put('today2', 90);
  await prune(dir, 100, day); // never what was used within the last day
  assert.deepEqual(fs.readdirSync(dir).sort(), ['busy.tmp', 'today', 'today2']);
});

test('looking at a cached copy counts as using it', async (t) => {
  const { Renders } = require('../src/renders');
  const dir = tmp(t), out = path.join(dir, 'thumb');
  fs.writeFileSync(out, 'x');
  fs.utimesSync(out, 1000, 1000);
  await new Renders(async () => { throw new Error('not needed'); }, () => out).get({ file: out }, 'thumb');
  assert.ok(Date.now() - fs.statSync(out).mtimeMs < 60000);
});

test('events and marks saved under the old name stay in use', (t) => {
  const { dataFolder } = require('../src/datadir');
  const base = tmp(t), old = path.join(base, 'Photo Viewer');
  assert.equal(dataFolder(base), path.join(base, 'Keepframe'));
  fs.mkdirSync(old); // an empty folder is nothing to keep
  assert.equal(dataFolder(base), path.join(base, 'Keepframe'));
  fs.writeFileSync(path.join(old, 'favorites.json'), '[]');
  assert.equal(dataFolder(base), old);
});

// ---------- RAW + JPEG pairs and sidecars ----------
const SHOT = '2024:05:01 10:11:12';
/** A library of files whose capture dates are given, or SHOT. */
async function shots(t, names, dates = {}, data = tmp(t), dir = tmp(t)) {
  for (const f of names) if (!fs.existsSync(path.join(dir, f))) fs.writeFileSync(path.join(dir, f), f);
  const lib = new Library(data, async (f) => {
    const date = dates[path.basename(f)];
    return { DateTimeOriginal: date === undefined ? SHOT : date, ContentIdentifier: /^live/.test(path.basename(f)) ? 'L' : '' };
  });
  const views = (await scanAll(lib, dir)).sort((a, b) => a.name.localeCompare(b.name));
  return { dir, data, lib, views, reopen: () => shots(t, [], dates, data, dir) };
}
const list = (dir) => fs.readdirSync(dir).sort();
const rm = { trashItem: async (file) => fs.rmSync(file) };

test('a RAW and the JPEG or HEIC saved with it are one photo', async (t) => {
  const { lib, views } = await shots(t, ['a.CR2', 'a.JPG', 'b.dng', 'b.heic', 'c.CR2', 'd.CR2', 'd.png', 'live.DNG', 'live.HEIC', 'live.MOV']);
  assert.deepEqual(views.map((v) => [v.name, v.raw, v.live]), [
    ['a.JPG', 'a.CR2', false], ['b.heic', 'b.dng', false], ['c.CR2', '', false], ['d.CR2', '', false], ['d.png', '', false], ['live.HEIC', 'live.DNG', true]]);
  assert.equal(views[0].size, 10);
  assert.equal(lib.progress().total, 6);
});

test('a RAW and a JPEG that only share a name stay apart', async (t) => {
  const { views } = await shots(t, ['a.CR2', 'a.JPG', 'b.CR2', 'b.JPG', 'c.CR2', 'c.DNG', 'c.JPG', 'd.CR2', 'd.JPG'],
    { 'a.JPG': '2024:05:01 10:12:12', 'b.JPG': null, 'd.JPG': '2024:05:01 10:11:13' });
  assert.deepEqual(views.map((v) => v.name), ['a.CR2', 'a.JPG', 'b.CR2', 'b.JPG', 'c.CR2', 'c.DNG', 'c.JPG', 'd.JPG']);
});

test('a JPEG rejected on its own never takes its RAW to the trash', async (t) => {
  const { lib, dir, data, reopen } = await shots(t, ['a.JPG', 'b.JPG', 'c.JPG', 'd.JPG']);
  const id = (l, n) => [...l.photos.values()].find((p) => p.file.endsWith(n)).id;
  lib.setMark([id(lib, 'a.JPG'), id(lib, 'b.JPG'), id(lib, 'd.JPG')], 'rejected');
  lib.setMark([id(lib, 'c.JPG')], 'favorite');
  const early = (await reopen()).lib;
  early.setMark([id(early, 'd.JPG')], null);
  for (const f of ['a.CR2', 'b.CR2', 'c.CR2', 'd.CR2']) fs.writeFileSync(path.join(dir, f), f);
  // b's RAW was rejected as well, as in versions that listed both
  const stat = fs.statSync(path.join(dir, 'b.CR2'));
  const file = path.join(data, 'rejected.json');
  fs.writeFileSync(file, JSON.stringify([...JSON.parse(fs.readFileSync(file)), [path.join(dir, 'b.CR2'), `${Math.round(stat.mtimeMs)}-${stat.size}`]]));
  assert.deepEqual((await reopen()).views.map((v) => [v.rejected, v.favorite]), [[false, false], [true, false], [false, true], [false, false]]);
  // Nor may undo reject a RAW that was not there when its JPEG was rejected.
  await scanAll(early, dir);
  await early.undo(); // of clearing it, above
  assert.equal(early.markOf(path.join(dir, 'd.JPG')), null);
});

test('a mark, a move and its undo keep a pair and its sidecars together', async (t) => {
  const { movePhotos } = require('../src/batch');
  const { moveAll } = require('../src/move');
  const names = ['a.AAE', 'a.CR2', 'a.CR2.xmp', 'a.JPG', 'a.JPG.xmp', 'a.xmp', 'ab.JPG', 'ab.xmp'];
  const { lib, dir, data, views: [a] } = await shots(t, names);
  const out = tmp(t);
  fs.writeFileSync(path.join(out, 'a.xmp'), 'of another photo');
  lib.setMark([a.id], 'rejected');
  const result = await movePhotos(lib, [lib.get(a.id)], out);
  assert.deepEqual([result.failed, result.moved.length], [[], 1]);
  assert.deepEqual(list(out), ['a (1).AAE', 'a (1).CR2', 'a (1).CR2.xmp', 'a (1).JPG', 'a (1).JPG.xmp', 'a (1).xmp', 'a.xmp']);
  assert.deepEqual(list(dir), ['ab.JPG', 'ab.xmp']);
  assert.deepEqual((await shots(t, [], {}, data, out)).views.map((v) => [v.raw, v.rejected]), [['a (1).CR2', true]]);
  fs.writeFileSync(path.join(out, 'a (1).JPG.xmp'), 'edited since');
  const undone = await lib.undo(moveAll);
  assert.deepEqual([undone.failed, undone.restored.map((v) => [v.raw, v.rejected])], [[], [['a.CR2', true]]]);
  assert.deepEqual([list(dir), list(out)], [names, ['a.xmp']]);
  assert.equal(fs.readFileSync(path.join(dir, 'a.JPG.xmp'), 'utf8'), 'edited since');
  assert.equal((await lib.undo(moveAll)).changed[0].rejected, false);
});

test('trashing takes the RAW and sidecars along, but nothing another photo may need', async (t) => {
  const { trashPhotos } = require('../src/batch');
  const { lib, dir, views } = await shots(t, ['a.CR2', 'a.JPG', 'a.JPG.xmp', 'a.xmp', 'b.JPG', 'b.JPG.xmp', 'b.png', 'b.AAE', 'b.xmp', 'c.CR2', 'c.JPG', 'c.xmp'], { 'c.JPG': null });
  const trash = (...names) => trashPhotos(lib, views.filter((v) => names.includes(v.name)).map((v) => lib.get(v.id)), rm);
  assert.deepEqual((await trash('a.JPG', 'b.JPG', 'c.JPG')).failed, []);
  assert.deepEqual(list(dir), ['b.AAE', 'b.png', 'b.xmp', 'c.CR2', 'c.xmp']);
  await trash('b.png', 'c.CR2');
  assert.deepEqual(list(dir), []);
});

test('a pair is not trashed if its RAW was replaced, and edits stay with a RAW that could not be', async (t) => {
  const { trashPhotos } = require('../src/batch');
  const { lib, dir, views } = await shots(t, ['a.CR2', 'a.JPG', 'b.CR2', 'b.JPG', 'b.xmp']);
  fs.writeFileSync(path.join(dir, 'a.CR2'), 'another photo');
  const result = await trashPhotos(lib, views.map((v) => lib.get(v.id)), {
    trashItem: async (file) => { if (file.endsWith('b.CR2')) throw new Error('in use'); fs.rmSync(file); },
  });
  assert.deepEqual(result.failed.map((f) => f.name).sort(), ['a.JPG', 'b.CR2']);
  assert.deepEqual(list(dir), ['a.CR2', 'a.JPG', 'b.CR2', 'b.xmp']);
});

test('copies a pair with its sidecars, and changed sidecars cause no second copy', async (t) => {
  const { copyPhotos } = require('../src/batch');
  const { lib, dir, views } = await shots(t, ['a.CR2', 'a.JPG', 'a.xmp']);
  const out = tmp(t);
  const copy = () => copyPhotos(lib, views.map((v) => lib.get(v.id)), out);
  assert.equal((await copy()).copied.length, 1);
  assert.deepEqual(list(out), ['a.CR2', 'a.JPG', 'a.xmp']);
  fs.writeFileSync(path.join(out, 'a.xmp'), 'edited in the copy');
  fs.writeFileSync(path.join(dir, 'a.JPG.xmp'), 'new');
  const again = await copy();
  assert.deepEqual([again.already, again.failed], [1, []]);
  assert.deepEqual(list(out), ['a.CR2', 'a.JPG', 'a.JPG.xmp', 'a.xmp']);
  assert.equal(fs.readFileSync(path.join(out, 'a.xmp'), 'utf8'), 'edited in the copy');
});

test('picks for a DNG never use the name Lightroom would read instead of its own edits', () => {
  const { pickFiles } = require('../src/sidecar');
  const names = (file, ...there) => pickFiles(`/x/${file}`, [file, ...there]).map((f) => path.basename(f));
  assert.deepEqual(names('a.DNG', 'a.xmp'), ['a.DNG.xmp']);
  assert.deepEqual(names('a.NEF'), ['a.xmp']);
  assert.deepEqual(names('a.NEF', 'a.XMP', 'a.NEF.xmp'), ['a.XMP', 'a.NEF.xmp']);
  assert.deepEqual(names('a.NEF', 'a.CR2'), ['a.NEF.xmp']);
});

const { ExifTool } = require('exiftool-vendored');
const XMP = (attributes) => `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" ${attributes}/></rdf:RDF></x:xmpmeta>`;
/** Saves picks with the real exiftool, and reads back [stars, Lightroom flag, digiKam label]. */
function picks(t) {
  const { savePicks } = require('../src/batch');
  const exif = new ExifTool({ maxProcs: 1 });
  t.after(() => exif.end());
  const read = (file) => exif.readRaw(file, { readArgs: ['-G1', '-n'] });
  const write = (file, tags) => exif.write(file, tags, { writeArgs: ['-overwrite_original', '-n'] });
  return {
    read,
    save: (lib) => savePicks(lib, [...lib.photos.values()], { read, write }),
    pick: async (...file) => { const x = await read(path.join(...file)); return ['XMP-xmp:Rating', 'XMP-xmpDM:Pick', 'XMP-digiKam:PickLabel'].map((k) => x[k] ?? null); },
  };
}

test('saves picks where other apps look, keeping what those apps wrote', async (t) => {
  const { read, save, pick } = picks(t);
  const { lib, dir, views } = await shots(t, ['a.CR2', 'a.JPG', 'b.JPG', 'c.CR2', 'd.CR2', 'e.JPG', 'f.CR2', 'g.JPG']);
  const ids = Object.fromEntries(views.map((v) => [v.name[0], v.id]));
  const text = (name) => fs.readFileSync(path.join(dir, name), 'utf8');
  fs.writeFileSync(path.join(dir, 'c.xmp'), XMP('xmp:Rating="5" crs:Exposure2012="+0.50"'));
  fs.writeFileSync(path.join(dir, 'e.JPG.xmp'), XMP('xmp:Rating="4"'));
  fs.writeFileSync(path.join(dir, 'f.xmp'), 'not xmp');
  const darktable = XMP('xmlns:darktable="http://darktable.sf.net/" xmp:Rating="1" darktable:xmp_version="5"');
  for (const f of ['d.CR2.xmp', 'g.JPG.xmp']) fs.writeFileSync(path.join(dir, f), darktable);
  const before = text('e.JPG.xmp');
  lib.setMark([ids.a, ids.c, ids.f, ids.g], 'favorite');
  lib.setMark([ids.b, ids.d], 'rejected');
  const first = await save(lib);
  assert.deepEqual([first.saved, first.left], [4, 1]);
  assert.deepEqual(first.failed.map((f) => f.name), ['f.CR2']);
  assert.equal(text('f.xmp'), 'not xmp');
  assert.deepEqual(list(dir).filter((n) => n.endsWith('.xmp')), ['a.JPG.xmp', 'a.xmp', 'b.JPG.xmp', 'c.xmp', 'd.CR2.xmp', 'd.xmp', 'e.JPG.xmp', 'f.xmp', 'g.JPG.xmp']);
  assert.deepEqual([await pick(dir, 'a.xmp'), await pick(dir, 'a.JPG.xmp')], [[5, 1, 3], [5, 1, 3]]);
  // darktable takes -1 in a file named as Lightroom does for "one star more".
  assert.deepEqual([await pick(dir, 'b.JPG.xmp'), await pick(dir, 'd.xmp')], [[-1, -1, 1], [null, -1, 1]]);
  // darktable knows its own files by their exact text, so they are not rewritten.
  assert.deepEqual([text('d.CR2.xmp'), text('g.JPG.xmp')], [darktable, darktable]);
  assert.deepEqual(await pick(dir, 'c.xmp'), [5, 1, 3]);
  assert.equal((await read(path.join(dir, 'c.xmp')))['XMP-crs:Exposure2012'], '+0.50');
  assert.equal(text('e.JPG.xmp'), before);
  // Changing one's mind replaces only what was written here, not stars given elsewhere.
  lib.setMark([ids.a], 'rejected');
  lib.setMark([ids.b, ids.c], null);
  await save(lib);
  assert.deepEqual([await pick(dir, 'a.xmp'), await pick(dir, 'a.JPG.xmp'), await pick(dir, 'b.JPG.xmp'), await pick(dir, 'c.xmp')], [[null, -1, 1], [-1, -1, 1], [null, null, null], [5, null, null]]);
  assert.deepEqual(['a.CR2', 'a.JPG'].map(text), ['a.CR2', 'a.JPG']);
});

test('saving picks again never erases them from copies, or when marks were lost', async (t) => {
  const { copyPhotos } = require('../src/batch');
  const { save, pick } = picks(t);
  const { lib, dir, views } = await shots(t, ['a.CR2', 'a.JPG']);
  lib.setMark([views[0].id], 'favorite');
  await save(lib);
  fs.mkdirSync(path.join(dir, 'best'));
  assert.equal((await copyPhotos(lib, [lib.get(views[0].id)], path.join(dir, 'best'))).added.length, 1);
  await save(lib);
  await save((await shots(t, [], {}, tmp(t), dir)).lib); // another computer, or a new profile
  for (const f of ['a.xmp', 'a.JPG.xmp', 'best/a.xmp', 'best/a.JPG.xmp']) assert.deepEqual(await pick(dir, f), [5, 1, 3], f);
});

test('a pick that was saved can still be cleared after a move and a restart', async (t) => {
  const { movePhotos } = require('../src/batch');
  const { save, pick } = picks(t);
  const { lib, dir, data, views } = await shots(t, ['a.CR2', 'a.JPG']);
  lib.setMark([views[0].id], 'favorite');
  await save(lib);
  fs.mkdirSync(path.join(dir, 'best'));
  fs.writeFileSync(path.join(dir, 'best', 'a.JPG'), 'other');
  await movePhotos(lib, [lib.get(views[0].id)], path.join(dir, 'best'));
  const later = await shots(t, [], { 'a.JPG': SHOT }, data, dir);
  later.lib.setMark([later.views.find((v) => v.raw).id], null);
  await save(later.lib);
  for (const f of ['a (1).xmp', 'a (1).JPG.xmp']) assert.deepEqual(await pick(dir, 'best', f), [null, null, null], f);
});

test('sidecars that are links are neither copied, moved nor written', async (t) => {
  const { copyPhotos, movePhotos } = require('../src/batch');
  const { save } = picks(t);
  const { lib, dir, views } = await shots(t, ['a.JPG']);
  const secret = path.join(tmp(t), 'secret'), out = tmp(t), out2 = tmp(t);
  fs.writeFileSync(secret, 'private');
  fs.symlinkSync(secret, path.join(dir, 'a.JPG.xmp'));
  lib.setMark([views[0].id], 'favorite');
  assert.match((await save(lib)).failed[0].error, /link/);
  await copyPhotos(lib, [lib.get(views[0].id)], out);
  await movePhotos(lib, [lib.get(views[0].id)], out2);
  assert.deepEqual([list(out), list(out2), list(dir)], [['a.JPG'], ['a.JPG'], ['a.JPG.xmp']]);
  assert.equal(fs.readFileSync(secret, 'utf8'), 'private');
});

test('an event knows its dates and which photos represent it', async (t) => {
  const { lib, views } = await shots(t, ['a.jpg', 'b.jpg', 'c.jpg', 'd.mov', 'e.jpg'],
    { 'a.jpg': '2024:05:01 08:00:00', 'b.jpg': '2024:05:03 09:00:00', 'c.jpg': '2024:05:02 09:00:00', 'd.mov': '2024:05:01 07:00:00', 'e.jpg': null });
  const id = Object.fromEntries(views.map((v) => [v.name[0], v.id]));
  assert.deepEqual(lib.span(), { first: utc(2024, 4, 1, 7), last: utc(2024, 4, 3, 9) }); // not e, dated by its file
  lib.setMark([id.b], 'favorite');
  lib.setMark([id.a], 'rejected');
  assert.deepEqual(lib.covers(5).map((p) => path.basename(p.file)), ['b.jpg', 'c.jpg', 'e.jpg', 'a.jpg', 'd.mov']);
  assert.deepEqual(new Library(tmp(t), async () => ({})).span(), { first: null, last: null });
});

// ---- an event whose folder was moved or renamed ----
/** An event with a favorite, a reject and an undecided photo, scanned and marked. */
async function markedEvent(t, tagsOf = () => ({})) {
  const base = tmp(t), data = tmp(t);
  const from = path.join(base, 'Trip'), to = path.join(base, 'Trip 2026');
  fs.mkdirSync(path.join(from, 'day 1'), { recursive: true });
  for (const f of ['good.jpg', 'day 1/bad.jpg', 'open.jpg']) fs.writeFileSync(path.join(from, f), f);
  const library = new Library(data, async (f) => tagsOf(path.basename(f), f));
  await library.scan(from, () => {});
  const byName = (n) => [...library.photos.values()].find((p) => path.basename(p.file) === n);
  library.setMark([byName('good.jpg').id], 'favorite');
  library.setMark([byName('bad.jpg').id], 'rejected');
  return { base, data, from, to, library, byName };
}
async function locate(library, from, to) {
  const found = await library.findMoved(from, to);
  library.carry(found.moves);
  library.dropMoved(found.moves);
  return found;
}
/** The marks a fresh start finds in a folder, by file name. */
async function marksIn(data, folder, tagsOf = () => ({})) {
  const library = new Library(data, async (f) => tagsOf(path.basename(f), f));
  await library.scan(folder, () => {});
  return Object.fromEntries([...library.photos.values()].map((p) => [path.basename(p.file), library.markOn(p)]));
}
const KEPT = { 'good.jpg': 'favorite', 'bad.jpg': 'rejected', 'open.jpg': null };
const shiftDates = (dir, seconds) => {
  for (const f of fs.readdirSync(dir, { recursive: true }).map((n) => path.join(dir, n))) {
    const s = fs.statSync(f);
    if (s.isFile()) fs.utimesSync(f, s.atimeMs / 1000, s.mtimeMs / 1000 + seconds);
  }
};

test('marks follow a renamed folder, without reading the photos again', async (t) => {
  const { data, from, to, library } = await markedEvent(t);
  const [photo] = library.photos.values();
  library.setHash(photo, 'abc');
  fs.renameSync(from, to);
  const found = await locate(library, from, to);
  assert.deepEqual([found.known, found.moves.length], [3, 3]);
  library.saveAnalysis();
  assert.ok(![...library.index.keys(), ...library.favorites.keys(), ...library.rejected.keys(), ...library.analysis.keys()].some((f) => f.startsWith(from + path.sep)));
  let reads = 0;
  assert.deepEqual(await marksIn(data, to, () => { reads++; return {}; }), KEPT);
  assert.equal(reads, 0);
  assert.equal(library.analysis.get(path.join(to, path.relative(from, photo.file))).hash, 'abc');
});

test('marks follow a folder to a drive that rounds dates', async (t) => {
  const { data, from, to, library } = await markedEvent(t);
  fs.renameSync(from, to);
  shiftDates(to, 1.5);
  await locate(library, from, to);
  assert.deepEqual(await marksIn(data, to), KEPT);
});

test('marks follow copies that lost their dates only if the capture date is the same', async (t) => {
  const taken = (time) => () => ({ DateTimeOriginal: time });
  const { data, from, to, library } = await markedEvent(t, taken('2026:05:01 10:00:00'));
  fs.renameSync(from, to);
  shiftDates(to, 86400);
  await locate(library, from, to);
  assert.deepEqual(await marksIn(data, to, taken('2026:05:01 10:00:00')), KEPT);

  // Uncompressed RAW files are all of one size, so name and size prove nothing.
  const other = await markedEvent(t, (_n, f) => ({ DateTimeOriginal: f.includes('2026') ? '2026:08:08 08:00:00' : '2026:05:01 10:00:00' }));
  fs.renameSync(other.from, other.to);
  shiftDates(other.to, 86400);
  const found = await other.library.findMoved(other.from, other.to);
  assert.deepEqual([found.known, found.moves.length], [3, 0]);
});

test('photos without a capture date are not taken for the same by name and size alone', async (t) => {
  const { from, to, library } = await markedEvent(t);
  fs.renameSync(from, to);
  shiftDates(to, 86400);
  assert.equal((await library.findMoved(from, to)).moves.length, 0);
});

test('looking in the wrong folder changes nothing, and photos not found keep their marks', async (t) => {
  const { base, data, from, to, library } = await markedEvent(t);
  const before = [...library.favorites, ...library.rejected];
  assert.deepEqual(await library.findMoved(from, base), { known: 3, moves: [] });
  assert.deepEqual([...library.favorites, ...library.rejected], before);
  fs.renameSync(from, to);
  const aside = path.join(base, 'bad.jpg');
  fs.renameSync(path.join(to, 'day 1', 'bad.jpg'), aside);
  const found = await locate(library, from, to);
  assert.deepEqual([found.known, found.moves.length], [3, 2]);
  assert.ok(library.rejected.has(path.join(from, 'day 1', 'bad.jpg')));
  assert.deepEqual(await marksIn(data, to), { 'good.jpg': 'favorite', 'open.jpg': null });
});

test('marked photos are known even after an empty folder was scanned in their place', async (t) => {
  const { data, from, to, library } = await markedEvent(t);
  fs.renameSync(from, to);
  fs.mkdirSync(from); // as a drive's folder can be while the drive is away
  await library.scan(from, () => {});
  assert.equal((await locate(library, from, to)).moves.length, 2);
  assert.deepEqual(await marksIn(data, to), KEPT);
});

test('a mark already given in the new folder wins over the one brought along', async (t) => {
  const { data, from, to, library, byName } = await markedEvent(t);
  fs.renameSync(from, to);
  await library.scan(to, () => {});
  library.setMark([byName('good.jpg').id], 'rejected');
  await locate(library, from, to);
  assert.deepEqual(await marksIn(data, to), { ...KEPT, 'good.jpg': 'rejected' });
  assert.ok(!library.favorites.has(path.join(to, 'good.jpg')));
});

test('a RAW pair and its saved picks follow, and can still be cleared', async (t) => {
  const base = tmp(t), data = tmp(t);
  const from = path.join(base, 'a'), to = path.join(base, 'b');
  fs.mkdirSync(from);
  for (const f of ['x.jpg', 'x.cr2']) fs.writeFileSync(path.join(from, f), f);
  const read = async () => ({ DateTimeOriginal: '2026:05:01 10:00:00' });
  const library = new Library(data, read);
  await library.scan(from, () => {});
  const [pair] = library.photos.values();
  library.setMark([pair.id], 'rejected');
  library.setSavedPick(pair.raw, { '.xmp': -1 });
  library.saveSavedPicks();
  fs.renameSync(from, to);
  await locate(library, from, to);
  const again = new Library(data, read);
  await again.scan(to, () => {});
  const [now] = again.photos.values();
  assert.equal(again.markOn(now), 'rejected');
  assert.deepEqual(again.savedPick(now.raw), { '.xmp': -1 });
});

test('an event keeps its settings when its folder is found again', () => {
  const { Events } = require('../src/events');
  const settings = {};
  let saved = 0;
  const events = new Events(settings, () => { saved++; });
  const old = path.resolve('/p/Trip'), now = path.resolve('/q/Trip 2026');
  events.add(old);
  events.add(path.resolve('/p/Other'));
  events.open(old);
  events.set(old, { copyFolder: path.join(old, 'Best'), moveFolder: path.resolve('/p/Trip elsewhere'), left: 4, total: 9 });
  saved = 0;
  events.relocate(old, now);
  assert.equal(saved, 1);
  assert.deepEqual(events.current, { folder: now, name: 'Trip 2026', copyFolder: path.join(now, 'Best'), moveFolder: path.resolve('/p/Trip elsewhere'), left: 4, total: 9 });
  events.rename(now, 'Our trip');
  events.relocate(now, old);
  assert.equal(events.current.name, 'Our trip');
  assert.throws(() => events.relocate(old, path.resolve('/p/Other')), /already in the list as “Other”/);
  assert.equal(events.current.folder, old);
});

test('a marked photo that was deleted long ago does not count as missing', async (t) => {
  const { data, from, to, library } = await markedEvent(t);
  fs.rmSync(path.join(from, 'good.jpg'));
  await library.scan(from, () => {});
  fs.renameSync(from, to);
  const seen = [];
  const found = await library.findMoved(from, to, (p) => seen.push(p));
  assert.deepEqual([found.known, found.moves.length], [2, 2]);
  assert.deepEqual(seen.at(-1), { done: 3, total: 3 });
  library.carry(found.moves);
  library.dropMoved(found.moves);
  assert.deepEqual(await marksIn(data, to), { 'bad.jpg': 'rejected', 'open.jpg': null });
});

// ---- what photos look like, as the model sees them ----
const similar = require('../src/similar');
/** A look that is `cos` like lookAt(1), in a made-up space of two directions. */
const lookAt = (cos) => similar.unpackLook(Int8Array.from([Math.round(127 * cos), Math.round(127 * Math.sqrt(1 - cos * cos))]));
const shot = (id, seconds, cos, more) => ({ id, name: `${id}.jpg`, time: seconds * 1000, camera: 'X', dateSource: 'DateTimeOriginal', burst: '', hash: null, look: cos == null ? undefined : lookAt(cos), ...more });
const ids = (groups) => groups.map((g) => g.map((p) => p.id));

test('photos that look alike are grouped even when their fingerprints differ', () => {
  const far = { hash: '0'.repeat(32) }, off = { hash: 'f'.repeat(32) };
  const [group, ...rest] = similar.groupSimilar([shot('a', 0, 1, far), shot('b', 20, 0.9, off), shot('c', 40, 0.3, far)]);
  assert.deepEqual([ids([group]), rest], [[['a', 'b']], []]);
  assert.equal(group.loose, true);
  assert.equal(similar.groupSimilar([shot('a', 0, null, far), shot('b', 20, null, far)])[0].loose, undefined);
});

test('looking alike is not enough from another camera, much later, or after drifting away', () => {
  assert.deepEqual(similar.groupSimilar([shot('a', 0, 1), shot('b', 5, 1, { camera: 'Y' })]), []);
  assert.deepEqual(similar.groupSimilar([shot('a', 0, 1), shot('b', 61, 1)]), []);
  assert.deepEqual(ids(similar.groupSimilar([shot('a', 0, 1), shot('b', 5, 0.8), shot('c', 10, 0.35)])), [['a', 'b']]); // c is like b, not like a
  assert.deepEqual(ids(similar.groupSimilar([0, 50, 100, 150].map((s) => shot(`p${s}`, s, 1)))), [['p0', 'p50', 'p100']]); // two minutes at most
  assert.deepEqual(similar.groupSimilar([shot('a', 0, 1), shot('b', 5, null)]), []);
});

test('finds photos like another, closest first, whenever and with whatever they were taken', () => {
  const list = [shot('a', 0, 1), shot('far', 1, 0.2), shot('near', 90000, 0.95, { camera: 'Y' }), shot('so-so', 5, 0.7), shot('none', 6, null)];
  assert.deepEqual(similar.findLike(list[0], list).map((p) => p.id), ['a', 'near', 'so-so']);
  assert.deepEqual(similar.findLike(list[4], list), []);
});

test('checks picks for favorites that look the same and for scenes where nothing was kept', () => {
  const fav = { favorite: true }, no = { rejected: true };
  const all = [shot('a', 0, 1, fav), shot('b', 9000, 0.95, { ...fav, camera: 'Y' }), shot('c', 10, 0.2, fav), shot('d', 500, 0.1, no), shot('e', 505, 0.1, no), shot('f', 900, 0.6, no), shot('g', 905, 0.6)];
  const groups = similar.groupSimilar(all);
  const sets = similar.checkPicks(all, groups);
  assert.deepEqual(sets.map((s) => [s.kind, s.photos.map((p) => p.id)]), [['same', ['a', 'b']], ['none', ['d', 'e']]]);
  // Shots grouped by fingerprint alone count as well, without a look.
  const hash = '0'.repeat(32);
  const old = [shot('x', 0, null, { ...fav, hash }), shot('y', 5, null, { ...fav, hash })];
  assert.deepEqual(similar.checkPicks(old, similar.groupSimilar(old)).map((s) => s.kind), ['same']);
});

test('looks are saved per event, and a damaged or foreign file is ignored', (t) => {
  const { Looks, SIZE } = require('../src/looks');
  const file = path.join(tmp(t), 'event');
  const looks = new Looks(file);
  const one = Buffer.alloc(SIZE, 7), two = Buffer.alloc(SIZE, 250);
  looks.set('a-1', one);
  looks.set('b-1', two);
  looks.save(new Set(['b-1', 'c-1'])); // a is no longer in the event
  const again = new Looks(file);
  assert.equal(again.get('a-1'), undefined);
  assert.deepEqual(Buffer.from(again.get('b-1')), two);
  fs.writeFileSync(file, fs.readFileSync(file).subarray(0, 200));
  assert.equal(new Looks(file).get('b-1'), undefined);
  fs.writeFileSync(file, 'nonsense');
  assert.equal(new Looks(file).get('b-1'), undefined);
});

test('the model runs here and sees which photos are alike', async (t) => {
  const { Embedder } = require('../src/embedder');
  const sharp = require('../src/sharp');
  const dir = tmp(t);
  const draw = (name, color, x) => sharp(Buffer.from(`<svg width="400" height="300"><rect width="400" height="300" fill="${color}"/><circle cx="${x}" cy="150" r="70" fill="#fd0"/><path d="M0 250h400v50H0z" fill="#135"/></svg>`)).webp().toFile(path.join(dir, name));
  await Promise.all([draw('a', '#48c', 180), draw('b', '#49c', 200), sharp({ create: { width: 400, height: 300, channels: 3, background: '#a33', noise: { type: 'gaussian', mean: 120, sigma: 60 } } }).webp().toFile(path.join(dir, 'c'))]);
  const embedder = new Embedder();
  t.after(() => embedder.close());
  const [a, b, c] = (await Promise.all(['a', 'b', 'c'].map((n) => embedder.look(path.join(dir, n))))).map((v) => similar.unpackLook(v));
  assert.ok(similar.alike(a, b) > 0.8 && similar.alike(a, c) < 0.5, `${similar.alike(a, b)} ${similar.alike(a, c)}`);
  await assert.rejects(embedder.look(path.join(dir, 'missing')));
  assert.equal(embedder.broken, false); // one bad photo does not turn it off
});

test('without a working model it says so once and gives up', async (t) => {
  const { Embedder } = require('../src/embedder');
  const embedder = new Embedder('/no/such/model');
  t.after(() => embedder.close());
  t.mock.method(console, 'error', () => {});
  await assert.rejects(embedder.look('/x'));
  assert.equal(embedder.broken, true);
  await assert.rejects(embedder.look('/x'), /not available/);
});

const facing = require('../src/facing');
const aFace = (x, y, w = 0.1, more = {}) => ({ x, y, w, h: w * 1.3, closed: 0.1, sharp: [0.5, 0.4, null, null], ...more });

test('only the main people of a photo count, from left to right', () => {
  const left = aFace(0.1, 0.2, 0.1, { closed: 0.8 }), right = aFace(0.6, 0.2), passerBy = aFace(0.4, 0.2, 0.02, { closed: 0.9 });
  assert.deepEqual(facing.people([right, passerBy, left]), [left, right]);
  assert.equal(facing.shutCount([right, passerBy, left]), 1);
  assert.equal(facing.shutCount([aFace(0, 0, 0.1, { closed: null })]), 0); // not seen well enough
  assert.equal(facing.shutCount(undefined), 0);
  assert.equal(facing.shutCount([]), 0);
});

test('the same people are found in another shot by how they stand together', () => {
  const people = [aFace(0.1, 0.3), aFace(0.3, 0.25), aFace(0.5, 0.32), aFace(0.7, 0.28)];
  // The camera moved and went closer, and the order in the list is another.
  const moved = people.map((f) => ({ ...f, x: f.x * 1.2 - 0.1, y: f.y * 1.2 - 0.05, w: f.w * 1.2, h: f.h * 1.2 }));
  assert.deepEqual(facing.match(people, [...moved].reverse()), moved);
  // One left, one came: the others are still right, and nobody is made up.
  const other = [moved[0], moved[1], moved[3], aFace(0.95, 0.9, 0.12)];
  assert.deepEqual(facing.match(people, other), [moved[0], moved[1], null, moved[3]]);
  // A moved camera in an upright photo of the same scene.
  const upright = people.map((f) => ({ ...f, y: f.y / 1.5, h: f.h / 1.5 }));
  assert.deepEqual(facing.match(people, upright, 1, 1.5), upright);
});

test('it gives up when it is not clear who is who', () => {
  assert.deepEqual(facing.match([aFace(0.1, 0.1), aFace(0.3, 0.1)], [aFace(0.8, 0.7)]), [null, null]);
  assert.deepEqual(facing.match([aFace(0.1, 0.1)], []), [null]);
  const only = aFace(0.7, 0.5, 0.12);
  assert.deepEqual(facing.match([aFace(0.1, 0.1)], [only]), [only]); // one person in each
  assert.deepEqual(facing.match([aFace(0.1, 0.1)], [aFace(0.12, 0.1, 0.02), only]), [only]); // and a passer-by
});

test('people who moved are not taken for each other', () => {
  const before = [aFace(0.1, 0.3), aFace(0.3, 0.25), aFace(0.5, 0.32), aFace(0.7, 0.28)];
  const after = [aFace(0.15, 0.6), aFace(0.4, 0.1, 0.13), aFace(0.62, 0.5, 0.08), aFace(0.85, 0.15)];
  assert.deepEqual(facing.match(before, after), [null, null, null, null]);
  assert.deepEqual(facing.match(before.slice(0, 2), [aFace(0.45, 0.3), aFace(0.8, 0.6)]), [null, null]);
  const still = [aFace(0.12, 0.31), aFace(0.31, 0.24)]; // two people who only moved a little
  assert.deepEqual(facing.match(before.slice(0, 2), still), still);
});

test('a face is called sharper only when that is clear', () => {
  const sharp = (...v) => aFace(0, 0, 0.1, { sharp: v });
  assert.deepEqual([...facing.sharper([sharp(0.5, 0.4), sharp(0.5, 0.1), null])], [0]);
  assert.deepEqual([...facing.sharper([sharp(0.5, 0.4), sharp(0.5, 0.35), sharp(0.4, 0.1)])], [0, 1]);
  assert.deepEqual([...facing.sharper([sharp(0.5, 0.4), sharp(0.5, 0.35)])], []);
  // Compared at a size both have, so that more pixels alone are no advantage.
  assert.deepEqual([...facing.sharper([sharp(0.5, 0.4), sharp(0.5, null)])], []);
  assert.deepEqual([...facing.sharper([sharp(0.5, 0.4), sharp(null, null)])], []);
  assert.deepEqual([...facing.sharper([null, null])], []);
});

test('notes about photos are saved per event, and others are ignored', (t) => {
  const { Notes } = require('../src/notes');
  const file = path.join(tmp(t), 'n');
  const notes = new Notes(file, 'faces/1');
  notes.set('a-1', [aFace(0, 0)]);
  notes.set('b-1', []);
  notes.save(new Set(['b-1', 'a-1']));
  assert.deepEqual(new Notes(file, 'faces/1').get('a-1'), [aFace(0, 0)]);
  assert.deepEqual(new Notes(file, 'faces/1').get('b-1'), []); // looked at, and nobody there
  assert.equal(new Notes(file, 'faces/2').get('a-1'), undefined);
  notes.set('c-1', []);
  notes.save(new Set(['b-1'])); // a and c are no longer in the event
  assert.equal(new Notes(file, 'faces/1').get('a-1'), undefined);
  fs.writeFileSync(file, 'nonsense');
  assert.equal(new Notes(file, 'faces/1').get('b-1'), undefined);
});

test('the squares looked at cover the whole picture', () => {
  const { squares } = require('../src/faces');
  for (const [w, h] of [[600, 400], [400, 600], [1000, 200]]) for (const level of [1, 2, 4]) {
    const list = squares(w, h, level);
    for (let x = 1; x < w; x += 23) for (let y = 1; y < h; y += 23) {
      assert.ok(list.some((s) => x >= s.x && x <= s.x + s.side && y >= s.y && y <= s.y + s.side), `${w}x${h} ${level} ${x},${y}`);
    }
  }
});

test('faces are found with their eyes and sharpness, near, far and turned', async (t) => {
  const { FaceFinder } = require('../src/embedder');
  const sharp = require('../src/sharp');
  const dir = tmp(t);
  const source = path.join(__dirname, 'face.jpg'); // MediaPipe itself puts the eyes at 0.02 and the nose at 128, 102 of 260
  const big = await sharp(source).resize(780).toBuffer();
  const put = (name, side, left, top, extra = (s) => s) => sharp(source).resize(side).toBuffer().then((input) =>
    extra(sharp({ create: { width: 1600, height: 1000, channels: 3, background: '#456' } }).composite([{ input, left, top }]).jpeg({ quality: 92 })).toFile(path.join(dir, name)));
  await Promise.all([
    put('two.jpg', 260, 900, 600),
    sharp(big).blur(5).toFile(path.join(dir, 'soft.jpg')), sharp(big).toFile(path.join(dir, 'clear.jpg')),
    sharp(big).composite([{ input: { create: { width: 780, height: 780, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 20 } } }, blend: 'soft-light' }]).jpeg({ quality: 95 }).toFile(path.join(dir, 'grainy.jpg')),
    sharp(source).rotate(90).withMetadata({ orientation: 8 }).toFile(path.join(dir, 'turned.jpg')),
    sharp({ create: { width: 800, height: 600, channels: 3, background: '#a33', noise: { type: 'gaussian', mean: 120, sigma: 40 } } }).jpeg().toFile(path.join(dir, 'none.jpg')),
  ]);
  const finder = new FaceFinder();
  t.after(() => finder.close());
  const find = (name) => finder.find(path.join(dir, name));
  const [[near], [far], [soft], [clear], [turned], none] = [await finder.find(source), await find('two.jpg'), await find('soft.jpg'), await find('clear.jpg'), await find('turned.jpg'), await find('none.jpg')];
  const [grainy] = await find('grainy.jpg');
  const close = (a, b, by) => assert.ok(Math.abs(a - b) <= by, `${a} is not ${b}`);
  close(near.x + near.w / 2, 130 / 260, 0.03);
  close(near.closed, 0.02, 0.05);
  assert.ok(near.x < 128 / 260 && near.y < 102 / 260 && near.y + near.h > 138 / 260);
  close(far.x + far.w / 2, (900 + 130) / 1600, 0.02);
  close(turned.x, near.x, 0.03); // the way it is shown, not the way it is stored
  assert.ok(clear.sharp[2] > 2 * soft.sharp[2], `${clear.sharp} ${soft.sharp}`);
  assert.deepEqual([...facing.sharper([clear, soft])], [0]);
  assert.deepEqual([...facing.sharper([clear, grainy])], []); // grain is not sharpness
  assert.deepEqual(none, []);
});

// ---- people ----
const { group, pack } = require('../src/grouping');
/** A made-up print of a person: the same numbers with a little noise, different for everyone. */
function aPrint(person, noise = 0.3, seed = 1) {
  const random = (n) => { const x = Math.sin(n * 12.9898) * 43758.5453; return (x - Math.floor(x)) * 2 - 1; };
  return Int8Array.from({ length: 128 }, (_, i) => 60 * random(person * 1000 + i) + 60 * noise * random(seed * 7919 + person * 31 + i));
}
const shape = (groups) => [...groups].map((g) => groups.indexOf(g)); // the same for the same division

test('faces are sorted into people, also in batches', () => {
  const faces = Array.from({ length: 60 }, (_, i) => ({ photo: `p${i}`, print: aPrint(i % 5, 0.5, i) }));
  const wanted = faces.map((_, i) => i % 5);
  assert.deepEqual(shape(group(faces)), wanted);
  assert.deepEqual(shape(group(faces, { batch: 7 })), wanted);
  assert.deepEqual([...group([])], []);
});

test('nobody is twice in one photo, and what the user said is kept', () => {
  const a = (photo, more) => ({ photo, print: aPrint(1, 0.3, photo.length), ...more });
  assert.deepEqual(shape(group([a('x'), a('x')])), [0, 1]);
  assert.deepEqual(shape(group([a('x'), a('zzz', { sure: '7' })])), [0, 0]);
  assert.deepEqual(shape(group([a('yy', { not: ['7'] }), a('zzz', { sure: '7' })])), [0, 1]);
  assert.deepEqual(shape(group([a('x', { sure: '7' }), a('yy', { sure: '8' })])), [0, 1]);
  const other = { photo: 'w', print: aPrint(2), sure: '7' };
  assert.deepEqual(shape(group([a('x', { sure: '7' }), other])), [0, 0]);
});

const { People, nameOf } = require('../src/people');
const withPeople = (t) => {
  const dir = path.join(tmp(t), 'event');
  const photos = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, key: '1-1' }));
  const people = new People(dir);
  const who = { a: [1, 2], b: [1], c: [2, 1], d: [2, 3], e: [] }; // 3 is there only once
  for (const p of photos) people.add(p, who[p.id].map((n, i) => pack(aPrint(n, 0.3, i + p.id.charCodeAt(0)))));
  const regroup = (q = people) => { const faces = q.faces(photos); q.settle(faces, require('../src/grouping').people({ faces })); };
  const faces = () => [aFace(0.1, 0.1, 0.2), aFace(0.6, 0.1, 0.2)];
  const list = (q = people) => q.list(photos, faces);
  regroup();
  return { dir, photos, people, regroup, list };
};

test('people are listed once they are in two photos, and keep their number', (t) => {
  const { people, regroup, list, photos } = withPeople(t);
  const first = list();
  assert.equal(first.list.length, 2);
  const [[one, two]] = [first.who.a];
  assert.deepEqual(first.who, { a: [one, two], b: [one], c: [two, one], d: [two, null] });
  regroup();
  assert.deepEqual(list(), first);
  assert.ok(people.has(photos[4]) && !people.has({ id: 'a', key: '2-2' })); // a changed file is looked at again
});

test('names, joining and taking photos away last, and can be undone', (t) => {
  const { dir, people, regroup, list, photos } = withPeople(t);
  const [one, two] = list().who.a;
  people.rename(one, '  Asha ');
  people.savePrints(photos);
  const again = new People(dir);
  assert.equal(list(again).list.find((p) => p.id === one).name, 'Asha');

  people.remove(one, [photos[1]]);
  assert.equal(list().who.b, undefined);
  regroup();
  assert.equal(list().who.b, undefined); // not put back, however alike
  assert.equal(list().who.a[0], one);
  assert.ok(people.undo());
  assert.deepEqual(list().who.b, [one]);

  people.join(two, one);
  regroup();
  assert.deepEqual(list().list.map((p) => [p.id, p.name]), [[one, 'Asha']]);
  assert.deepEqual(list().who.d, [one, null]);
  assert.throws(() => people.rename(two, 'x'), /no longer/);
  people.undo();
  assert.equal(list().list.length, 2);
  people.undo(); // the name
  assert.equal(people.undo(), false);
  assert.ok(list().list.every((p) => !p.name));
});

test('a photo taken away from someone stays away after joining them with another', (t) => {
  const people = new People(path.join(tmp(t), 'event'));
  const photos = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, key: '1-1' }));
  photos.forEach((p, i) => people.add(p, [pack(aPrint(1, 0.3, i))]));
  const faces = people.faces(photos);
  people.settle(faces, [0, 0, 0, 1, 1, 1]); // the same person, twice in the list
  const who = () => people.list(photos, () => [aFace(0.1, 0.1, 0.2)]).who;
  const one = who().p0[0], two = who().p3[0];
  people.remove(one, [photos[1]]);
  people.join(one, two);
  const now = people.faces(photos);
  people.settle(now, require('../src/grouping').people({ faces: now }));
  assert.deepEqual(who(), { p0: [two], p2: [two], p3: [two], p4: [two], p5: [two] });
});

test('the people of an event come along to another folder, or are forgotten', (t) => {
  const { dir, people, photos, list } = withPeople(t);
  const [one] = list().who.a;
  people.rename(one, 'Asha');
  const moved = photos.slice(0, 4).map((p) => ({ id: `new-${p.id}`, key: '2-1' }));
  people.follow(new Map(moved.map((p, i) => [nameOf(photos[i]), nameOf(p)])));
  const now = people.list(moved, () => [aFace(0.1, 0.1, 0.2), aFace(0.6, 0.1, 0.2)]);
  assert.equal(now.who['new-b'][0], one);
  assert.equal(now.list.find((p) => p.id === one).name, 'Asha');
  assert.ok(people.has(moved[0]) && !people.has(photos[0]));
  people.forget();
  assert.ok(!fs.existsSync(dir));
  people.save(); // work that was still going on must not bring it back
  people.savePrints(moved);
  assert.ok(!fs.existsSync(dir));
});

test('photos can be narrowed to one person', () => {
  const { matcher } = require('../src/filter');
  const only = matcher({ text: '', from: '', to: '', camera: null, person: '3' });
  assert.deepEqual([{ people: ['3'] }, { people: [null, '4'] }, {}].map(only), [true, false, false]);
});

test('a face is described for telling people apart only when asked, and a portrait shows it', async (t) => {
  const { FaceFinder } = require('../src/embedder');
  const { portrait } = require('../src/render');
  const sharp = require('../src/sharp');
  const dir = tmp(t), file = path.join(__dirname, 'face.jpg'), finder = new FaceFinder();
  t.after(() => finder.close());
  const turned = path.join(dir, 'turned.jpg'), small = path.join(dir, 'small.jpg'), out = path.join(dir, 'face.webp');
  await sharp(file).modulate({ brightness: 0.7 }).rotate(12, { background: '#555' }).jpeg().toFile(turned);
  await sharp(file).resize(60).extend({ top: 300, left: 300, right: 300, bottom: 300, background: '#555' }).jpeg().toFile(small);
  const [[plain], [a], [b], [c]] = await Promise.all([finder.find(file), finder.find(file, true), finder.find(turned, true), finder.find(small, true)]);
  assert.ok(!('print' in plain));
  assert.equal(c?.print ?? null, null); // too few pixels to say
  const [p, q] = [a, b].map((f) => new Int8Array(Buffer.from(f.print, 'base64')));
  const dot = (u, v) => u.reduce((sum, x, i) => sum + x * v[i], 0);
  assert.ok(dot(p, q) / Math.sqrt(dot(p, p) * dot(q, q)) > 0.8);
  await portrait({ source: file, box: a, out });
  const { width, height } = await sharp(out).metadata();
  assert.deepEqual([width, height], [240, 240]);
});
