'use strict';
// Finds the faces in a picture and how open their eyes are, with three models by Google
// (see src/model). The steps around the models follow MediaPipe's Face Landmarker.
const path = require('path');
const sharp = require('./sharp');
const { pack } = require('./grouping');

// Two face finders: one for faces that fill much of the view, one for those further away.
// Each answers for the cells of one or more grids, several times per cell.
const centres = (...grids) => grids.flatMap(([cells, times]) => Array.from({ length: cells * cells * times }, (_, i) => {
  const cell = Math.floor(i / times);
  return [(cell % cells + 0.5) / cells, (Math.floor(cell / cells) + 0.5) / cells];
}));
const NEAR = { side: 128, cells: centres([16, 2], [8, 6]), score: 0.6 };
const FAR = { side: 192, cells: centres([48, 1]), score: 0.6 };
const OVERLAP = 0.3;
const MESH = 256;
const BLINK_LEFT = 9, BLINK_RIGHT = 10; // among the 52 expressions
// The 146 of the 478 points of a face that its expression is read from.
const POINTS = [0, 1, 4, 5, 6, 7, 8, 10, 13, 14, 17, 21, 33, 37, 39, 40, 46, 52, 53, 54, 55, 58, 61, 63, 65, 66, 67, 70, 78, 80, 81, 82, 84, 87, 88, 91, 93, 95, 103, 105, 107, 109, 127, 132, 133, 136, 144, 145, 146, 148, 149, 150, 152, 153, 154, 155, 157, 158, 159, 160, 161, 162, 163, 168, 172, 173, 176, 178, 181, 185, 191, 195, 197, 234, 246, 249, 251, 263, 267, 269, 270, 276, 282, 283, 284, 285, 288, 291, 293, 295, 296, 297, 300, 308, 310, 311, 312, 314, 317, 318, 321, 323, 324, 332, 334, 336, 338, 356, 361, 362, 365, 373, 374, 375, 377, 378, 379, 380, 381, 382, 384, 385, 386, 387, 388, 389, 390, 397, 398, 400, 402, 405, 409, 415, 454, 466, 468, 469, 470, 471, 472, 473, 474, 475, 476, 477];

const sigmoid = (x) => 1 / (1 + Math.exp(-Math.max(-100, Math.min(100, x))));
function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  // Of the smaller one as well: a part of a face seen at the edge of a tile lies inside the whole face.
  return Math.max(w * h / (a.w * a.h + b.w * b.h - w * h), 0.5 * w * h / Math.min(a.w * a.h, b.w * b.h));
}
/** The surest of the boxes that lie on each other. */
function best(boxes) {
  const kept = [];
  for (const box of boxes.sort((a, b) => b.score - a.score)) if (!kept.some((k) => overlap(k, box) > OVERLAP)) kept.push(box);
  return kept;
}

/** Square parts of a picture that together cover it, each 1/level of its longer side. */
function squares(width, height, level) {
  const side = Math.max(width, height) / level, out = [];
  const along = (size) => {
    if (size <= side) return [(size - side) / 2];
    const n = Math.ceil((size - side) / (side * 0.75)) + 1; // a quarter shared, so that a face is whole in one of them
    return Array.from({ length: n }, (_, i) => (size - side) * i / (n - 1));
  };
  for (const y of along(height)) for (const x of along(width)) out.push({ x, y, side });
  return out;
}

