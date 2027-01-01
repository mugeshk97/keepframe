'use strict';
const fs = require('fs/promises');
const sharp = require('./sharp');
const heic = require('./heic');

const THUMB = 400;

async function heicJpeg(file, small) {
  const buffer = await fs.readFile(file);
  const img = small ? await heic.decodeSmall(buffer, 240) : await heic.decodeFull(buffer);
  const jpeg = await sharp(img.data, { raw: { width: img.width, height: img.height, channels: 4 } })
    .removeAlpha().jpeg({ quality: 92 }).toBuffer();
  return heic.attachIcc(jpeg, heic.iccProfile(buffer));
}

// RAW previews often omit the rotation recorded in the RAW file itself.
async function withOrientation(input, orientation) {
  if (!(orientation > 1) || (await sharp(input).metadata()).orientation) return input;
  return sharp(input).withMetadata({ orientation }).jpeg({ quality: 95 }).toBuffer();
}

/** A 128-bit fingerprint of the picture's light and dark pattern (difference hash). */
async function fingerprint({ source }) {
  let bits = '';
  for (const [w, h, step] of [[9, 8, 1], [8, 9, 8]]) {
    const px = await sharp(source).greyscale().resize(w, h, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
    const { data, info: { channels } } = px;
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      const i = y * w + x;
      bits += data[i * channels] < data[(i + step) * channels] ? '1' : '0';
    }
  }
  return bits.match(/.{4}/g).map((b) => parseInt(b, 2).toString(16)).join('');
}

/** Render a thumbnail or full-size display copy. `source` may be a RAW file's extracted preview. */
async function render({ source, kind, size, out, orientation }) {
  let input = kind === 'heic' ? await heicJpeg(source, size === 'thumb') : source;
  input = await withOrientation(input, orientation);
  // Temp name then rename, so an interrupted write never leaves a broken cache file.
  const tmp = `${out}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  if (size === 'thumb') {
    await sharp(input, { failOn: 'none' }).autoOrient()
      .resize(THUMB, THUMB, { fit: 'outside', withoutEnlargement: true })
      .webp({ quality: 80 }).toFile(tmp);
  } else if (kind === 'heic') {
    await fs.writeFile(tmp, input);
  } else {
    await sharp(input, { failOn: 'none' }).autoOrient().webp({ quality: 92 }).toFile(tmp);
  }
  await fs.rename(tmp, out);
}

/** A small picture of one face. @param box its place, as shares of the photo */
async function portrait({ source, box, out }) {
  const { width: W, height: H } = (await sharp(source).metadata()).autoOrient;
  const side = Math.min(W, H, Math.round(Math.max(box.w * W, box.h * H) * 1.5));
  const place = (middle, size) => Math.round(Math.max(0, Math.min(size - side, middle * size - side / 2)));
  const tmp = `${out}.${process.pid}.tmp`;
  await sharp(source, { failOn: 'none' }).autoOrient().extract({ left: place(box.x + box.w / 2, W), top: place(box.y + box.h / 2, H), width: side, height: side })
    .resize(240, 240).webp({ quality: 85 }).toFile(tmp);
  await fs.rename(tmp, out);
}

module.exports = { render, fingerprint, portrait };
