'use strict';
const path = require('path');
const { fork } = require('child_process');

/**
 * Decoder processes. They are separate processes, not threads, because sharp's
 * bundled GLib conflicts with the GTK copy in Electron's main process, and so
 * that a damaged photo cannot crash the app.
 * Newest request first, so what is on screen wins.
 */
class Pool {
  constructor(size) {
    this.workers = new Set();
    this.idle = [];
    this.queue = [];
    for (let i = 0; i < size; i++) this.spawn();
  }

  spawn() {
    const worker = fork(path.join(__dirname, 'worker.js'));
    this.workers.add(worker);
    const settle = (error, result) => {
      const task = worker.task;
      worker.task = null;
      if (task) error ? task.reject(new Error(error)) : task.resolve(result);
      return task;
    };
    worker.on('message', ({ error, result }) => { settle(error, result); this.idle.push(worker); this.pump(); });
    worker.on('error', (err) => settle(err.message));
    worker.on('exit', () => {
      this.workers.delete(worker);
      this.idle = this.idle.filter((w) => w !== worker);
      // Replace a decoder that died on a photo; one that never got a job would just die again.
      if (settle('The decoder stopped unexpectedly') && !this.closed) { this.spawn(); this.pump(); }
    });
    this.idle.push(worker);
  }

  run(job, urgent = false) {
    return new Promise((resolve, reject) => {
      this.queue.push({ job, urgent, resolve, reject });
      this.pump();
    });
  }

  pump() {
    while (this.idle.length && this.queue.length) {
      let i = this.queue.findLastIndex((t) => t.urgent);
      if (i < 0) i = this.queue.length - 1;
      const [task] = this.queue.splice(i, 1);
      const worker = this.idle.pop();
      worker.task = task;
      worker.send(task.job);
    }
  }

  close() { this.closed = true; for (const w of this.workers) w.kill('SIGKILL'); }
}

module.exports = { Pool };
