'use strict';
// Sorts faces into people by how alike their prints are (see Faces.print).

const SIZE = 128; // numbers in a print
// How alike two groups of faces have to be on average, from -1 to 1, to be one person.
// Chosen with photos of which it is known who is in them; see CONTRIBUTING.md.
const SAME = 0.4;
const SURELY = 0.55;
const BATCH = 600;

/**
 * @param faces [{ photo, print, sure?, not? }]: `sure` is the person that the user said it
 *   is, and `not` a list of those it is not
 * @returns for each face the number of its group
 */
function group(faces, { same = SAME, batch = BATCH } = {}) {
  let groups = []; // { at, n, photos, sure, not, members }
  const sums = new Float32Array(faces.length * SIZE); // of the prints in each group, from `at` on
  const known = new Map();
  faces.forEach((face, i) => {
    const length = Math.hypot(...face.print) || 1;
    let g = face.sure != null && known.get(face.sure);
    if (!g) {
      g = { at: i * SIZE, n: 0, photos: new Set(), sure: face.sure ?? null, not: new Set(), members: [] };
      if (face.sure != null) known.set(face.sure, g);
      groups.push(g);
    }
    for (let k = 0; k < SIZE; k++) sums[g.at + k] += face.print[k] / length;
    g.n++; g.photos.add(face.photo); g.members.push(i);
    if (face.sure == null) for (const person of face.not || []) g.not.add(person);
  });
  // The time grows with the square of their number. So when there are many, those that are
  // surely one person are joined first, a part of them at a time.
  if (groups.length > batch) {
    const parts = [];
    for (let i = 0; i < groups.length; i += batch) parts.push(...join(groups.slice(i, i + batch), sums, Math.max(same, SURELY)));
    groups = parts;
  }
  const out = new Int32Array(faces.length);
  join(groups, sums, same).forEach((g, at) => { for (const i of g.members) out[i] = at; });
  return out;
}

/** Join the two most alike groups, again and again, until none are alike enough. */
function join(all, sums, same) {
  const alike = (a, b) => {
    let p = 0, q = 0, r = 0, s = 0; // four at a time, as most of the time goes here
    for (let i = a.at, j = b.at, end = i + SIZE; i < end; i += 4, j += 4) {
      p += sums[i] * sums[j]; q += sums[i + 1] * sums[j + 1]; r += sums[i + 2] * sums[j + 2]; s += sums[i + 3] * sums[j + 3];
    }
    return (p + q + r + s) / (a.n * b.n); // the average over every pair of their faces
  };
  const gone = new Uint8Array(all.length);
  const near = new Int32Array(all.length), score = new Float32Array(all.length);
  /** Find the most alike of the groups after this one. So every pair is known to its first. */
  const look = (i) => {
    near[i] = -1; score[i] = same;
    for (let j = i + 1; j < all.length; j++) {
      if (gone[j]) continue;
      const s = alike(all[i], all[j]);
      if (s >= score[i] && allowed(all[i], all[j])) { score[i] = s; near[i] = j; }
    }
  };
  for (let i = 0; i < all.length; i++) look(i);
  for (;;) {
    let i = -1;
    for (let k = 0; k < all.length; k++) if (!gone[k] && near[k] >= 0 && (i < 0 || score[k] > score[i])) i = k;
    if (i < 0) return all.filter((_, k) => !gone[k]);
    const j = near[i], a = all[i], b = all[j];
    for (let k = 0; k < SIZE; k++) sums[a.at + k] += sums[b.at + k];
    a.n += b.n; a.sure ??= b.sure; a.members.push(...b.members);
    for (const photo of b.photos) a.photos.add(photo);
    for (const person of b.not) a.not.add(person);
    gone[j] = 1;
    look(i);
    for (let k = 0; k < j; k++) {
      if (gone[k] || k === i) continue;
      if (near[k] === i || near[k] === j) look(k);
      else if (k < i) {
        const s = alike(all[k], a);
        if (s >= Math.max(score[k], same) && allowed(all[k], a)) { score[k] = s; near[k] = i; }
      }
    }
  }
}

function allowed(a, b) {
  if (a.sure !== null && b.sure !== null) return false; // the user keeps them apart
  if ((b.sure !== null && a.not.has(b.sure)) || (a.sure !== null && b.not.has(a.sure))) return false;
  // Nobody is in a photo twice. In large groups a few such photos can be mistakes or mirrors.
  const [few, many] = a.photos.size < b.photos.size ? [a, b] : [b, a];
  let shared = 0;
  for (const photo of few.photos) if (many.photos.has(photo)) shared++;
  return shared <= few.photos.size * 0.05;
}

/** The same for the pool: prints arrive as text. */
const people = ({ faces }) => [...group(faces.map((f) => ({ ...f, print: unpack(f.print) })))];
const pack = (print) => Buffer.from(print.buffer, print.byteOffset, print.length).toString('base64');
const unpack = (text) => { const b = Buffer.from(text, 'base64'); return new Int8Array(b.buffer, b.byteOffset, b.length); };

module.exports = { group, people, pack };
