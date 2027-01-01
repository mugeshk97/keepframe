'use strict';
const fs = require('fs/promises');
const { statSync } = require('fs');
const path = require('path');
const crypto = require('crypto');
const { kindOf, mimeOf } = require('./formats');
const { filesOf, renamed, sidecarsOf } = require('./sidecar');
const { resolveDate } = require('./dates');
const { readJson, writeJson } = require('./store');

const INDEX_VERSION = 3;
const HISTORY = 200;
const idOf = (file) => crypto.createHash('sha1').update(file).digest('hex').slice(0, 20);
/** Changes whenever the file's content does. */
const keyOf = (stat) => `${Math.round(stat.mtimeMs)}-${stat.size}`;
const text = (v) => (v == null || typeof v === 'object' ? '' : String(v).trim());

function summarize(tags, file, stat) {
  const kind = kindOf(file);
  const { time, source } = resolveDate(tags, path.basename(file), stat.mtimeMs, kind === 'video');
  let width = Number(tags.ImageWidth) || 0;
  let height = Number(tags.ImageHeight) || 0;
  const turned = kind === 'heic' || kind === 'video'
    ? /\b(90|270)\b/.test(String(tags.Rotation ?? ''))
    : Number(tags.Orientation) >= 5;
  if (turned) [width, height] = [height, width];
  const make = text(tags.Make);
  const model = text(tags.Model);
  const camera = model.toLowerCase().startsWith(make.toLowerCase()) ? model : `${make} ${model}`;
  return {
    time, dateSource: source, width, height, camera: camera.trim(),
    duration: kind === 'video' ? seconds(tags.Duration) : 0,
    burst: text(tags.BurstUUID),
    contentId: text(tags.ContentIdentifier ?? tags.MediaGroupUUID),
  };
}

/** exiftool gives a number, "12.5 s" or "0:01:23". */
function seconds(value) {
  const parts = String(value ?? '').replace(/ s.*$/, '').split(':').map(Number);
  const total = parts.reduce((sum, n) => sum * 60 + n, 0);
  return Number.isFinite(total) ? total : 0;
}

/** Group files that could be one photo: same folder, same name. */
function groupByStem(files) {
  const groups = new Map();
  for (const file of files) {
    const stem = file.slice(0, -path.extname(file).length);
    if (!groups.has(stem)) groups.set(stem, []);
    groups.get(stem).push(file);
  }
  return [...groups.values()];
}

/** Attach a Live Photo's clip to its photo. Apple writes the same identifier into both files. */
function pairLive(items) {
  const clips = items.filter((p) => p.contentId && kindOf(p.file) === 'video');
  for (const clip of clips) {
    const still = items.find((p) => kindOf(p.file) !== 'video' && p.contentId === clip.contentId && !p.live);
    if (still) still.live = clip;
  }
  const attached = new Set(items.map((p) => p.live).filter(Boolean));
  return items.filter((p) => !attached.has(p));
}

/**
 * Attach a RAW file to the JPEG or HEIC the camera saved with it. The name alone is
 * not enough, as cameras reuse names, and trashing the photo trashes both files.
 */
function pairRaw(items) {
  const raws = items.filter((p) => kindOf(p.file) === 'raw');
  const stills = items.filter((p) => kindOf(p.file) === 'heic' || mimeOf(p.file) === 'image/jpeg');
  if (raws.length !== 1 || stills.length !== 1) return items;
  const [raw] = raws;
  const [still] = stills;
  if (raw.dateSource.startsWith('file') || still.dateSource.startsWith('file') || Math.abs(raw.time - still.time) > 2000) return items;
  still.live ??= raw.live;
  delete raw.live;
  still.raw = raw;
  return items.filter((p) => p !== raw);
}

/**
 * Whether the file now at another path is the one that had this key. Some drives round
 * the modified date. If a copy lost it altogether, the capture date has to be the same:
 * names repeat, and uncompressed RAW files even share their size.
 */
async function isSameFile(key, entry, file, stat, readTags) {
  const cut = key.lastIndexOf('-');
  if (Number(key.slice(cut + 1)) !== stat.size) return false;
  if (Math.abs(Number(key.slice(0, cut)) - stat.mtimeMs) <= 2000) return true;
  if (!entry || entry.dateSource.startsWith('file')) return false;
  const now = summarize(await readTags(file), file, stat);
  return now.time === entry.time && now.dateSource === entry.dateSource && now.camera === entry.camera;
}

