'use strict';
const fs = require('fs');

/**
 * What was found in the photos of one event, kept in one file per event.
 * Only a shortcut, so a file that cannot be read is made again.
 */
class Notes {
  /** @param kind notes of another kind, or by another version of the models, are not used */
  constructor(file, kind) {
    this.file = file;
    this.kind = kind;
    this.map = new Map();
    this.changed = false;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.kind === kind) this.map = new Map(Object.entries(saved.photos));
    } catch { /* none yet, or damaged */ }
  }

  get(name) { return this.map.get(name); }
  set(name, note) { this.map.set(name, note); this.changed = true; }

  /** The photos have other names now. @param names a Map from old to new */
  rename(names) {
    this.map = new Map([...this.map].filter(([name]) => names.has(name)).map(([name, note]) => [names.get(name), note]));
    this.changed = true;
  }

  /** @param keep names of the photos still in the event */
  save(keep) {
    if (!this.changed) return;
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify({ kind: this.kind, photos: Object.fromEntries([...this.map].filter(([name]) => keep.has(name))) }));
    fs.renameSync(`${this.file}.tmp`, this.file);
    this.changed = false;
  }
}

module.exports = { Notes };
