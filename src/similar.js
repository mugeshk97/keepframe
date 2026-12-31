'use strict';
// Finds near-identical shots. Shared by the app window and the tests.
(function (root) {
  const NEAR = 60e3, BURST = 10e3; // milliseconds between shots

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

  function belongs(p, group) {
    const first = group[0], last = group[group.length - 1];
    if (p.burst && p.burst === last.burst) return true;
    const gap = p.time - last.time;
    if (!p.hash || !last.hash || !first.hash || gap > NEAR) return false;
    const limit = gap <= BURST ? 30 : 20;
    // Comparing with the first as well stops a slow pan from chaining together.
    return distance(p.hash, last.hash) <= limit && distance(p.hash, first.hash) <= 40;
  }

  /** @returns arrays of two or more photos, each in the order taken */
  function groupSimilar(photos) {
    const groups = [];
    for (const list of sequences(photos)) {
      let group = [];
      const close = () => { if (group.length > 1) groups.push(group); };
      for (const p of list) {
        if (group.length && belongs(p, group)) group.push(p);
        else { close(); group = [p]; }
      }
      close();
    }
    return groups;
  }

  const api = { candidates, distance, groupSimilar };
  if (typeof module !== 'undefined') module.exports = api; else root.similar = api;
})(this);