/** The files of a photo that carry its mark. */
const marked = (p) => (p.raw ? [p, p.raw] : [p]);
/** Whether two records are the same photo, with the same content. */
const same = (a, b) => Boolean(a && b) && a.file === b.file && a.key === b.key && a.raw?.file === b.raw?.file && a.raw?.key === b.raw?.key;

/** Whether a mark was given to this very file, not to another that had its path. */
function holds(marks, { file, key }) {
  const given = marks.get(file);
  return given === null || given === key;
}

class Library {
  /** @param readTags async (file) => tags; injected so tests can run without exiftool */
  constructor(dataDir, readTags) {
    this.readTags = readTags;
    this.indexFile = path.join(dataDir, 'index.json');
    this.favFile = path.join(dataDir, 'favorites.json');
    const saved = readJson(this.indexFile, null);
    this.index = new Map(saved?.version === INDEX_VERSION ? saved.entries : []);
    this.rejectFile = path.join(dataDir, 'rejected.json');
    // Marks: path -> key of the photo that was marked, so that a different photo
    // at the same path does not inherit them. Earlier versions saved only paths;
    // those get the key from the last scan, or else (null) from the next one.
    const marks = (file) => new Map(readJson(file, []).map((e) => (typeof e === 'string' ? [e, this.index.get(e)?.key ?? null] : e)));
    this.favorites = marks(this.favFile);
    this.rejected = marks(this.rejectFile);
    // Marks written to sidecars: path -> { key, wrote: { '.xmp': rating or null } }, by
    // the sidecar's name after the photo's own. Only these are ever cleared again.
    this.picksFile = path.join(dataDir, 'saved-picks.json');
    this.picks = new Map(readJson(this.picksFile, []));
    this.photos = new Map();
    // Picture fingerprints, for finding similar photos: path -> { key, hash }
    this.analysisFile = path.join(dataDir, 'analysis.json');
    this.analysis = new Map(readJson(this.analysisFile, []));
    this.history = [];
    this.scanId = 0;
    this.saveEvery = 15000; // milliseconds between saves during a scan
    this.indexChanged = false;
    this.root = null;
  }

  async walk(root, onSkip) {
    const files = [];
    const stack = [root];
    while (stack.length) {
      const dir = stack.pop();
      let entries;
      try {
        entries = await fs.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if (dir === root) throw err;
        onSkip(dir);
        continue;
      }
      for (const e of entries) {
        if (e.name.startsWith('.')) continue; // hidden folders, macOS "._" files
        const full = path.join(dir, e.name);
        if (e.isDirectory()) stack.push(full);
        else if (e.isFile() && kindOf(e.name)) files.push(full);
      }
    }
    return files;
  }

  /** Scan a folder, reporting photos in batches. Resolves null if superseded by a newer scan. */
  async scan(root, onBatch) {
    const scanId = ++this.scanId;
    this.root = root;
    const current = () => scanId === this.scanId;
    this.photos = new Map();
    let skipped = 0;
    const files = await this.walk(root, () => { skipped++; });
    if (!current()) return null;

    let batch = [];
    let done = 0;
    let last = Date.now();
    let saved = last;
    const flush = () => {
      onBatch({ photos: batch, done, total: files.length });
      batch = [];
      last = Date.now();
    };
    const groups = groupByStem(files);
    let next = 0;
    const lane = async () => {
      while (next < groups.length && current()) {
        const items = [];
        for (const file of groups[next++]) {
          try { items.push(await this.load(file)); } catch { skipped++; } // vanished or unreadable
          done++;
        }
        if (!current()) return;
        for (const photo of pairRaw(pairLive(items))) {
          this.photos.set(photo.id, photo);
          batch.push(this.view(photo));
        }
        if (Date.now() - last > 700) flush();
        if (Date.now() - saved >= this.saveEvery) {
          // So that closing the app during a long first scan does not start it over.
          try { this.saveIndexIfChanged(); } catch { /* tried again at the end */ }
          saved = Date.now();
        }
      }
    };
    await Promise.all(Array.from({ length: 16 }, lane));
    if (!current()) return null;
    flush();

    const found = new Set(files);
    const prefix = root.endsWith(path.sep) ? root : root + path.sep;
    for (const file of this.index.keys()) {
      if (file.startsWith(prefix) && !found.has(file)) { this.index.delete(file); this.analysis.delete(file); }
    }
    this.adoptMarks();
    this.saveIndex();
    return { total: this.photos.size, skipped };
  }

