'use strict';
// Loads models on the LiteRT engine, which expects to be in a browser's worker. This gives
// it the one function it uses from there. Only for a process of its own.
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const sharp = require('./sharp'); // before the globals below, which would confuse it

let engine;
async function start() {
  const wasm = path.join(path.dirname(require.resolve('@litertjs/core')), '..', 'wasm');
  globalThis.self = globalThis;
  globalThis.fetch = () => Promise.reject(new Error('Not allowed')); // files are read directly
  globalThis.importScripts = (script) => {
    const code = `(function (require, __filename, __dirname) {${fs.readFileSync(script, 'utf8')}\n;globalThis.ModuleFactory = ModuleFactory; })`;
    vm.runInThisContext(code, { filename: script })(require, script, wasm);
  };
  const litert = await import('@litertjs/core');
  await litert.loadLiteRt(path.join(wasm, 'litert_wasm_internal.js'));
  return litert;
}

/**
 * Some models leave open how many pictures they take at once, which the engine refuses.
 * This settles it on one, in memory: every size marked as open (-1) becomes 1.
 * The places follow the layout of TensorFlow Lite's file format (a FlatBuffer).
 */
function oneAtATime(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const follow = (at) => at + view.getUint32(at, true);
  const field = (table, n) => {
    const entries = table - view.getInt32(table, true), at = 4 + 2 * n;
    const offset = at < view.getUint16(entries, true) ? view.getUint16(entries + at, true) : 0;
    return offset ? follow(table + offset) : 0;
  };
  const each = (vector, fn) => { for (let i = 0; vector && i < view.getUint32(vector, true); i++) fn(vector + 4 + 4 * i); };
  each(field(follow(0), 2), (graph) => each(field(follow(graph), 0), (tensor) => {
    each(field(follow(tensor), 7), (size) => { if (view.getInt32(size, true) === -1) view.setInt32(size, 1, true); });
  }));
  return bytes;
}

/** @returns a function from numbers and their shape to the model's outputs, each an array of numbers */
async function loadModel(file) {
  const litert = await (engine ??= start());
  const model = await litert.loadAndCompile(oneAtATime(new Uint8Array(fs.readFileSync(file))), { accelerator: 'wasm' });
  return async (numbers, shape) => {
    const input = new litert.Tensor(numbers, shape);
    let output = [];
    try {
      output = await model.run(input);
      return output.map((o) => o.toTypedArray().slice());
    } finally {
      input.delete();
      for (const o of output) o.delete();
    }
  };
}

/**
 * Answer the files that the app sends, one after the other.
 * @param ready what has to be loaded first
 * @param work async (loaded, file, option) => the answer
 */
function serve(ready, work) {
  try { os.setPriority(10); } catch { /* only a courtesy to what is on screen */ }
  ready.catch((err) => process.send({ fatal: err.message || 'it could not be started' }));
  let queue = ready.catch(() => {});
  process.on('message', ({ id, file, option }) => {
    queue = queue.then(async () => {
      let reply;
      try { reply = { id, result: await work(await ready, file, option) }; } catch (err) { reply = { id, error: err.message || 'It did not work' }; }
      process.send(reply);
    });
  });
  process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
}

module.exports = { loadModel, serve, sharp };
