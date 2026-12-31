'use strict';
const fs = require('fs/promises');
const path = require('path');
const { kindOf } = require('./formats');

// Small files that other apps keep beside a photo: .xmp (Lightroom, darktable,
// digiKam) and .AAE (iPhone edits). They are named after the photo without its
// extension (IMG_1.xmp) or with it (IMG_1.CR2.xmp).

const SIDECAR = /\.(xmp|aae)$/i;
const stemOf = (file) => path.basename(file, path.extname(file));

/** A photo's files, always in this order: the one shown, its Live Photo clip, its RAW. */
const filesOf = (photo) => [photo.file, photo.live?.file, photo.raw?.file].filter(Boolean);

/** What a file named after one photo is called once that photo has another path. */
const renamed = (file, from, to) => path.join(path.dirname(to), stemOf(to) + path.basename(file).slice(stemOf(from).length));

/**
 * The sidecars beside a photo, looked up when needed as other apps add them at any
 * time. `own` belong to this photo alone. `shared` would fit another photo of the
 * same name too, such as an unrelated IMG_1.PNG, so they must stay while it does.
 */
async function sidecarsOf(photo) {
  const dir = path.dirname(photo.file);
  const stem = stemOf(photo.file);
  const mine = new Set(filesOf(photo).map((f) => path.basename(f)));
  const entries = (await fs.readdir(dir, { withFileTypes: true })).filter((e) => e.name.startsWith(stem));
  const names = entries.map((e) => e.name);
  const others = names.filter((n) => !mine.has(n) && kindOf(n) && stemOf(n) === stem);
  const rawIn = (list) => list.some((n) => kindOf(n) === 'raw');
  const own = [];
  const shared = [];
  for (const entry of entries) {
    const { name } = entry;
    if (!SIDECAR.test(name) || !entry.isFile()) continue; // a link could lead to any file
    const of = stemOf(name);
    if (mine.has(of)) own.push(path.join(dir, name));
    if (of !== stem) continue;
    const xmp = name.toLowerCase().endsWith('.xmp');
    // Lightroom writes IMG_1.xmp for the RAW file of that name, not for the others.
    if (xmp && rawIn(others) && !rawIn([...mine])) continue;
    const alone = !others.length || (xmp && rawIn([...mine]) && !rawIn(others));
    (alone ? own : shared).push(path.join(dir, name));
  }
  return { own, shared };
}

const RATING = 'XMP-xmp:Rating';
const PICK = 'XMP-xmpDM:Pick'; // Lightroom's flag: 1 picked, -1 rejected
const LABEL = 'XMP-digiKam:PickLabel'; // 3 accepted, 1 rejected
const FAVORITE = { rating: 5, pick: 1, label: 3 };
const REJECTED = { rating: -1, pick: -1, label: 1 };

/**
 * What to change in a sidecar so that it says what the mark says.
 *
 * Stars given in another app stay, and a photo without a mark loses only what was
 * written here before. A rejected photo gets a rating of -1, which is how darktable
 * and others store it. Not in a file named as Lightroom does (IMG_1.xmp): there
 * darktable takes -1 for "one star more", and Lightroom goes by the flag.
 * @param tags what the sidecar holds now
 * @param wrote the rating written here before, null if none, undefined if this
 *   sidecar was never written
 * @returns { changes, wrote } with the tags to set, or to remove where null
 */
function pickChanges(tags, mark, wrote, lightroom) {
  const number = (tag) => (tags[tag] == null || tags[tag] === '' ? null : Number(tags[tag]));
  const now = { rating: number(RATING), pick: number(PICK), label: number(LABEL) };
  const ours = now.rating !== null && now.rating === wrote;
  const next = { ...now };
  let rating = null;
  if (mark) {
    const { rating: wanted, ...flags } = mark === 'favorite' ? FAVORITE : REJECTED;
    Object.assign(next, flags);
    if (!(now.rating > 0) || ours) {
      if (wanted > 0 || !lightroom) rating = wanted;
      if (rating !== null || ours) next.rating = rating;
    }
  } else if (wrote !== undefined) {
    if ([FAVORITE, REJECTED].some((m) => now.pick === m.pick && now.label === m.label)) { next.pick = null; next.label = null; }
    if (ours) next.rating = null;
  }
  const changes = {};
  for (const [key, tag] of [['rating', RATING], ['pick', PICK], ['label', LABEL]]) if (next[key] !== now[key]) changes[tag] = next[key];
  return { changes, wrote: mark ? rating : undefined };
}

/** darktable knows its own files by their exact text, which would not survive a change. */
const isDarktables = (tags) => Object.keys(tags).some((tag) => tag.startsWith('XMP-darktable:'));

/**
 * Where a file's mark is written, given the names in its folder. RAW files use the
 * name Lightroom looks for. Other formats use the full name, which cannot be mistaken
 * for another file's. So do DNG files: Lightroom keeps its edits inside them, and
 * users report that a newer IMG_1.xmp makes it drop those.
 */
function pickFiles(file, names) {
  const base = path.basename(file);
  const stem = stemOf(file);
  const find = (name) => names.find((n) => n.toLowerCase() === `${name}.xmp`.toLowerCase() && n.startsWith(name));
  const full = find(base);
  const oneRaw = kindOf(file) === 'raw' && !/\.dng$/i.test(file) && names.filter((n) => stemOf(n) === stem && kindOf(n) === 'raw').length === 1;
  const wanted = oneRaw ? [find(stem) || `${stem}.xmp`, full] : [full || `${base}.xmp`];
  return wanted.filter(Boolean).map((n) => path.join(path.dirname(file), n));
}

module.exports = { filesOf, renamed, sidecarsOf, pickChanges, pickFiles, isDarktables, stemOf };
