'use strict';
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { setTimeout: sleep } = require('timers/promises');

/**
 * The folders the user works on, one per event, wherever they are. Each is
 * { folder, name, copyFolder?, moveFolder?, left?, total?, first?, last?, opened?,
 * cover? }, known by its folder.
 * This is only a list: changing it never touches the folders themselves.
 */
class Events {
  /** @param settings the saved settings, of which this keeps `events` and `folder` (the open one) */
  constructor(settings, save) {
    this.settings = settings;
    this.save = () => save(settings);
    if (!Array.isArray(settings.events)) {
      settings.events = [];
      if (settings.folder) { // from a version that knew one folder only
        const first = this.create(settings.folder);
        for (const key of ['copyFolder', 'moveFolder']) if (settings[key]) first[key] = settings[key];
        settings.folder = first.folder;
      }
      delete settings.copyFolder;
      delete settings.moveFolder;
    }
  }

  get list() { return this.settings.events; }
  get current() { return this.list.find((e) => e.folder === this.settings.folder) || null; }

  get(folder) {
    const event = this.list.find((e) => e.folder === folder);
    if (!event) throw new Error('Unknown event');
    return event;
  }

  create(folder) {
    const full = path.resolve(folder);
    const event = { folder: full, name: path.basename(full) || full };
    this.list.push(event);
    return event;
  }

  /** Add a folder, or find it if it is already listed. */
  add(folder) {
    const known = this.list.find((e) => e.folder === path.resolve(folder));
    if (known) return known;
    const event = this.create(folder);
    this.save();
    return event;
  }

  open(folder) { this.settings.folder = this.get(folder).folder; this.save(); }
  set(folder, values) { Object.assign(this.get(folder), values); this.save(); }

  rename(folder, name) {
    const clean = String(name).trim().slice(0, 100);
    if (!clean) throw new Error('An event needs a name');
    this.set(folder, { name: clean });
  }

  /** Fail if a folder found for one event already belongs to another. */
  checkFree(folder, to) {
    const other = this.list.find((e) => e.folder === path.resolve(to) && e.folder !== folder);
    if (other) throw new Error(`that folder is already in the list as “${other.name}”. Remove that entry first; the marks made there are kept`);
  }

  /** Follow an event's folder to where it is now. */
  relocate(folder, to) {
    const event = this.get(folder);
    const full = path.resolve(to);
    this.checkFree(folder, full);
    if (event.name === (path.basename(folder) || folder)) event.name = path.basename(full) || full;
    for (const key of ['copyFolder', 'moveFolder']) {
      const rel = event[key] && path.relative(folder, event[key]);
      if (rel != null && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)) event[key] = path.join(full, rel);
    }
    event.folder = full;
    if (this.settings.folder === folder) this.settings.folder = full;
    this.save();
    return event;
  }

  /** Take an event off the list. If it was open, the one after it (or else before) opens. */
  remove(folder) {
    const at = this.list.indexOf(this.get(folder));
    this.list.splice(at, 1);
    if (this.settings.folder === folder) this.settings.folder = (this.list[at] || this.list[at - 1])?.folder ?? null;
    this.save();
  }
}

/** Whether a folder can be reached now. A network drive that does not answer counts as no. */
const isConnected = (folder) => Promise.race([
  fs.stat(folder).then((s) => s.isDirectory(), () => false),
  sleep(2000, false, { ref: false }),
]);

/** The file name of an event's cover picture, which is also how the window asks for it. */
const coverName = (folder) => crypto.createHash('sha1').update(folder).digest('hex');

module.exports = { Events, isConnected, coverName };
