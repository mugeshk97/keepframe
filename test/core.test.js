'use strict';
const test = require('node:test');
const assert = require('node:assert');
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
  const still = lib.relocate([{ id: a.id, file: targets[0] }, { id: b.id, file: targets[1] }]);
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
  assert.deepEqual(lib.relocate([{ id: p['a.jpg'], file }]), []);
  const undone = await lib.undo(moveAll);
  assert.deepEqual(undone.restored.map((v) => [v.id, v.favorite]), [[p['a.jpg'], true]]);
  assert.deepEqual([fs.readdirSync(dir).sort(), fs.readdirSync(out)], [['a.jpg', 'b.jpg'], ['a.jpg']]);
  assert.equal((await lib.undo(moveAll)).changed[0].favorite, false);
});

test('undoing a move never overwrites a file that took the old name', async (t) => {
  const { moveAll, moveTogether } = require('../src/move');
  const { dir, lib, photos: p } = await library(t, ['a.jpg']);
  const [file] = await moveTogether([path.join(dir, 'a.jpg')], tmp(t));
  lib.relocate([{ id: p['a.jpg'], file }]);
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
  lib.relocate([{ id: p['a.jpg'], file }]);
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
  const [moved] = lib.relocate([{ id: v.id, file: to[0], liveFile: to[1] }]);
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
  await new Promise((r) => setTimeout(r, 100));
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
