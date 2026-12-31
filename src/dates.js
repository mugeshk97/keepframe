'use strict';

// Timeline times are "wall clock" milliseconds: the time the camera's clock
// showed, encoded as if it were UTC. A photo taken at 9pm in Tokyo therefore
// stays under that evening's date wherever the viewer runs.

const TAGS = [
  'SubSecDateTimeOriginal', 'DateTimeOriginal', 'SubSecCreateDate',
  'CreateDate', 'DateTimeCreated', 'DateCreated', 'CreationTime',
];

function fromParts(y, mo, d, h = 0, mi = 0, s = 0, ms = 0) {
  if (y < 1826 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  const t = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  return new Date(t).getUTCDate() === d ? t : null; // rejects e.g. 31 February
}

/** Parse an EXIF ("2024:05:01 10:11:12") or ISO date, ignoring any offset. */
function parseWallClock(value) {
  if (value == null) return null;
  const m = /^(\d{4})[:-](\d{2})[:-](\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?/.exec(String(value));
  if (!m) return null;
  const n = m.slice(1, 7).map((x) => (x === undefined ? 0 : Number(x)));
  return fromParts(...n, m[7] ? Number(m[7].padEnd(3, '0')) : 0);
}

/** Dates in names such as IMG_20240501_101112.jpg or IMG-20240501-WA0003.jpg. */
function parseFilename(name) {
  const m = /(?<!\d)((?:19|20)\d{2})[-_.]?(\d{2})[-_.]?(\d{2})(?:[-_ T.]+(?:at )?(\d{2})[-_.:]?(\d{2})[-_.:]?(\d{2}))?(?!\d)/.exec(name);
  if (!m) return null;
  const [y, mo, d] = m.slice(1, 4).map(Number);
  const time = m[4] ? fromParts(y, mo, d, Number(m[4]), Number(m[5]), Number(m[6])) : null;
  return time ?? fromParts(y, mo, d);
}

function localWallClock(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds(), d.getMilliseconds());
}

// Video CreateDate is defined as UTC, so it is shown in this computer's time zone.
function parseVideoUtc(value) {
  const wall = parseWallClock(value);
  if (wall === null || wall < Date.UTC(1971, 0, 1)) return null; // 1904 means "not set"
  const m = /([+-])(\d{2}):?(\d{2})$/.exec(String(value));
  const offset = m ? (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) * 60000 : 0;
  return localWallClock(wall - offset);
}

/** Best available capture time, and where it came from. */
function resolveDate(tags, filename, mtimeMs, isVideo = false) {
  if (isVideo) {
    // iPhones store the local recording time in CreationDate.
    for (const tag of ['CreationDate', 'DateTimeOriginal']) {
      const time = parseWallClock(tags[tag]);
      if (time !== null) return { time, source: tag };
    }
    for (const tag of ['CreateDate', 'MediaCreateDate']) {
      const time = parseVideoUtc(tags[tag]);
      if (time !== null) return { time, source: tag };
    }
    tags = {};
  }
  for (const tag of TAGS) {
    const time = parseWallClock(tags[tag]);
    if (time !== null) return { time, source: tag.replace('SubSec', '') };
  }
  const named = parseFilename(filename);
  if (named !== null) return { time: named, source: 'file name' };
  return { time: localWallClock(mtimeMs), source: 'file modified date' };
}

module.exports = { parseWallClock, parseFilename, resolveDate };
