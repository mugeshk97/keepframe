'use strict';
const fs = require('fs');

function readJson(file, fallback) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
  try { return JSON.parse(text); } catch {
    // Keep the unreadable file for recovery rather than overwriting it later.
    try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* read-only folder */ }
    return fallback;
  }
}

function writeJson(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  fs.renameSync(tmp, file);
}

module.exports = { readJson, writeJson };