  saveIndex() {
    writeJson(this.indexFile, { version: INDEX_VERSION, entries: [...this.index] });
    this.indexChanged = false;
  }
  saveIndexIfChanged() { if (this.indexChanged) this.saveIndex(); }

  async load(file) {
    const stat = await fs.stat(file);
    const key = keyOf(stat);
    let entry = this.index.get(file);
    if (entry?.key !== key) {
      let tags = {};
      let failed = false;
      try { tags = await this.readTags(file); } catch { failed = true; } // still listed, dated by name or mtime
      entry = { key, ...summarize(tags, file, stat) };
      if (!failed) { this.index.set(file, entry); this.indexChanged = true; }
    }
    return { id: idOf(file), file, size: stat.size, mtime: stat.mtimeMs, ...entry };
  }

  /** Whether a file is where a scan of the opened folder would find it. */
  shows(file) {
    const rel = path.relative(this.root, file);
    return !path.isAbsolute(rel) && !rel.split(path.sep).some((part) => part.startsWith('.'));
  }

  /** List new files that belong together, if they are inside the opened folder. */
  async add(files) {
    if (!files.every((f) => this.shows(f))) return [];
    const items = [];
    for (const file of files) {
      try { items.push(await this.load(file)); } catch { /* gone again; a rescan will tell */ }
    }
    const photos = pairRaw(pairLive(items));
    for (const p of photos) this.photos.set(p.id, p);
    return photos.map((p) => this.view(p));
  }

  /** What the window receives for each photo. */
  view(p) {
    const mark = this.markOn(p);
    return {
      id: p.id, key: p.key, name: path.basename(p.file), folder: path.dirname(p.file),
      ext: path.extname(p.file).slice(1).toUpperCase(), size: p.size + (p.raw?.size || 0), time: p.time,
      dateSource: p.dateSource, width: p.width, height: p.height, camera: p.camera,
      video: kindOf(p.file) === 'video', duration: p.duration, live: Boolean(p.live),
      raw: p.raw ? path.basename(p.raw.file) : '',
      favorite: mark === 'favorite', rejected: mark === 'rejected', burst: p.burst,
      hash: this.hashOf(p),
    };
  }

  hashOf(p) {
    const found = this.analysis.get(p.file);
    return found?.key === p.key ? found.hash ?? null : null;
  }

  /** Remember a fingerprint. Written to disk shortly after. */
  setHash(photo, hash) {
    this.analysis.set(photo.file, { key: photo.key, hash });
    this.saveAnalysisSoon();
  }
  saveAnalysisSoon() {
    if (this.analysisTimer) return;
    this.analysisTimer = setTimeout(() => {
      // Only a shortcut for the next start, so failing to save it stops nothing.
      try { this.saveAnalysis(); } catch (err) { console.error(`Fingerprints were not saved: ${err.message}`); }
    }, 3000);
    this.analysisTimer.unref(); // closing the app saves it anyway
  }
  saveAnalysis() {
    clearTimeout(this.analysisTimer);
    this.analysisTimer = null;
    writeJson(this.analysisFile, [...this.analysis]);
  }

  savedPick({ file, key }) {
    const found = this.picks.get(file);
    return found?.key === key ? found.wrote : null;
  }
  setSavedPick({ file, key }, wrote) {
    if (Object.keys(wrote).length) this.picks.set(file, { key, wrote }); else this.picks.delete(file);
  }
  saveSavedPicks() { writeJson(this.picksFile, [...this.picks]); }

  remember(entry) {
    this.history.push(entry);
    if (this.history.length > HISTORY) this.history.shift();
  }

  get(id) {
    const photo = this.photos.get(id);
    if (!photo) throw new Error('Unknown photo');
    return photo;
  }

  markOf(file) {
    const photo = this.photos.get(idOf(file));
    return photo ? this.markOn(photo) : null;
  }

