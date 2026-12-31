'use strict';
const fs = require('fs');

const DAY = 86400e3;

/** Display copies of photos, each made once and then read from the cache folder. */
class Renders {
  /**
   * @param render async (photo, size, out) writes the copy
   * @param pathOf (photo, size) => where the copy belongs
   */
  constructor(render, pathOf) {
    this.render = render;
    this.pathOf = pathOf;
    this.pending = new Map();
    this.failed = new Map(); // damaged files are not decoded again until retry()
  }

  async get(photo, size) {
    const out = this.pathOf(photo, size);
    const saved = fs.statSync(out, { throwIfNoEntry: false });
    if (saved) {
      // The date tells the cache limit what is still in use. Once a day is enough.
      if (Date.now() - saved.mtimeMs > DAY) await fs.promises.utimes(out, new Date(), new Date()).catch(() => {});
      return out;
    }
    if (this.failed.has(out)) throw this.failed.get(out);
    if (!this.pending.has(out)) {
      this.pending.set(out, this.render(photo, size, out)
        .catch((err) => {
          // A missing file may only be on its way to another folder, or back.
          if (fs.existsSync(photo.file)) this.failed.set(out, err);
          console.error(`Cannot display ${photo.file}: ${err.message}`);
          throw err;
        })
        .finally(() => this.pending.delete(out)));
    }
    await this.pending.get(out);
    return out;
  }

  /** Give photos that failed another chance: the cause may have been temporary. */
  retry() { this.failed.clear(); }
}

module.exports = { Renders };
