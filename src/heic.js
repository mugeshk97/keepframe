'use strict';
const lib = require('libheif-js/wasm-bundle');

// Runs fn with the primary image handle and frees everything afterwards.
async function withPrimary(buffer, fn) {
  const decoder = new lib.HeifDecoder();
  const images = decoder.decode(buffer);
  try {
    const image = images.find((i) => i.is_primary()) || images[0];
    if (!image) throw new Error('No image found in HEIC file');
    return await fn(image);
  } finally {
    for (const i of images) i.free();
    if (decoder.decoder) lib.heif_context_free(decoder.decoder);
    decoder.decoder = null;
  }
}

async function pixels(handle) {
  const result = await lib.heif_js_decode_image2(
    handle, lib.heif_colorspace.heif_colorspace_RGB, lib.heif_chroma.heif_chroma_interleaved_RGBA);
  if (!result || result.code) throw new Error('HEIC image could not be decoded');
  try {
    const ch = result.channels.find((c) => c.id === lib.heif_channel.heif_channel_interleaved);
    const { width, height, stride } = ch;
    const data = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++) {
      data.set(ch.data.subarray(y * stride, y * stride + width * 4), y * width * 4);
    }
    return { data, width, height };
  } finally {
    lib.heif_image_release(result.image);
  }
}

// The JS wrapper has no thumbnail call, so this uses the exported C function
// and points the wrapper's handle at the thumbnail while it is decoded.
async function embeddedThumbnail(image) {
  const main = image.handle.$$.ptr;
  const mem = lib._malloc(24); // [0..11] heif_error, [12] id, [16] handle
  let thumb = 0;
  try {
    if (lib._heif_image_handle_get_list_of_thumbnail_IDs(main, mem + 12, 1) < 1) return null;
    const id = lib.HEAPU32[(mem + 12) >> 2];
    lib.HEAPU32[(mem + 16) >> 2] = 0;
    lib._heif_image_handle_get_thumbnail(mem, main, id, mem + 16);
    if (lib.HEAPU32[mem >> 2] !== 0) return null;
    thumb = lib.HEAPU32[(mem + 16) >> 2];
    if (!thumb) return null;
    image.handle.$$.ptr = thumb;
    return await pixels(image.handle);
  } catch {
    return null;
  } finally {
    image.handle.$$.ptr = main;
    if (thumb) lib._heif_image_handle_release(thumb);
    lib._free(mem);
  }
}

const decodeFull = (buffer) => withPrimary(buffer, (image) => pixels(image.handle));

/** Embedded thumbnail if usable, otherwise the full image. */
const decodeSmall = (buffer, minSize) => withPrimary(buffer, async (image) => {
  const small = await embeddedThumbnail(image);
  if (small && Math.max(small.width, small.height) >= minSize) {
    // A shape mismatch means the thumbnail lacks the main image's rotation or crop.
    const ratio = (small.width / small.height) / (image.get_width() / image.get_height());
    if (Math.abs(ratio - 1) < 0.05) return { ...small, embedded: true };
  }
  return pixels(image.handle);
});

/** Extract the ICC profile (iPhones use Display P3) from the 'colr' box. */
function iccProfile(buffer) {
  for (const type of ['colrprof', 'colrrICC']) {
    const at = buffer.indexOf(type, 0, 'latin1');
    if (at < 4) continue;
    const size = buffer.readUInt32BE(at - 4) - 12;
    if (size > 128 && at + 8 + size <= buffer.length) return buffer.subarray(at + 8, at + 8 + size);
  }
  return null;
}

/** Tag a JPEG with an ICC profile without altering its pixels. */
function attachIcc(jpeg, icc) {
  if (!icc || icc.length > 65000) return jpeg;
  const head = Buffer.alloc(18);
  head.writeUInt16BE(0xffe2, 0);
  head.writeUInt16BE(icc.length + 16, 2);
  head.write('ICC_PROFILE\0', 4, 'latin1');
  head[16] = 1;
  head[17] = 1;
  return Buffer.concat([jpeg.subarray(0, 2), head, icc, jpeg.subarray(2)]);
}

module.exports = { decodeFull, decodeSmall, iccProfile, attachIcc };