  /**
   * A photo's mark. With a RAW file, both files must have been rejected: one that was
   * rejected alone, or before the other was there, must not take the other with it.
   */
  markOn(photo) {
    const files = marked(photo);
    if (files.some((f) => holds(this.favorites, f))) return 'favorite';
    return files.every((f) => holds(this.rejected, f)) ? 'rejected' : null;
  }

  /** How many of the listed photos are still undecided. */
  progress() {
    let left = 0;
    for (const p of this.photos.values()) if (!this.markOn(p)) left++;
    return { left, total: this.photos.size };
  }

  /** The first and last capture time, leaving out photos dated only by their file. */
  span() {
    let first = null;
    let last = null;
    for (const { time, dateSource } of this.photos.values()) {
      if (dateSource === 'file modified date') continue;
      if (first === null || time < first) first = time;
      if (last === null || time > last) last = time;
    }
    return { first, last };
  }

  /** Photos to represent the event, best first: favorites, then others, rejects and videos last. */
  covers(count = 3) {
    const rank = (p) => (kindOf(p.file) === 'video' ? 3 : 0) + ['favorite', null, 'rejected'].indexOf(this.markOn(p));
    return [...this.photos.values()].map((p) => [rank(p), p]).sort(([a, p], [b, q]) => a - b || p.time - q.time || p.file.localeCompare(q.file))
      .slice(0, count).map(([, p]) => p);
  }

  /** Tie marks saved by earlier versions to the photos they were found on. */
  adoptMarks() {
    const adopt = (marks) => {
      const found = [...this.photos.values()].flatMap(marked).filter((p) => marks.get(p.file) === null);
      return found.length ? new Map([...marks, ...found.map((p) => [p.file, p.key])]) : marks;
    };
    this.saveMarks(adopt(this.favorites), adopt(this.rejected));
  }

  /**
   * Mark photos 'favorite', 'rejected' or null (undecided) in one step.
   * @param changes [[id, mark]]
   */
  setMarks(changes) {
    const next = changes.map(([id, mark]) => {
      if (![null, 'favorite', 'rejected'].includes(mark)) throw new Error('Unknown mark');
      return [this.get(id), mark];
    });
    const before = next.map(([photo]) => ({ photo, mark: this.markOn(photo) }));
    this.applyMarks(next);
    this.remember({ type: 'mark', before });
  }
  setMark(ids, mark) { this.setMarks(ids.map((id) => [id, mark])); }

  applyMarks(list) {
    const favorites = new Map(this.favorites);
    const rejected = new Map(this.rejected);
    for (const [photo, mark] of list) {
      for (const { file, key } of marked(photo)) {
        favorites.delete(file);
        rejected.delete(file);
        if (mark === 'favorite') favorites.set(file, key);
        if (mark === 'rejected') rejected.set(file, key);
      }
    }
    this.saveMarks(favorites, rejected);
  }

  /**
   * Reverse the latest change. Entries are kept by file path, because a photo's
   * id changes when it moves.
   * @param moveAll puts files back at exact paths, failing if something is there
   * @param stopped true once the app is closing
   */
  async undo(moveAll, stopped = () => false) {
    const entry = this.history.pop();
    if (!entry || entry.type === 'trash') return entry ? { type: 'trash' } : null;
    if (entry.type === 'mark') {
      const still = entry.before.filter(({ photo }) => same(this.photos.get(photo.id), photo));
      try { this.applyMarks(still.map(({ photo, mark }) => [photo, mark])); } catch (err) { this.history.push(entry); throw err; }
      return { type: 'mark', changed: still.map(({ photo }) => this.view(this.photos.get(photo.id))) };
    }
    const removed = [];
    const restored = [];
    const failed = [];
    for (const { photo, now } of entry.moves) {
      if (stopped()) break;
      try {
        const { own } = await sidecarsOf(now);
        await moveAll([...filesOf(now), ...own], [...filesOf(photo), ...own.map((f) => renamed(f, now.file, photo.file))]);
      } catch (err) {
        failed.push({ name: path.basename(now.file), error: err.code === 'EEXIST' ? 'another file now has its old name' : err.message });
        continue;
      }
      const back = { photo: now, files: filesOf(photo) };
      removed.push(now.id);
      restored.push(...this.follow([back])); // at once, so stopping here loses nothing
      this.replace(photo, back.now);
    }
    return { type: 'move', removed, restored, failed };
  }

