'use strict';
const path = require('path');
const { fork } = require('child_process');

const MANY = 150; // files after which a process starts anew, as the memory it holds grows slowly
const IDLE = 30000; // the model takes some 200 MB, so it is let go when there is nothing to do

/** Runs models in a process of its own, started when first needed. */
class ModelProcess {
  /** @param script what to run, from this folder, and its arguments
   *  @param trouble said in the log when it does not work on this computer */
  constructor(script, args, trouble) {
    Object.assign(this, { script, args, trouble });
    this.broken = false; // it cannot run on this computer
    this.jobs = new Map();
    this.next = 0;
  }

  start() {
    const worker = fork(path.join(__dirname, this.script), this.args, { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    this.worker = worker;
    this.done = 0;
    worker.on('message', ({ id, result, error, fatal }) => {
      if (fatal) this.fail(fatal);
      const job = this.jobs.get(id);
      this.jobs.delete(id);
      if (job) { if (error) job.reject(new Error(error)); else job.resolve(result); }
      this.done++;
      this.rest();
    });
    const gone = () => {
      if (this.worker !== worker) return;
      this.worker = null;
      if (this.jobs.size) this.fail('it stopped unexpectedly');
    };
    worker.on('error', gone);
    worker.on('exit', gone);
  }

  fail(reason) {
    if (!this.broken && !this.closed) console.error(`${this.trouble}: ${reason}`);
    this.broken = true;
    for (const job of this.jobs.values()) job.reject(new Error(reason));
    this.jobs.clear();
    this.stop();
  }

  rest() {
    clearTimeout(this.timer);
    if (this.jobs.size) return;
    if (this.done >= MANY) this.stop(); else { this.timer = setTimeout(() => this.stop(), IDLE); this.timer.unref(); }
  }

  run(file, option) {
    if (this.broken || this.closed) return Promise.reject(new Error('The model is not available'));
    clearTimeout(this.timer);
    if (!this.worker) this.start();
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      this.jobs.set(id, { resolve, reject });
      this.worker.send({ id, file, option }, () => {}); // a failure to send is followed by 'exit'
    });
  }

  stop() { clearTimeout(this.timer); const { worker } = this; this.worker = null; worker?.kill('SIGKILL'); }
  close() { this.closed = true; this.stop(); }
}

class Embedder extends ModelProcess {
  constructor(model = path.join(__dirname, 'model', 'mobilenet_v3_small.tflite')) {
    super('embed-worker.js', [model], 'Photos cannot be compared by their look');
  }
  /** What a picture looks like, as bytes to give to similar.unpackLook. */
  look(file) { return this.run(file); }
}

class FaceFinder extends ModelProcess {
  constructor(models = path.join(__dirname, 'model')) {
    super('face-worker.js', [models], 'Faces cannot be found');
  }
  /**
   * The faces in a picture, largest first, as described in facing.js.
   * @param who whether to add `print` to each, by which people can be told apart
   */
  find(file, who = false) { return this.run(file, who); }
}

module.exports = { Embedder, FaceFinder };
