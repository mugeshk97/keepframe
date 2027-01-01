'use strict';
// Finds near-identical shots. Shared by the app window and the tests.
(function (root) {
  const NEAR = 60e3, BURST = 10e3, LONGEST = 120e3; // milliseconds between shots
  // How alike two looks are, from about 0 to 1. Chosen on 760 holiday photos sorted by
  // scene: from SAME up, photos taken within a minute were practically always one scene.
  const SAME = 0.76, FIRST = 0.68, TWIN = 0.76, LIKE = 0.55;
  const MOST_LIKE = 100;

  // Dates guessed from file names or copies are not precise enough to compare.
  const eligible = (p) => !p.video && !p.dateSource.startsWith('file');

  function sequences(photos) {
    const cameras = new Map();
    for (const p of photos) {
      if (!eligible(p)) continue;
      if (!cameras.has(p.camera)) cameras.set(p.camera, []);
      cameras.get(p.camera).push(p);
    }
    return [...cameras.values()].map((list) => list.sort((a, b) => a.time - b.time || a.name.localeCompare(b.name, undefined, { numeric: true })));
  }

  /** Photos taken close enough to another to be worth comparing. */
  function candidates(photos) {
    const out = [];
    for (const list of sequences(photos)) {
      list.forEach((p, i) => {
        if ((i > 0 && p.time - list[i - 1].time <= NEAR) || (i + 1 < list.length && list[i + 1].time - p.time <= NEAR)) out.push(p);
      });
    }
    return out;
  }

  /** Number of differing bits between two hex fingerprints. */
  function distance(a, b) {
    let n = 0;
    for (let i = 0; i < a.length; i += 8) {
      let x = parseInt(a.slice(i, i + 8), 16) ^ parseInt(b.slice(i, i + 8), 16);
      for (; x; x &= x - 1) n++;
    }
    return n;
  }

  /** Prepare a look for comparing. */
  function unpackLook(bytes) {
    const v = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);
    let sum = 0;
    for (let i = 0; i < v.length; i++) sum += v[i] * v[i];
    return { v, length: Math.sqrt(sum) || 1 };
  }
  function alike(a, b) {
    let sum = 0;
    for (let i = 0; i < a.v.length; i++) sum += a.v[i] * b.v[i];
    return sum / (a.length * b.length);
  }
  /** Whether a photo looks like the ones just before it. Less certain than `belongs`. */
  function resembles(p, group) {
    const first = group[0], last = group[group.length - 1];
    if (!p.look || !last.look || !first.look || p.time - last.time > NEAR || p.time - first.time > LONGEST) return false;
    return alike(p.look, last.look) >= SAME && (first === last || alike(p.look, first.look) >= FIRST);
  }

  function belongs(p, group) {
    const first = group[0], last = group[group.length - 1];
    if (p.burst && p.burst === last.burst) return true;
    const gap = p.time - last.time;
    if (!p.hash || !last.hash || !first.hash || gap > NEAR) return false;
    const limit = gap <= BURST ? 30 : 20;
    // Comparing with the first as well stops a slow pan from chaining together.
    return distance(p.hash, last.hash) <= limit && distance(p.hash, first.hash) <= 40;
  }

  /**
   * @returns arrays of two or more photos, each in the order taken. One with `loose` set
   *   has photos that were only matched by their look, so it should be seen before use.
   */
  function groupSimilar(photos) {
    const groups = [];
    for (const list of sequences(photos)) {
      let group = [];
      const close = () => { if (group.length > 1) groups.push(group); };
      for (const p of list) {
        if (group.length && belongs(p, group)) group.push(p);
        else if (group.length && resembles(p, group)) { group.push(p); group.loose = true; }
        else { close(); group = [p]; }
      }
      close();
    }
    return groups;
  }

  /** The photos that look like one, itself first, then the closest. Time and camera do not matter. */
  function findLike(photo, photos) {
    if (!photo.look) return [];
    const found = [];
    for (const p of photos) {
      if (p === photo || !p.look) continue;
      const score = alike(photo.look, p.look);
      if (score >= LIKE) found.push([score, p]);
    }
    return [photo, ...found.sort((a, b) => b[0] - a[0]).slice(0, MOST_LIKE).map(([, p]) => p)];
  }

  // Comparing all favorites takes a moment, and it is asked again after every mark.
  const twins = new WeakMap(); // look -> Map of look -> whether they are practically the same
  function isTwin(a, b) {
    if (!a.look || !b.look) return false;
    if (!twins.has(a.look)) twins.set(a.look, new WeakMap());
    const known = twins.get(a.look);
    if (!known.has(b.look)) known.set(b.look, alike(a.look, b.look) >= TWIN);
    return known.get(b.look);
  }

  /**
   * What is worth a second look before finishing.
   * @param groups the result of groupSimilar for the same photos
   * @returns [{ kind, photos }]: 'same' for favorites that look the same, 'none' for
   *   similar shots that were all rejected
   */
  function checkPicks(photos, groups) {
    const groupOf = new Map(groups.flatMap((g) => g.map((p) => [p, g])));
    const sets = [];
    for (const p of photos.filter((q) => q.favorite && !q.video).sort((a, b) => a.time - b.time || a.name.localeCompare(b.name))) {
      const set = sets.find(([first]) => (groupOf.has(p) && groupOf.get(p) === groupOf.get(first)) || isTwin(first, p));
      if (set) set.push(p); else sets.push([p]);
    }
    return [
      ...sets.filter((s) => s.length > 1).map((list) => ({ kind: 'same', photos: list })),
      ...groups.filter((g) => g.every((p) => p.rejected)).map((g) => ({ kind: 'none', photos: [...g] })),
    ];
  }

  const api = { candidates, distance, groupSimilar, unpackLook, alike, findLike, checkPicks };
  if (typeof module !== 'undefined') module.exports = api; else root.similar = api;
})(this);
