'use strict';
// Narrows the photos on show. Shared by the app window and the tests.
(function (root) {
  const DAY = 86400e3;
  // "cafe" also finds "Café".
  const plain = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

  /**
   * @param text words that must all be in the file name
   * @param from, to days as "YYYY-MM-DD", both included, or ''
   * @param camera a camera name, '' for photos without one, or null for any
   * @param person the number of someone who must be in the photo, or null for anyone
   * @returns a test for one photo, or null when nothing is filtered
   */
  function matcher({ text, from, to, camera, person = null }) {
    const words = plain(text).split(/\s+/).filter(Boolean);
    if (from && to && from > to) [from, to] = [to, from];
    // Photo times are wall-clock values stored as UTC, which is how these are read too.
    const start = from ? Date.parse(from) : -Infinity;
    const end = to ? Date.parse(to) + DAY : Infinity;
    if (!words.length && !from && !to && camera === null && person === null) return null;
    return (p) => {
      if (p.time < start || p.time >= end || (camera !== null && p.camera !== camera) || (person !== null && !p.people?.includes(person))) return false;
      if (!words.length) return true;
      const name = plain(`${p.name} ${p.raw || ''}`);
      return words.every((w) => name.includes(w));
    };
  }

  const api = { matcher };
  if (typeof module !== 'undefined') module.exports = api; else root.filters = api;
})(this);
