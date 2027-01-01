'use strict';
// Turns pictures into numbers that say what they look like, with Google's MobileNet V3
// model on the LiteRT engine. Everything happens in this process, without a connection.
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const sharp = require('./sharp'); // before the globals below, which would confuse it

const SIDE = 224;
try { os.setPriority(10); } catch { /* only a courtesy to what is on screen */ }

/** LiteRT expects to be in a browser's worker. This gives it the one function it uses from there. */
async function loadModel(file) {
  const wasm = path.join(path.dirname(require.resolve('@litertjs/core')), '..', 'wasm');
  globalThis.self = globalThis;
  globalThis.fetch = () => Promise.reject(new Error('Not allowed')); // files are read directly
  globalThis.importScripts = (script) => {
    const code = `(function (require, __filename, __dirname) {${fs.readFileSync(script, 'utf8')}\n;globalThis.ModuleFactory = ModuleFactory; })`;
    vm.runInThisContext(code, { filename: script })(require, script, wasm);
  };
  const litert = await import('@litertjs/core');
  await litert.loadLiteRt(path.join(wasm, 'litert_wasm_internal.js'));
  return { litert, model: await litert.loadAndCompile(new Uint8Array(fs.readFileSync(file)), { accelerator: 'wasm' }) };
}

async function look({ litert, model }, file) {
  const pixels = await sharp(file).toColourspace('srgb').removeAlpha().resize(SIDE, SIDE, { fit: 'fill' }).raw().toBuffer();
  const input = new litert.Tensor(Float32Array.from(pixels, (v) => v / 255), [1, SIDE, SIDE, 3]);
  let output = [];
  try {
    output = await model.run(input);
    const numbers = output[0].toTypedArray();
    let most = 0;
    for (const n of numbers) most = Math.max(most, Math.abs(n));
    // Only the direction counts, so a byte each is precise enough.
    return Buffer.from(Int8Array.from(numbers, (n) => Math.round(127 * n / (most || 1))).buffer);
  } finally {
    input.delete();
    for (const o of output) o.delete();
  }
}

const ready = loadModel(process.argv[2]);
ready.catch((err) => process.send({ fatal: err.message || 'it could not be started' }));
let queue = ready.catch(() => {});
process.on('message', ({ id, file }) => {
  queue = queue.then(async () => {
    let reply;
    try { reply = { id, look: await look(await ready, file) }; } catch (err) { reply = { id, error: err.message || 'Comparing failed' }; }
    process.send(reply);
  });
});
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