  /** Keep older undo steps valid when moving a photo changed its key. */
  replace(from, to) {
    if (same(from, to)) return;
    for (const entry of this.history) {
      for (const b of entry.before || []) if (same(b.photo, from)) b.photo = to;
      for (const m of entry.moves || []) if (same(m.now, from)) m.now = to;
    }
  }

  // Saved before it is applied, so the window never shows a mark that was not kept.
  saveMarks(favorites, rejected) {
    if (favorites !== this.favorites) writeJson(this.favFile, [...favorites]);
    if (rejected !== this.rejected) writeJson(this.rejectFile, [...rejected]);
    this.favorites = favorites;
    this.rejected = rejected;
  }

  /**
   * Follow photos to their new location, keeping their marks. Returns the ones
   * that are still inside the opened folder, as the window should now show them.
   * @param moves [{ id or photo, files }] with the new paths in the order of filesOf
   * @param step the undo step to add to, when a larger move is recorded bit by bit
   */
  relocate(moves, step = { type: 'move', moves: [] }) {
    const full = moves.map((m) => ({ ...m, photo: m.photo ?? this.get(m.id) }));
    if (full.length && !step.moves.length) this.remember(step);
    step.moves.push(...full);
    return this.follow(full);
  }

  /** Also notes on each move what its photo became, as some drives round the modified date. */
  follow(moves) {
    let { favorites, rejected } = this;
    let picksMoved = false;
    this.indexChanged ||= moves.length > 0;
    const still = [];
    const rename = (map, from, to, key) => {
      const entry = map.get(from);
      map.delete(from);
      if (entry) map.set(to, key ? { ...entry, key } : entry);
    };
    const carry = (marks, photo, file, key) => {
      if (!marks.has(photo.file) && !marks.has(file)) return marks;
      const next = new Map(marks);
      next.delete(photo.file);
      next.delete(file); // left by something that was there before
      if (holds(marks, photo)) next.set(file, key);
      return next;
    };
    const newKey = (file, key) => { try { return keyOf(statSync(file)); } catch { return key; } }; // gone again already
    for (const move of moves) {
      const { photo } = move;
      const files = new Map(filesOf(photo).map((from, i) => [from, move.files[i]]));
      const moved = (part) => {
        const file = files.get(part.file);
        const key = newKey(file, part.key);
        rename(this.index, part.file, file, key);
        return { ...part, id: idOf(file), file, key };
      };
      const next = moved(photo);
      if (photo.live) next.live = moved(photo.live);
      if (photo.raw) next.raw = moved(photo.raw);
      const after = marked(next);
      for (const [i, part] of marked(photo).entries()) {
        favorites = carry(favorites, part, after[i].file, after[i].key);
        rejected = carry(rejected, part, after[i].file, after[i].key);
        rename(this.analysis, part.file, after[i].file, after[i].key);
        const wrote = this.savedPick(part);
        picksMoved ||= this.picks.has(part.file) || this.picks.has(after[i].file);
        this.picks.delete(part.file);
        this.setSavedPick(after[i], wrote || {});
      }
      this.photos.delete(photo.id);
      move.now = next;
      if (this.shows(next.file)) {
        this.photos.set(next.id, next);
        still.push(next);
      }
    }
    this.saveMarks(favorites, rejected);
    if (picksMoved) this.saveSavedPicks();
    if (moves.length) this.saveAnalysisSoon();
    return still.map((p) => this.view(p));
  }

