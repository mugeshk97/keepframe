'use strict';
const fs = require('fs');
const path = require('path');
const { Notes } = require('./notes');
const { readJson, writeJson } = require('./store');

const PRINTS = 'identity/1'; // change it when another model is used
const nameOf = (photo) => `${photo.id}-${photo.key}`;
const keyOf = (name, i) => `${name}/${i}`; // one face: the photo's name and its place among the photo's faces

/**
 * Who is in the photos of one event, in a folder of its own, so that it can be forgotten.
 * `prints` can be made again, but what the user said cannot: names, `sure` (face to
 * person) and `not` (face to persons it is not). `of` is the latest answer for every face.
 */
class People {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(path.join(dir, 'pictures'), { recursive: true });
    this.prints = new Notes(path.join(dir, 'prints.json'), PRINTS);
    this.state = { next: 1, people: {}, sure: {}, not: {}, of: {}, ...readJson(path.join(dir, 'people.json'), {}) };
    this.failed = new Set(); // photos that could not be read, not tried again until the next start
    this.before = []; // for undo
    this.version = 0; // of what the user said
  }

  has(photo) { const name = nameOf(photo); return this.prints.map.has(name) || this.failed.has(name); }
  /** @param prints of a photo's faces, in their order, as text, or null where there is none */
  add(photo, prints) { this.prints.set(nameOf(photo), prints); }

  save() { if (!this.gone) writeJson(path.join(this.dir, 'people.json'), this.state); }
  savePrints(photos) { if (!this.gone) this.prints.save(new Set(photos.map(nameOf))); }
  forget() { this.gone = true; fs.rmSync(this.dir, { recursive: true, force: true }); }

  /** What to give to grouping.js. */
  faces(photos) {
    const { sure, not } = this.state;
    return photos.flatMap((photo) => (this.prints.get(nameOf(photo)) || []).flatMap((print, i) => {
      const key = keyOf(nameOf(photo), i);
      return print ? [{ key, photo: photo.id, print, sure: sure[key], not: not[key] }] : [];
    }));
  }

  /**
   * Take over new groups. A group keeps the number of the person it mostly was before.
   * @param groups for each face the number of its group
   */
  settle(faces, groups) {
    const { people, of: was } = this.state;
    const all = new Map();
    faces.forEach((face, i) => { if (!all.has(groups[i])) all.set(groups[i], []); all.get(groups[i]).push(face); });
    const person = new Map(), claims = [];
    const sure = new Set(Object.values(this.state.sure));
    for (const [g, list] of all) {
      const said = list.find((f) => f.sure != null);
      if (said) { person.set(g, said.sure); continue; }
      const count = new Map();
      for (const { key } of list) if (was[key] && !sure.has(was[key])) count.set(was[key], (count.get(was[key]) || 0) + 1);
      for (const [id, n] of count) claims.push({ g, id, n });
    }
    const taken = new Set();
    for (const { g, id } of claims.sort((a, b) => b.n - a.n)) if (!person.has(g) && !taken.has(id)) { person.set(g, id); taken.add(id); }
    const of = {};
    for (const [g, list] of all) {
      // Someone seen only once is not worth listing, unless the user said who it is.
      if (!list.some((f) => f.sure != null) && new Set(list.map((f) => f.photo)).size < 2) continue;
      if (!person.has(g)) person.set(g, String(this.state.next++));
      people[person.get(g)] ??= {};
      for (const { key } of list) of[key] = person.get(g);
    }
    this.state.of = of;
    const used = new Set(Object.values(of));
    for (const [id, { name }] of Object.entries(people)) if (!used.has(id) && !name && !sure.has(id)) delete people[id];
    this.save();
  }

  // ---- what the user says ----
  get(id) {
    const person = Object.hasOwn(this.state.people, id) && this.state.people[id];
    if (!person) throw new Error('This person is no longer in the list');
    return person;
  }
  change(work) {
    const before = structuredClone(this.state);
    work();
    this.before = [...this.before.slice(-9), before];
    this.version++;
    this.save();
  }
  undo() {
    const before = this.before.pop();
    if (!before) return false;
    this.state = { ...before, next: this.state.next };
    this.version++;
    this.save();
    return true;
  }
  /** From now on the faces this person has stay with them. */
  pin(id) { for (const [key, who] of Object.entries(this.state.of)) if (who === id) this.state.sure[key] = id; }

  rename(id, name) {
    const person = this.get(id), clean = String(name).trim().slice(0, 60);
    this.change(() => { if (clean) person.name = clean; else delete person.name; this.pin(id); });
  }
  /** Two in the list are one person. */
  join(from, into) {
    const a = this.get(from), b = this.get(into);
    if (from === into) return;
    this.change(() => {
      this.pin(from); this.pin(into);
      b.name ??= a.name;
      for (const map of [this.state.of, this.state.sure]) for (const key of Object.keys(map)) if (map[key] === from) map[key] = into;
      for (const key of Object.keys(this.state.not)) {
        const all = this.state.not[key].map((id) => (id === from ? into : id));
        const left = [...new Set(all)].filter((id) => !(id === into && this.state.sure[key] === into));
        if (left.length) this.state.not[key] = left; else delete this.state.not[key];
      }
      delete this.state.people[from];
    });
  }
  /** This person is not in these photos. */
  remove(id, photos) {
    this.get(id);
    const names = new Set(photos.map(nameOf));
    this.change(() => {
      this.pin(id);
      for (const [key, who] of Object.entries(this.state.of)) {
        if (who !== id || !names.has(key.slice(0, key.lastIndexOf('/')))) continue;
        delete this.state.sure[key];
        delete this.state.of[key];
        this.state.not[key] = [...(this.state.not[key] || []), id];
      }
    });
  }

  // ---- for the window ----
  /**
   * @param facesOf (photo) => its faces, see facing.js
   * @returns the people, and for each photo who its faces are, in their order
   */
  list(photos, facesOf) {
    const { people, of } = this.state;
    const who = {}, best = new Map();
    for (const photo of photos) {
      const name = nameOf(photo), prints = this.prints.get(name);
      if (!prints?.length) continue;
      const ids = prints.map((_, i) => of[keyOf(name, i)] ?? null);
      if (!ids.some(Boolean)) continue;
      who[photo.id] = ids;
      const faces = facesOf(photo) || [];
      ids.forEach((id, i) => {
        const face = id && faces[i];
        if (!face) return;
        const cover = keyOf(name, i);
        // A large face, seen from the front, with open eyes. The one that was chosen stays.
        const score = people[id].cover === cover ? Infinity : face.sharp.filter((v) => v !== null).length + (face.closed === null ? 0 : face.closed < 0.3 ? 3 : 1);
        if (!best.has(id) || score > best.get(id).score) best.set(id, { score, cover, photo, face });
      });
    }
    this.covers = best;
    const list = [];
    for (const [id, { cover }] of best) { people[id].cover = cover; list.push({ id, name: people[id].name || '', cover }); }
    return { list, who };
  }

  /** The event's folder is elsewhere now. @param names a Map from old names of photos to new ones */
  follow(names) {
    const face = (key) => { const cut = key.lastIndexOf('/'), name = names.get(key.slice(0, cut)); return name && name + key.slice(cut); };
    for (const part of ['sure', 'not', 'of']) this.state[part] = Object.fromEntries(Object.entries(this.state[part]).map(([key, v]) => [face(key), v]).filter(([key]) => key));
    for (const person of Object.values(this.state.people)) if (person.cover) person.cover = face(person.cover);
    this.prints.rename(names);
    this.save();
  }
}

module.exports = { People, nameOf };
