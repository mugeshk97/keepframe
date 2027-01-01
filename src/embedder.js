'use strict';
const path = require('path');
const { fork } = require('child_process');

const IDLE = 30000; // the model takes some 200 MB, so it is let go when there is nothing to do

/** Runs the image model in a process of its own, started when first needed. */
class Embedder {
  constructor(model = path.join(__dirname, 'model', 'mobilenet_v3_small.tflite')) {
    this.model = model;
    this.broken = false; // it cannot run on this computer
    this.jobs = new Map();
    this.next = 0;
  }

  start() {
    const worker = fork(path.join(__dirname, 'embed-worker.js'), [this.model], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    this.worker = worker;
    worker.on('message', ({ id, look, error, fatal }) => {
      if (fatal) this.fail(fatal);
      const job = this.jobs.get(id);
      this.jobs.delete(id);
      if (job) { if (error) job.reject(new Error(error)); else job.resolve(look); }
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
    if (!this.broken && !this.closed) console.error(`Photos cannot be compared by their look: ${reason}`);
    this.broken = true;
    for (const job of this.jobs.values()) job.reject(new Error(reason));
    this.jobs.clear();
    this.stop();
  }

  rest() {
    clearTimeout(this.timer);
    if (!this.jobs.size) { this.timer = setTimeout(() => this.stop(), IDLE); this.timer.unref(); }
  }

  /** What a picture looks like, as bytes to give to similar.unpackLook. */
  look(file) {
    if (this.broken || this.closed) return Promise.reject(new Error('The image model is not available'));
    clearTimeout(this.timer);
    if (!this.worker) this.start();
    return new Promise((resolve, reject) => {
      const id = ++this.next;
      this.jobs.set(id, { resolve, reject });
      this.worker.send({ id, file }, () => {}); // a failure to send is followed by 'exit'
    });
  }

  stop() { clearTimeout(this.timer); const { worker } = this; this.worker = null; worker?.kill('SIGKILL'); }
  close() { this.closed = true; this.stop(); }
}

module.exports = { Embedder };