  // ---- a folder that was moved or renamed outside the app ----
  /**
   * Look in another folder for the files known from this one. Changes nothing.
   * @returns { known, moves } how many should be there, and [{ from, to, was, key }] for those found
   */
  async findMoved(from, to, onProgress = () => {}) {
    const prefix = from.endsWith(path.sep) ? from : from + path.sep;
    // Not only the index: a scan empties it while a drive's folder is there without the drive.
    const known = new Map();
    for (const [file, { key }] of this.picks) known.set(file, key);
    for (const marks of [this.favorites, this.rejected]) for (const [file, key] of marks) if (key) known.set(file, key);
    for (const [file, { key }] of this.index) known.set(file, key);
    const files = [...known].filter(([file]) => file.startsWith(prefix));
    const moves = [];
    let next = 0;
    let done = 0;
    let last = Date.now();
    const lane = async () => {
      while (next < files.length) {
        const [file, was] = files[next++];
        const target = path.join(to, file.slice(prefix.length));
        try {
          const stat = await fs.stat(target);
          if (stat.isFile() && await isSameFile(was, this.index.get(file), target, stat, this.readTags)) moves.push({ from: file, to: target, was, key: keyOf(stat) });
        } catch { /* not there, or unreadable */ }
        if (++done === files.length || Date.now() - last > 300) { last = Date.now(); onProgress({ done, total: files.length }); }
      }
    };
    await Promise.all(Array.from({ length: 16 }, lane));
    // Marks outlive photos that were deleted, so those alone are not missed unless there is nothing else to go by.
    const listed = files.filter(([file]) => this.index.has(file)).length;
    const extra = moves.filter((m) => !this.index.has(m.from)).length;
    return { known: listed ? listed + extra : files.length, moves };
  }

  /** Give the found files what was known of them. The old entries stay until dropMoved. */
  carry(moves) {
    const favorites = new Map(this.favorites);
    const rejected = new Map(this.rejected);
    for (const { from, to, was, key } of moves) {
      const old = { file: from, key: was };
      const now = { file: to, key };
      if (!holds(favorites, now) && !holds(rejected, now)) { // else it was marked there already
        for (const [marks, before] of [[favorites, this.favorites], [rejected, this.rejected]]) {
          marks.delete(to);
          if (holds(before, old)) marks.set(to, key);
        }
      }
      const wrote = this.savedPick(old);
      if (wrote && !this.savedPick(now)) this.setSavedPick(now, wrote);
      for (const map of [this.index, this.analysis]) {
        const entry = map.get(from);
        if (entry?.key === was && map.get(to)?.key !== key) map.set(to, { ...entry, key });
      }
    }
    this.saveMarks(favorites, rejected);
    this.saveSavedPicks();
    this.saveIndex();
    this.saveAnalysisSoon();
  }

  /** Forget the old paths, once the event itself is saved with its new folder. */
  dropMoved(moves) {
    const without = (map) => { const next = new Map(map); for (const { from } of moves) next.delete(from); return next; };
    this.saveMarks(without(this.favorites), without(this.rejected));
    this.picks = without(this.picks);
    this.index = without(this.index);
    this.analysis = without(this.analysis);
    this.saveSavedPicks();
    this.saveIndex();
    this.saveAnalysisSoon();
  }

  /** Let go of the opened folder. A scan or comparison still running stops by itself. */
  close() {
    this.scanId++;
    this.photos = new Map();
    this.history = [];
    this.root = null;
  }

  /**
   * Fail if a photo's file, clip or RAW is no longer the one that was listed, so that
   * a file which took its place is not trashed. A clip or RAW that is gone is fine.
   */
  async verify({ file, key, live, raw }) {
    let changed = keyOf(await fs.stat(file)) !== key;
    for (const part of [live, raw].filter(Boolean)) changed ||= await fs.stat(part.file).then(keyOf, () => part.key) !== part.key;
    if (changed) throw new Error('it changed after the folder was read. Use Rescan and look at it again');
  }

  /** Forget photos after they were moved to the trash. */
  remove(ids) { this.forget(ids.map((id) => this.get(id))); }

  /** @param step the undo step this belongs to, when photos are trashed one by one */
  forget(photos, step = { type: 'trash' }) {
    // Trashing cannot be undone here, so undo must stop at it and say so.
    if (photos.length && !this.history.includes(step)) this.remember(step);
    const without = (marks) => {
      const next = new Map(marks);
      for (const { file } of photos.flatMap(marked)) next.delete(file);
      return next.size === marks.size ? marks : next;
    };
    for (const { id, file, live, raw } of photos) {
      this.photos.delete(id);
      this.index.delete(file);
      this.analysis.delete(file);
      if (live) this.index.delete(live.file);
      if (raw) { this.index.delete(raw.file); this.analysis.delete(raw.file); }
    }
    this.saveMarks(without(this.favorites), without(this.rejected));
    const picks = without(this.picks);
    if (picks !== this.picks) { this.picks = picks; this.saveSavedPicks(); }
  }
}

module.exports = { Library, summarize, idOf };
