'use strict';
const fs = require('fs/promises');
const path = require('path');
const { copyTogether, moveTogether } = require('./move');
const { filesOf, sidecarsOf, pickChanges, pickFiles } = require('./sidecar');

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
 * Write the marks into .xmp files beside the photos, for other apps to read. Photos
 * without a mark only lose what an earlier call wrote. The photos are not touched.
 * @param read async (file) => the sidecar's tags as { 'XMP-xmp:Rating': 5, ... }
 * @param write async (file, tags) adds to or creates a sidecar; null removes a tag
 */
async function savePicks(library, photos, { read, write, stopped = () => false, onProgress }) {
  const listed = new Map();
  const namesIn = async (dir) => {
    if (!listed.has(dir)) listed.set(dir, await fs.readdir(dir));
    return listed.get(dir);
  };
  const failed = [];
  let saved = 0; // photos whose mark is now in their sidecars
  for (const [i, photo] of photos.entries()) {
    if (stopped()) break;
    const mark = library.markOn(photo);
    try {
      if (mark) await library.verify(photo);
      const names = await namesIn(path.dirname(photo.file));
      for (const part of [photo.file, photo.raw?.file].filter(Boolean)) {
        for (const file of pickFiles(part, names)) {
          const exists = names.includes(path.basename(file));
          if (!exists && !mark) continue;
          const changes = pickChanges(exists ? await read(file) : {}, mark);
          if (changes) await write(file, changes);
          if (!exists) names.push(path.basename(file));
        }
      }
      if (mark) saved++;
    } catch (err) {
      failed.push({ name: path.basename(photo.file), error: err.message });
    }
    await onProgress?.({ done: i + 1, total: photos.length });
  }
  return { saved, failed };
}

module.exports = { copyPhotos, movePhotos, trashPhotos, savePicks };
