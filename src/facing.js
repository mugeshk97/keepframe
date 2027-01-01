'use strict';
// What to make of the faces found in photos. Shared by the app window and the tests.
// A face has its place as shares of the photo (x, y, w, h), `closed` (0 eyes open to 1
// closed, or null when they cannot be seen well enough) and `sharp` (detail at some
// fixed sizes, null where the photo has fewer pixels of it).
(function (root) {
  const CLOSED = 0.5; // for both eyes. About 7 of 10 closed pairs reach it, and 1 of 100 open ones.
  const MAIN = 0.35; // of the largest face; smaller ones are people in the background
  const CLEARLY = 1.5; // how much more detail counts: light and compression change less than this

  const shut = (face) => face.closed !== null && face.closed >= CLOSED;
  /** The faces the photo is about, from left to right. */
  function people(faces = []) {
    const most = Math.max(...faces.map((f) => f.w * f.h));
    return faces.filter((f) => f.w * f.h >= most * MAIN * MAIN).sort((a, b) => a.x + a.w / 2 - b.x - b.w / 2);
  }
  /** How many of them may have their eyes closed. */
  const shutCount = (faces) => people(faces).filter(shut).length;

  // Lengths in parts of the photo's width, so that they mean the same up and across.
  const place = (f, shape) => ({ x: f.x + f.w / 2, y: (f.y + f.h / 2) * shape, size: Math.sqrt(f.w * f.h * shape) });

  /**
   * Find the faces of one photo in another of the same scene, by how they stand together.
   * It does not recognize anyone, so it gives up when that is not clear.
   * @param shape height divided by width, of each photo
   * @returns for each of `from` the matching one of `to`, or null
   */
  function match(from, to, shapeFrom = 1, shapeTo = 1) {
    const a = from.map((f) => place(f, shapeFrom)), b = to.map((f) => place(f, shapeTo));
    let best = { score: 0, pairs: [] };
    for (const p of a) for (const q of b) {
      // Suppose these two are the same person. How many of the others then fall into place?
      const scale = q.size / p.size;
      if (scale < 0.4 || scale > 2.5) continue;
      const near = [];
      a.forEach((r, i) => b.forEach((s, j) => {
        const off = Math.hypot(q.x + (r.x - p.x) * scale - s.x, q.y + (r.y - p.y) * scale - s.y) / s.size;
        const size = s.size / (r.size * scale);
        if (off < 0.8 && size > 0.6 && size < 1.7) near.push({ i, j, off });
      }));
      const pairs = [], usedI = new Set(), usedJ = new Set();
      for (const n of near.sort((x, y) => x.off - y.off)) {
        if (usedI.has(n.i) || usedJ.has(n.j)) continue;
        usedI.add(n.i); usedJ.add(n.j); pairs.push(n);
      }
      // Between equally good answers, the one where the camera moved least.
      const moved = Math.hypot(q.x - p.x, q.y - p.y) / q.size + 2 * Math.abs(Math.log(scale));
      const score = pairs.length - pairs.reduce((sum, n) => sum + n.off, 0) / (pairs.length || 1) * 0.5 - Math.min(moved, 20) * 0.04;
      if (score > best.score) best = { score, pairs, moved };
    }
    const main = people(to);
    if (from.length === 1 && main.length === 1) return [main[0]];
    // People who moved can fall into each other's places by chance. So most have to fit, and
    // closely, and with only one or two of them the camera must hardly have moved as well.
    const n = best.pairs.length, off = best.pairs.reduce((sum, pair) => sum + pair.off, 0) / n;
    const most = n >= 0.6 * Math.min(from.length, main.length);
    if (!most || off > 0.35 || best.moved > ([0, 0.8, 1.5][n] ?? 4)) return from.map(() => null);
    return from.map((_, i) => { const n = best.pairs.find((pair) => pair.i === i); return n ? to[n.j] : null; });
  }

  /**
   * Which of the same face in several photos are clearly sharper than another.
   * @returns a Set of positions in the list, empty when there is no clear difference
   */
  function sharper(faces) {
    const known = faces.map((f, i) => i).filter((i) => faces[i]?.sharp.some((v) => v !== null));
    if (known.length < 2) return new Set();
    let size = -1; // the largest at which all of them can be compared
    faces[known[0]].sharp.forEach((_, n) => { if (known.every((i) => faces[i].sharp[n] !== null)) size = n; });
    if (size < 0) return new Set();
    const most = Math.max(...known.map((i) => faces[i].sharp[size]));
    const good = known.filter((i) => faces[i].sharp[size] * CLEARLY > most);
    return new Set(good.length < known.length ? good : []);
  }

  const api = { shut, people, shutCount, match, sharper };
  if (typeof module !== 'undefined') module.exports = api; else root.facing = api;
})(this);