async function shrink({ data, width, height }, by) {
  if (by >= 1) return { data, width, height };
  const out = await sharp(data, { raw: { width, height, channels: 3 } }).resize(Math.round(width * by), Math.round(height * by), { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  return { data: out.data, width: out.info.width, height: out.info.height };
}

/** Copy a square of the picture, turned by `angle` around its middle, to side × side numbers. */
function cut({ data, width, height }, { cx, cy, side, angle = 0 }, to, low, high, edge) {
  const out = new Float32Array(to * to * 3);
  const step = side / to, cos = Math.cos(angle) * step, sin = Math.sin(angle) * step;
  const scale = (high - low) / 255;
  // Several samples per pixel when shrinking, so that fine detail does not turn into noise.
  const n = Math.max(1, Math.min(4, Math.round(step)));
  for (let j = 0; j < to; j++) for (let i = 0; i < to; i++) {
    let r = 0, g = 0, b = 0;
    for (let q = 0; q < n * n; q++) {
      const u = i + (q % n + 0.5) / n - to / 2, v = j + (Math.floor(q / n) + 0.5) / n - to / 2;
      let x = cx + u * cos - v * sin - 0.5, y = cy + u * sin + v * cos - 0.5;
      if (!edge && (x < -0.5 || y < -0.5 || x > width - 0.5 || y > height - 0.5)) continue; // black around it
      x = Math.max(0, Math.min(width - 1, x)); y = Math.max(0, Math.min(height - 1, y));
      const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
      const a = (y0 * width + x0) * 3, right = x0 < width - 1 ? 3 : 0, down = y0 < height - 1 ? width * 3 : 0;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
      r += data[a] * w00 + data[a + right] * w10 + data[a + down] * w01 + data[a + down + right] * w11;
      g += data[a + 1] * w00 + data[a + right + 1] * w10 + data[a + down + 1] * w01 + data[a + down + right + 1] * w11;
      b += data[a + 2] * w00 + data[a + right + 2] * w10 + data[a + down + 2] * w01 + data[a + down + right + 2] * w11;
    }
    const o = (j * to + i) * 3, k = scale / (n * n);
    out[o] = low + r * k; out[o + 1] = low + g * k; out[o + 2] = low + b * k;
  }
  return out;
}

/** Each pixel averaged with its neighbours, all but those at the edge. */
function smooth(g, n) {
  const out = Float32Array.from(g);
  for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) {
    const i = y * n + x;
    out[i] = (4 * g[i] + 2 * (g[i - 1] + g[i + 1] + g[i - n] + g[i + n]) + g[i - n - 1] + g[i - n + 1] + g[i + n - 1] + g[i + n + 1]) / 16;
  }
  return out;
}

/**
 * How sharp a face is at a given size, or null when the photo has not that many pixels of it.
 * The fine detail is set against the contrast, so that light does not count as sharpness.
 * Smoothing comes first, or the grain of a photo taken in the dark would count as detail.
 */
function sharpness(image, roi, width, size) {
  if (width < size) return null;
  const to = Math.round(roi.side * size / width * 0.62); // the middle: eyes, nose and mouth, without hair
  const px = cut(image, { ...roi, side: roi.side * 0.62 }, to, 0, 1, true);
  let grey = new Float32Array(to * to);
  let sum = 0;
  for (let i = 0; i < grey.length; i++) { grey[i] = 0.299 * px[i * 3] + 0.587 * px[i * 3 + 1] + 0.114 * px[i * 3 + 2]; sum += grey[i]; }
  const mean = sum / grey.length;
  grey = smooth(smooth(grey, to), to);
  let detail = 0, contrast = 0;
  for (let y = 3; y < to - 3; y++) for (let x = 3; x < to - 3; x++) {
    const i = y * to + x;
    detail += (4 * grey[i] - grey[i - 1] - grey[i + 1] - grey[i - to] - grey[i + to]) ** 2;
    contrast += (grey[i] - mean) ** 2;
  }
  return Number((detail / (contrast + 1e-3 * to * to)).toPrecision(4));
}

const SIZES = [48, 96, 192, 384]; // widths of a face at which its sharpness is measured
const MOST = 20; // faces judged per photo
const SMALLEST = 0.02; // of the photo's longer side; what is smaller is a passer-by
const KNOWABLE = 32; // pixels across a face below which it is not clear whose it is
const READABLE = 50; // pixels across a face below which its eyes cannot be judged

// Where the eyes, the tip of the nose and the corners of the mouth have to be in the picture
// of a face that SFace is given, 112 pixels wide, and the points of a face that they are.
const PLACES = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
const MARKS = [[33, 133], [362, 263], [1], [61], [291]];
const PRINT = 112;

/** The square of a photo that brings these five points closest to PLACES. */
function upright(points) {
  const mean = (list, n) => list.reduce((sum, p) => sum + p[n], 0) / list.length;
  const [ax, ay, bx, by] = [mean(PLACES, 0), mean(PLACES, 1), mean(points, 0), mean(points, 1)];
  let along = 0, across = 0, size = 0;
  PLACES.forEach(([x, y], i) => {
    const u = x - ax, v = y - ay, p = points[i][0] - bx, q = points[i][1] - by;
    along += u * p + v * q; across += u * q - v * p; size += u * u + v * v;
  });
  const cos = along / size, sin = across / size; // turned and enlarged from PLACES to the photo
  const u = PRINT / 2 - ax, v = PRINT / 2 - ay;
  return { cx: bx + u * cos - v * sin, cy: by + u * sin + v * cos, side: PRINT * Math.hypot(cos, sin), angle: Math.atan2(sin, cos) };
}

class Faces {
  /** @param loadModel from litert.js */
  static async load(loadModel, dir = path.join(__dirname, 'model')) {
    const faces = new Faces();
    faces.near = { ...NEAR, run: await loadModel(path.join(dir, 'face_near.tflite')) };
    faces.far = { ...FAR, run: await loadModel(path.join(dir, 'face_far.tflite')) };
    faces.mesh = await loadModel(path.join(dir, 'face_landmarks.tflite'));
    faces.expression = await loadModel(path.join(dir, 'face_blendshapes.tflite'));
    faces.identity = () => (faces.who ??= loadModel(path.join(dir, 'face_identity.tflite'))); // only when asked for
    return faces;
  }

  /** @returns boxes in pixels, each with its eyes and a score */
  async detect(image, least = 0, levels = [[this.near, 1], [this.near, 2], [this.far, 2], [this.far, 4]]) {
    const found = [];
    const long = Math.max(image.width, image.height);
    for (const [finder, level] of levels) {
      const { side, cells } = finder;
      const small = await shrink(image, side * level / long); // so that a square is as large as the model wants it
      const k = small.width / image.width;
      for (const s of squares(image.width, image.height, level)) {
        const out = await finder.run(cut(small, { cx: (s.x + s.side / 2) * k, cy: (s.y + s.side / 2) * k, side: s.side * k }, side, -1, 1, false), [1, side, side, 3]);
        const boxes = out.find((o) => o.length === cells.length * 16), scores = out.find((o) => o.length === cells.length);
        cells.forEach(([ax, ay], i) => {
          const score = sigmoid(scores[i]);
          if (score < finder.score) return;
          const at = (n) => ({ x: s.x + (boxes[i * 16 + n] / side + ax) * s.side, y: s.y + (boxes[i * 16 + n + 1] / side + ay) * s.side });
          const c = at(0), w = boxes[i * 16 + 2] / side * s.side, h = boxes[i * 16 + 3] / side * s.side;
          if (w > 0 && h > 0 && Math.max(w, h) >= least) found.push({ x: c.x - w / 2, y: c.y - h / 2, w, h, score, eyes: [at(4), at(6)] });
        });
      }
    }
    return best(found);
  }

  /** The 478 points of a face, how closed each eye is, and how clearly it is a face (above 0.5 it is). */
  async read(image, { x, y, w, h, eyes: [right, left] }) {
    const roi = { cx: x + w / 2, cy: y + h / 2, side: Math.max(w, h) * 1.5, angle: Math.atan2(left.y - right.y, left.x - right.x) };
    const out = await this.mesh(cut(image, roi, MESH, 0, 1, true), [1, MESH, MESH, 3]);
    const raw = out.find((o) => o.length === 1434);
    const [presence] = out.filter((o) => o.length === 1);
    const cos = Math.cos(roi.angle) * roi.side / MESH, sin = Math.sin(roi.angle) * roi.side / MESH;
    const points = [];
    for (let i = 0; i < raw.length; i += 3) {
      const u = raw[i] - MESH / 2, v = raw[i + 1] - MESH / 2;
      points.push({ x: roi.cx + u * cos - v * sin, y: roi.cy + u * sin + v * cos, z: raw[i + 2] * roi.side / MESH });
    }
    const [scores] = await this.expression(Float32Array.from(POINTS.flatMap((i) => [points[i].x, points[i].y])), [1, POINTS.length, 2]);
    return { presence: presence[0], points, blink: [scores[BLINK_LEFT], scores[BLINK_RIGHT]], roi };
  }

  /** What tells this face from others: 128 numbers of one byte each, see grouping.js. */
  async print(image, points) {
    const five = MARKS.map((list) => ['x', 'y'].map((k) => list.reduce((sum, i) => sum + points[i][k], 0) / list.length));
    const run = await this.identity();
    const [out] = await run(cut(image, upright(five), PRINT, 0, 255, false), [1, PRINT, PRINT, 3]);
    const length = Math.hypot(...out);
    return Int8Array.from(out, (v) => Math.max(-127, Math.min(127, Math.round(v / length * 400))));
  }

  /** Everything worth keeping about the faces of a photo, largest first. See facing.js. */
  async judge(image, who = false) { // who: also what tells them apart
    const long = Math.max(image.width, image.height);
    const boxes = (await this.detect(image, long * SMALLEST)).sort((a, b) => b.w * b.h - a.w * a.h).slice(0, MOST);
    const out = [];
    for (const box of boxes) {
      const { presence, points, blink, roi } = await this.read(image, box);
      // A face turned away or half hidden has no readable points, but its place is known.
      // When the finder is not sure either, it was a pattern that only resembled one.
      const whole = presence >= 0.5;
      if (!whole && box.score < 0.75) continue;
      const xs = whole ? points.map((p) => p.x) : [box.x, box.x + box.w], ys = whole ? points.map((p) => p.y) : [box.y, box.y + box.h];
      const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y;
      // How far the nose is along the line from eye to eye: about half way when seen from the front.
      const a = points[33], b = points[263], n = points[1];
      const turn = ((n.x - a.x) * (b.x - a.x) + (n.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2);
      const readable = whole && w >= READABLE && turn > 0.2 && turn < 0.8;
      const round = (v) => Math.round(v * 1e4) / 1e4;
      out.push({
        x: round(x / image.width), y: round(y / image.height), w: round(w / image.width), h: round(h / image.height),
        closed: readable ? Math.round(100 * Math.min(...blink)) / 100 : null,
        sharp: SIZES.map((size) => sharpness(image, roi, w, size)),
      });
      if (who) out.at(-1).print = whole && w >= KNOWABLE ? pack(await this.print(image, points)) : null; // as text
    }
    return out;
  }
}

module.exports = { Faces, squares, cut, best, sharpness };