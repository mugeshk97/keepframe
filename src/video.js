'use strict';
const fs = require('fs/promises');
const { spawn } = require('child_process');
const { setTimeout: sleep } = require('timers/promises');

const HDR_TO_SDR = 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv';
const filters = (scale, hdr) => [scale, hdr && HDR_TO_SDR, 'format=yuv420p'].filter(Boolean).join(',');

/** Uses ffmpeg for video thumbnails and for videos Chromium cannot play, such as iPhone HEVC. */
class VideoTool {
  constructor(binary, slots = 3) {
    this.binary = binary;
    this.slots = slots;
    this.waiting = [];
    this.children = new Set();
    this.conversion = null;
  }

  run(args, { onOut, onStart, okCodes = [0] } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.binary, ['-hide_banner', '-nostdin', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
      this.children.add(child);
      let err = '';
      child.stdout.on('data', (d) => onOut?.(String(d)));
      child.stderr.on('data', (d) => { err = (err + d).slice(-20000); });
      child.on('error', (e) => {
        this.children.delete(child);
        reject(new Error(e.code === 'ENOENT' ? 'The video converter (ffmpeg) is not installed' : e.message));
      });
      child.on('close', (code) => {
        this.children.delete(child);
        if (okCodes.includes(code)) resolve(err);
        else reject(new Error(child.killed ? 'Cancelled' : err.trim().split('\n').pop() || 'Video could not be read'));
      });
      onStart?.(child);
    });
  }

  // With no output file ffmpeg exits with 1 after describing the input.
  async probe(file) {
    const info = await this.run(['-i', file], { okCodes: [0, 1] });
    const line = /Stream #.*Video: .*/.exec(info)?.[0] || '';
    const size = /, (\d{2,5})x(\d{2,5})/.exec(line);
    return {
      hdr: /arib-std-b67|smpte2084/.test(line),
      longSide: size ? Math.max(Number(size[1]), Number(size[2])) : 0,
      fps: Number(/([\d.]+) fps/.exec(line)?.[1]) || 30,
      playable: /Video: (h264|vp8|vp9|av1)\b/.test(line) && !/yuv4(20|22|44)p1[02]/.test(line),
    };
  }

  /** Write one frame as a JPEG. Newest request first, a few at a time. */
  async poster(file, out, duration) {
    if (this.slots > 0) this.slots--;
    else await new Promise((go) => this.waiting.push(go));
    try {
      const at = Math.min(1, (duration || 0) / 3).toFixed(2);
      const { hdr } = await this.probe(file);
      const vf = filters('scale=800:800:force_original_aspect_ratio=increase', hdr);
      await this.run(['-v', 'error', '-ss', at, '-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', vf, '-q:v', '3', '-update', '1', '-y', out]);
      await fs.access(out);
    } finally {
      const next = this.waiting.pop();
      if (next) next(); else this.slots++;
    }
  }

  /**
   * Convert to H.264 MP4. The picture can be watched through stream() while this
   * runs. Asking again for the same output joins it; another output replaces it.
   */
  convert(file, out, duration, onProgress) {
    if (this.conversion?.out === out) return this.conversion.promise;
    this.cancel();
    const job = { out, tmp: `${out}.${Math.random().toString(36).slice(2)}.tmp`, encoded: false, cancelled: false };
    this.conversion = job;
    job.promise = this.encode(job, file, duration, onProgress).finally(async () => {
      job.encoded = true;
      if (this.conversion === job) this.conversion = null;
      await fs.rm(job.tmp, { force: true });
      await fs.rm(`${job.tmp}2.tmp`, { force: true });
    });
    return job.promise;
  }

  async encode(job, file, duration, onProgress) {
    const step = async (args, onOut) => {
      if (job.cancelled) throw new Error('Cancelled');
      await this.run(args, { onOut, onStart: (child) => { job.child = child; } });
    };
    const { hdr, longSide, fps } = await this.probe(file);
    // Decoding 4K HEVC and converting HDR colours are the slow parts. To keep up
    // with playback, both are shown at 720p, and above 35 fps the frames that no
    // other frame depends on are skipped.
    const max = hdr || longSide > 1920 ? 1280 : 1920;
    const fast = fps > 35;
    const scale = `${fast ? 'fps=30,' : ''}scale=w='if(gte(iw,ih),min(${max},iw),-2)':h='if(gte(iw,ih),-2,min(${max},ih))':flags=fast_bilinear,scale=trunc(iw/2)*2:trunc(ih/2)*2`;
    await step([
      '-v', 'error', ...(fast ? ['-skip_frame', 'noref'] : []), '-i', file, '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', filters(scale, hdr), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '21', '-g', '30',
      '-c:a', 'aac', '-b:a', '160k', '-movflags', 'empty_moov+default_base_moof+frag_keyframe', '-flush_packets', '1',
      '-progress', 'pipe:1', '-f', 'mp4', '-y', job.tmp,
    ], (text) => {
      const m = /out_time_us=(\d+)/.exec(text);
      if (m && duration) onProgress(Math.min(1, Number(m[1]) / 1e6 / duration));
    });
    job.encoded = true;
    // Repackage without re-encoding, so the saved copy can be searched freely.
    await step(['-v', 'error', '-i', job.tmp, '-c', 'copy', '-movflags', '+faststart', '-f', 'mp4', '-y', `${job.tmp}2.tmp`]);
    await fs.rename(`${job.tmp}2.tmp`, job.out);
  }

  /** The output of a running conversion, delivered as it is written. */
  async stream(out) {
    const job = this.conversion;
    if (job?.out !== out) return null;
    let handle;
    while (!handle) {
      try { handle = await fs.open(job.tmp, 'r'); } catch (err) {
        if (job.encoded) throw err;
        await sleep(50);
      }
    }
    let at = 0;
    let open = true;
    const close = async () => { if (open) { open = false; await handle.close(); } };
    return new ReadableStream({
      async pull(controller) {
        while (open) {
          const { encoded } = job; // read first: data written before this is then never missed
          const { bytesRead, buffer } = await handle.read(Buffer.alloc(256 * 1024), 0, 256 * 1024, at);
          if (bytesRead) {
            at += bytesRead;
            controller.enqueue(new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead));
            return;
          }
          if (encoded) {
            await close();
            if (job.cancelled) controller.error(new Error('Cancelled')); else controller.close();
            return;
          }
          await sleep(60);
        }
      },
      cancel: close,
    });
  }

  /** Stop converting, unless it is for `keep`. */
  cancel(keep) {
    const job = this.conversion;
    if (!job || job.out === keep) return;
    job.cancelled = true;
    job.child?.kill('SIGKILL');
    this.conversion = null;
  }

  close() { for (const c of this.children) c.kill('SIGKILL'); }
}

module.exports = { VideoTool };
