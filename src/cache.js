'use strict';
const fs = require('fs/promises');
const path = require('path');

/**
 * Keep a cache folder under a size limit by dropping what was used longest ago.
 * The newest file always stays.
 * @param spare files used within this many seconds stay too, whatever the limit
 */
async function prune(dir, limit, spare = 0) {
  const files = [];
  for (const name of await fs.readdir(dir)) {
    if (/\.(tmp|jpg)$/.test(name)) continue; // still being written
    const file = path.join(dir, name);
    try {
      const { mtimeMs, size } = await fs.stat(file);
      files.push({ file, used: mtimeMs, size });
    } catch { /* already gone */ }
  }
  files.sort((a, b) => b.used - a.used);
  const recent = Date.now() - spare * 1000;
  let total = 0;
  for (const [i, { file, used, size }] of files.entries()) {
    total += size;
    if (i > 0 && total > limit && used < recent) await fs.rm(file, { force: true });
  }
}

module.exports = { prune };
