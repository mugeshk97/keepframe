'use strict';
// Turns pictures into numbers that say what they look like, with Google's MobileNet V3
// model. Everything happens in this process, without a connection.
const { loadModel, serve, sharp } = require('./litert');

const SIDE = 224;

async function look(model, file) {
  const pixels = await sharp(file).toColourspace('srgb').removeAlpha().resize(SIDE, SIDE, { fit: 'fill' }).raw().toBuffer();
  const [numbers] = await model(Float32Array.from(pixels, (v) => v / 255), [1, SIDE, SIDE, 3]);
  let most = 0;
  for (const n of numbers) most = Math.max(most, Math.abs(n));
  // Only the direction counts, so a byte each is precise enough.
  return Buffer.from(Int8Array.from(numbers, (n) => Math.round(127 * n / (most || 1))).buffer);
}

serve(loadModel(process.argv[2]), look);
