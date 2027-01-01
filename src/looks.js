'use strict';
const fs = require('fs');

const SIZE = 1024; // numbers per photo, one byte each
const MODEL = 'mobilenet_v3_small/1'; // looks from different models cannot be compared

/**
 * What the photos of one event look like to the model, kept in one file per event:
 * the length of a header, the header with the photos' names, then their numbers.
 * Only a shortcut, so a file that cannot be read is made again.
 */
class Looks {
  constructor(file) {
    this.file = file;
    this.map = new Map();
    this.changed = false;
    try {
      const data = fs.readFileSync(file);
      const start = 4 + data.readUInt32LE(0);
      const { model, names } = JSON.parse(data.toString('utf8', 4, start));
      if (model !== MODEL || data.length !== start + names.length * SIZE) return;
      names.forEach((name, i) => this.map.set(name, data.subarray(start + i * SIZE, start + (i + 1) * SIZE)));
    } catch { /* none yet, or damaged */ }
  }

  get(name) { return this.map.get(name); }
  set(name, look) { this.map.set(name, look); this.changed = true; }

  /** @param keep names of the photos still in the event */
  save(keep) {
    if (!this.changed) return;
    const list = [...this.map].filter(([name]) => keep.has(name));
    const header = Buffer.from(JSON.stringify({ model: MODEL, names: list.map(([name]) => name) }));
    const length = Buffer.alloc(4);
    length.writeUInt32LE(header.length);
    fs.writeFileSync(`${this.file}.tmp`, Buffer.concat([length, header, ...list.map(([, look]) => look)]));
    fs.renameSync(`${this.file}.tmp`, this.file);
    this.changed = false;
  }
}

module.exports = { Looks, SIZE };
