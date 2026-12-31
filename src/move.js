'use strict';
const fs = require('fs/promises');
const { createReadStream } = require('fs');
const crypto = require('crypto');
const path = require('path');
const { renamed } = require('./sidecar');

const exists = (file) => fs.lstat(file).then(() => true, () => false);

/** Copy one file, keeping its modified date, without ever replacing an existing one. */
async function copyFile(from, to) {
  const before = await fs.lstat(from);
  if (!before.isFile()) throw new Error(`${path.basename(from)} is not a file`); // a link could lead anywhere
  try {
    await fs.copyFile(from, to, fs.constants.COPYFILE_EXCL);
  } catch (err) {
    if (err.code !== 'EEXIST') await fs.rm(to, { force: true }); // a partial copy
    throw err;
  }
  try {
    if ((await fs.stat(to)).size !== before.size) throw new Error('The copy was incomplete');
    await fs.utimes(to, before.atime, before.mtime);
    const handle = await fs.open(to, 'r');
    try { await handle.sync(); } finally { await handle.close(); }
  } catch (err) {
    await fs.rm(to, { force: true });
    throw err;
  }
}

/** Move one file without ever replacing an existing one. */
async function moveFile(from, to) {
  try {
    await fs.link(from, to); // unlike rename, fails if the target exists
  } catch (err) {
    if (err.code === 'EEXIST' || err.code === 'ENOENT') throw err;
    await copyFile(from, to); // another drive, or one without hard links
  }
  try {
    await fs.unlink(from);
  } catch (err) {
    await fs.rm(to, { force: true }); // the original could not be removed, so undo
    throw err;
  }
}

/**
 * The names files of one photo would get in a folder, numbered from the second try
 * on. The number goes where all of them still match: "a (1).CR2", "a (1).CR2.xmp".
 */
function targetsIn(folder, files, n) {
  const { name, ext } = path.parse(files[0]);
  const main = path.join(folder, `${name}${n ? ` (${n})` : ''}${ext}`);
  return files.map((f) => renamed(f, files[0], main));
}

/**
 * Move files that belong together (a photo, its Live Photo clip, RAW and sidecars)
 * into a folder. All move or none do, and they keep matching names.
 */
async function moveTogether(files, folder) {
  let targets;
  for (let n = 0; ; n++) {
    targets = targetsIn(folder, files, n);
    if (!(await Promise.all(targets.map(exists))).includes(true)) break;
  }
  await moveAll(files, targets);
  return targets;
}

async function digest(file) {
  const hash = crypto.createHash('sha1');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
async function sameContent(a, b) {
  const [x, y] = await Promise.all([fs.stat(a), fs.stat(b)]);
  return y.isFile() && x.size === y.size && (await digest(a)) === (await digest(b));
}

/**
 * Copy files that belong together into a folder, all or none, with matching names.
 * Resolves null if the folder already has them, so copying again adds no duplicates.
 * @param sidecars copied along. Those already there are left as they are, since they
 *   may have been edited there; otherwise the new paths of `files` are returned.
 */
async function copyTogether(files, folder, sidecars = []) {
  let targets;
  for (let n = 0; ; n++) {
    targets = targetsIn(folder, [...files, ...sidecars], n);
    const taken = await Promise.all(targets.map(exists));
    if (!taken.includes(true)) break;
    if (taken.slice(0, files.length).includes(false)) continue;
    const same = await Promise.all(files.map((f, i) => sameContent(f, targets[i])));
    if (same.includes(false)) continue;
    for (const [i, file] of sidecars.entries()) if (!taken[files.length + i]) await copyFile(file, targets[files.length + i]);
    return null;
  }
  const done = [];
  try {
    for (const [i, file] of [...files, ...sidecars].entries()) {
      await copyFile(file, targets[i]);
      done.push(targets[i]);
    }
  } catch (err) {
    for (const file of done) await fs.rm(file, { force: true });
    throw err;
  }
  return targets.slice(0, files.length);
}

/** Move each file to its exact target. If one fails, the others are put back. */
async function moveAll(files, targets) {
  const done = [];
  try {
    for (let i = 0; i < files.length; i++) {
      await moveFile(files[i], targets[i]);
      done.push(i);
    }
  } catch (err) {
    for (const i of done) await moveFile(targets[i], files[i]);
    throw err;
  }
}

module.exports = { moveFile, moveAll, moveTogether, copyTogether };
