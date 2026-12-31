'use strict';
const fs = require('fs/promises');
const { statSync } = require('fs');
const path = require('path');
const crypto = require('crypto');
const { kindOf } = require('./formats');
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

/** Group files that could be the two halves of a Live Photo: same folder, same name. */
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

/** Whether a mark was given to this very photo, not to another that had its path. */
function holds(marks, { file, key }) {
  const marked = marks.get(file);
  return marked === null || marked === key;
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
        for (const photo of pairLive(items)) {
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
    const photos = pairLive(items);
    for (const p of photos) this.photos.set(p.id, p);
    return photos.map((p) => this.view(p));
  }

  /** What the window receives for each photo. */
  view(p) {
    return {
      id: p.id, key: p.key, name: path.basename(p.file), folder: path.dirname(p.file),
      ext: path.extname(p.file).slice(1).toUpperCase(), size: p.size, time: p.time,
      dateSource: p.dateSource, width: p.width, height: p.height, camera: p.camera,
      video: kindOf(p.file) === 'video', duration: p.duration, live: Boolean(p.live),
      favorite: holds(this.favorites, p), rejected: holds(this.rejected, p), burst: p.burst,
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
    this.analysisTimer = setTimeout(() => this.saveAnalysis(), 3000);
    this.analysisTimer.unref(); // closing the app saves it anyway
  }
  saveAnalysis() {
    clearTimeout(this.analysisTimer);
    this.analysisTimer = null;
    writeJson(this.analysisFile, [...this.analysis]);
  }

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
    if (!photo) return null;
    return holds(this.favorites, photo) ? 'favorite' : holds(this.rejected, photo) ? 'rejected' : null;
  }

  /** How many of the listed photos are still undecided. */
  progress() {
    let left = 0;
    for (const p of this.photos.values()) if (!holds(this.favorites, p) && !holds(this.rejected, p)) left++;
    return { left, total: this.photos.size };
  }

  /** Tie marks saved by earlier versions to the photos they were found on. */
  adoptMarks() {
    const adopt = (marks) => {
      const found = [...this.photos.values()].filter((p) => marks.get(p.file) === null);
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
      const { file, key } = this.get(id);
      return [file, mark, key];
    });
    const before = next.map(([file, , key]) => [file, this.markOf(file), key]);
    this.applyMarks(next);
    this.remember({ type: 'mark', before });
  }
  setMark(ids, mark) { this.setMarks(ids.map((id) => [id, mark])); }

  applyMarks(list) {
    const favorites = new Map(this.favorites);
    const rejected = new Map(this.rejected);
    for (const [file, mark, key] of list) {
      favorites.delete(file);
      rejected.delete(file);
      if (mark === 'favorite') favorites.set(file, key);
      if (mark === 'rejected') rejected.set(file, key);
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
      const still = entry.before.filter(([file, , key]) => this.photos.get(idOf(file))?.key === key);
      try { this.applyMarks(still); } catch (err) { this.history.push(entry); throw err; }
      return { type: 'mark', changed: still.map(([file]) => this.view(this.photos.get(idOf(file)))) };
    }
    const removed = [];
    const restored = [];
    const failed = [];
    for (const { photo, file, liveFile, key } of entry.moves) {
      if (stopped()) break;
      try {
        await moveAll([file, liveFile].filter(Boolean), [photo.file, photo.live?.file].filter(Boolean));
      } catch (err) {
        failed.push({ name: path.basename(file), error: err.code === 'EEXIST' ? 'another file now has its old name' : err.message });
        continue;
      }
      const moved = { ...photo, id: idOf(file), file, key, live: photo.live && { ...photo.live, file: liveFile } };
      const back = { photo: moved, file: photo.file, liveFile: photo.live?.file };
      removed.push(moved.id);
      restored.push(...this.follow([back])); // at once, so stopping here loses nothing
      this.rekey(photo.file, photo.key, back.key);
    }
    return { type: 'move', removed, restored, failed };
  }

  /** Keep older undo steps valid when moving a photo changed its key. */
  rekey(file, from, to) {
    if (from === to) return;
    for (const entry of this.history) {
      for (const b of entry.before || []) if (b[0] === file && b[2] === from) b[2] = to;
      for (const m of entry.moves || []) if (m.file === file && m.key === from) m.key = to;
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
   * @param moves [{ id or photo, file, liveFile }]
   * @param step the undo step to add to, when a larger move is recorded bit by bit
   */
  relocate(moves, step = { type: 'move', moves: [] }) {
    const full = moves.map((m) => ({ ...m, photo: m.photo ?? this.get(m.id) }));
    if (full.length && !step.moves.length) this.remember(step);
    step.moves.push(...full);
    return this.follow(full);
  }

  /** Also notes each photo's new key on its move, as some drives round the modified date. */
  follow(moves) {
    let { favorites, rejected } = this;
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
    for (const move of moves) {
      const { photo, file, liveFile } = move;
      let { key } = photo;
      try { key = keyOf(statSync(file)); } catch { /* gone again already */ }
      move.key = key;
      favorites = carry(favorites, photo, file, key);
      rejected = carry(rejected, photo, file, key);
      rename(this.index, photo.file, file, key);
      rename(this.analysis, photo.file, file, key);
      this.photos.delete(photo.id);
      const next = { ...photo, id: idOf(file), file, key };
      if (photo.live) {
        let liveKey = photo.live.key;
        try { liveKey = keyOf(statSync(liveFile)); } catch { /* gone again already */ }
        rename(this.index, photo.live.file, liveFile, liveKey);
        next.live = { ...photo.live, id: idOf(liveFile), file: liveFile, key: liveKey };
      }
      if (this.shows(file)) {
        this.photos.set(next.id, next);
        still.push(next);
      }
    }
    this.saveMarks(favorites, rejected);
    if (moves.length) this.saveAnalysisSoon();
    return still.map((p) => this.view(p));
  }

  /**
   * Fail if a photo's file, or its clip, is no longer the one that was listed, so
   * that a file which took its place is not trashed. A clip that is gone is fine.
   */
  async verify({ file, key, live }) {
    const now = keyOf(await fs.stat(file));
    const clip = live && await fs.stat(live.file).then(keyOf, () => live.key);
    if (now !== key || (live && clip !== live.key)) throw new Error('it changed after the folder was read. Use Rescan and look at it again');
  }

  /** Forget photos after they were moved to the trash. */
  remove(ids) { this.forget(ids.map((id) => this.get(id))); }

  /** @param step the undo step this belongs to, when photos are trashed one by one */
  forget(photos, step = { type: 'trash' }) {
    // Trashing cannot be undone here, so undo must stop at it and say so.
    if (photos.length && !this.history.includes(step)) this.remember(step);
    const without = (marks) => {
      const next = new Map(marks);
      for (const { file } of photos) next.delete(file);
      return next.size === marks.size ? marks : next;
    };
    for (const { id, file, live } of photos) {
      this.photos.delete(id);
      this.index.delete(file);
      this.analysis.delete(file);
      if (live) this.index.delete(live.file);
    }
    this.saveMarks(without(this.favorites), without(this.rejected));
  }
}

module.exports = { Library, summarize };
