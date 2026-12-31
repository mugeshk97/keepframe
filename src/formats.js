'use strict';
const path = require('path');

const HEIC = new Set(['.heic', '.heif', '.hif']);
// Formats Chromium can display directly from the original file.
const NATIVE = new Map([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.jpe', 'image/jpeg'], ['.jfif', 'image/jpeg'],
  ['.png', 'image/png'], ['.webp', 'image/webp'], ['.gif', 'image/gif'],
  ['.avif', 'image/avif'], ['.bmp', 'image/bmp'],
]);
const CONVERTED = new Set(['.tif', '.tiff']);
// RAW files are shown through the JPEG preview the camera embeds in them.
const RAW = new Set(['.dng', '.cr2', '.cr3', '.nef', '.arw', '.raf', '.orf', '.rw2', '.pef', '.srw']);

const VIDEO = new Set(['.mov', '.mp4', '.m4v', '.webm', '.mkv', '.avi', '.3gp', '.mts', '.m2ts', '.mpg', '.mpeg', '.wmv']);

/** @returns {'heic'|'native'|'converted'|'raw'|'video'|null} */
function kindOf(file) {
  const ext = path.extname(file).toLowerCase();
  if (HEIC.has(ext)) return 'heic';
  if (NATIVE.has(ext)) return 'native';
  if (CONVERTED.has(ext)) return 'converted';
  if (RAW.has(ext)) return 'raw';
  if (VIDEO.has(ext)) return 'video';
  return null;
}

const mimeOf = (file) => NATIVE.get(path.extname(file).toLowerCase());

module.exports = { kindOf, mimeOf };
