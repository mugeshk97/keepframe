'use strict';
const fs = require('fs');
const path = require('path');

/**
 * Where events, marks and the cache are kept. The app was called Photo Viewer
 * before, and whoever used it then keeps that folder, so nothing is lost or moved.
 * @param base the folder that holds every app's data
 */
function dataFolder(base) {
  const old = path.join(base, 'Photo Viewer');
  const used = ['settings.json', 'favorites.json', 'rejected.json'].some((f) => fs.existsSync(path.join(old, f)));
  return used ? old : path.join(base, 'Keepframe');
}

module.exports = { dataFolder };
