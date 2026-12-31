'use strict';
const fs = require('fs/promises');
const path = require('path');
const { copyTogether, moveTogether } = require('./move');
const { filesOf, sidecarsOf, pickChanges, pickFiles, isDarktables, stemOf } = require('./sidecar');

// Each photo is recorded as soon as its file has moved, so a rescan, an error or
// closing the app part-way never loses the marks or undo of what is already done.

/** Move photos into a folder. Reports each failure separately. */
async function movePhotos(library, photos, folder, { stopped = () => false, onProgress, onMoved } = {}) {
  const step = { type: 'move', moves: [] };
  const moved = [];
  const added = [];
  const failed = [];
  let already = 0;
  for (const [i, photo] of photos.entries()) {
    if (stopped()) break;
    if (path.dirname(photo.file) === path.resolve(folder)) { already++; continue; }
    let targets;
    try {
      targets = await moveTogether([...filesOf(photo), ...(await sidecarsOf(photo)).own], folder);
    } catch (err) {
      failed.push({ name: path.basename(photo.file), error: err.message });
    }
    if (targets) {
      moved.push(photo.id);
      added.push(...library.relocate([{ photo, files: targets.slice(0, filesOf(photo).length) }], step));
      await onMoved?.(photo);
    }
    await onProgress?.({ done: i + 1, total: photos.length });
  }
  return { folder, moved, added, already, failed };
}

/** Copy photos into a folder, leaving the originals and their marks alone. */
async function copyPhotos(library, photos, folder, { stopped = () => false, onProgress } = {}) {
  const copied = [];
  const added = [];
  const failed = [];
  let already = 0;
  for (const [i, photo] of photos.entries()) {
    if (stopped()) break;
    try {
      const { own, shared } = await sidecarsOf(photo);
      const targets = await copyTogether(filesOf(photo), folder, [...own, ...shared]);
      if (targets) {
        copied.push(photo.id);
        added.push(...await library.add(targets));
      } else already++;
    } catch (err) {
      failed.push({ name: path.basename(photo.file), error: err.message });
    }
    await onProgress?.({ done: i + 1, total: photos.length });
  }
  return { folder, copied, added, already, failed };
}

/** Trash photos, a few at a time. One failure must not hide what did or did not move. */
async function trashPhotos(library, photos, { trashItem, stopped = () => false, onMoved }) {
  const step = { type: 'trash' };
  const moved = [];
  const failed = [];
  let broken = null; // the marks could not be saved, so go no further
  let next = 0;
  const lane = async () => {
    while (next < photos.length && !broken && !stopped()) {
      const photo = photos[next++];
      try {
        await library.verify(photo);
        await trashItem(photo.file); // never deletes permanently
      } catch (err) {
        failed.push({ name: path.basename(photo.file), error: err.message });
        continue; // keep its other files while the photo is still here
      }
      moved.push(photo.id);
      try { library.forget([photo], step); } catch (err) { broken ??= err; }
      let all = true;
      for (const file of filesOf(photo).slice(1)) {
        try { await trashItem(file); } catch (err) {
          all = false;
          failed.push({ name: path.basename(file), error: err.message });
        }
      }
      // Edits stay if a file they may belong to does.
      const { own } = all ? await sidecarsOf(photo).catch(() => ({ own: [] })) : { own: [] };
      for (const file of own) {
        try { await trashItem(file); } catch (err) {
          if (await fs.stat(file).then(() => true, () => false)) failed.push({ name: path.basename(file), error: err.message });
        }
      }
      await onMoved?.(photo);
    }
  };
  await Promise.all(Array.from({ length: 4 }, lane));
  if (broken) throw broken;
  return { moved, failed };
}

/**
 * Write the marks into .xmp files beside the photos, for other apps to read. The
 * photos are not touched. Photos without a mark only lose what was written for them
 * before: a copy, or a photo whose mark was lost, keeps the picks in its sidecar.
 * @param read async (file) => the sidecar's tags as { 'XMP-xmp:Rating': 5, ... }
 * @param write async (file, tags) adds to or creates a sidecar; null removes a tag
 */
async function savePicks(library, photos, { read, write, stopped = () => false, onProgress }) {
  const listed = new Map(); // folder -> names in it, and whether each is a plain file
  const namesIn = async (dir) => {
    if (!listed.has(dir)) listed.set(dir, new Map((await fs.readdir(dir, { withFileTypes: true })).map((e) => [e.name, e.isFile()])));
    return listed.get(dir);
  };
  /** Resolves false if darktable's own files kept a mark from being written. */
  async function save(part, mark) {
    const before = library.savedPick(part);
    if (!mark && !before) return true;
    const names = await namesIn(path.dirname(part.file));
    const stem = stemOf(part.file);
    const wrote = { ...before };
    let written = false;
    for (const file of pickFiles(part.file, [...names.keys()])) {
      const name = path.basename(file);
      if (!mark && !names.has(name)) continue;
      if (names.get(name) === false) throw new Error(`${name} is a link or a folder`);
      const tags = names.has(name) ? await read(file) : {};
      if (isDarktables(tags)) continue;
      const which = name.slice(stem.length); // stays the same when the photo is renamed
      const next = pickChanges(tags, mark, before?.[which], name.length === stem.length + 4);
      if (Object.keys(next.changes).length) await write(file, next.changes);
      names.set(name, true);
      written = true;
      if (mark) wrote[which] = next.wrote; else delete wrote[which];
      library.setSavedPick(part, wrote);
    }
    return written || !mark;
  }
  const failed = [];
  let saved = 0;
  let left = 0;
  try {
    for (const [i, photo] of photos.entries()) {
      if (stopped()) break;
      const mark = library.markOn(photo);
      try {
        if (mark) await library.verify(photo);
        const done = [await save(photo, mark)];
        if (photo.raw) done.push(await save(photo.raw, mark));
        if (mark) { if (done.includes(true)) saved++; else left++; }
      } catch (err) {
        failed.push({ name: path.basename(photo.file), error: err.message });
      }
      await onProgress?.({ done: i + 1, total: photos.length });
    }
  } finally {
    library.saveSavedPicks();
  }
  return { saved, left, failed };
}

module.exports = { copyPhotos, movePhotos, trashPhotos, savePicks };
