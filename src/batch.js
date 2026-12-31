'use strict';
const path = require('path');
const { copyTogether, moveTogether } = require('./move');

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
      targets = await moveTogether([photo.file, photo.live?.file].filter(Boolean), folder);
    } catch (err) {
      failed.push({ name: path.basename(photo.file), error: err.message });
    }
    if (targets) {
      moved.push(photo.id);
      added.push(...library.relocate([{ photo, file: targets[0], liveFile: targets[1] }], step));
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
      const targets = await copyTogether([photo.file, photo.live?.file].filter(Boolean), folder);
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
        continue; // keep a Live Photo's clip while its photo is still here
      }
      moved.push(photo.id);
      try { library.forget([photo], step); } catch (err) { broken ??= err; }
      if (photo.live) {
        try { await trashItem(photo.live.file); } catch (err) {
          failed.push({ name: path.basename(photo.live.file), error: err.message });
        }
      }
      await onMoved?.(photo);
    }
  };
  await Promise.all(Array.from({ length: 4 }, lane));
  if (broken) throw broken;
  return { moved, failed };
}

module.exports = { copyPhotos, movePhotos, trashPhotos };
