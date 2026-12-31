'use strict';
const { app, BrowserWindow, dialog, ipcMain, protocol, session, shell, Menu } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { ExifTool } = require('exiftool-vendored');
const { Library } = require('./library');
const { Pool } = require('./pool');
const { kindOf, mimeOf } = require('./formats');
const { moveAll } = require('./move');
const { copyPhotos, movePhotos, trashPhotos } = require('./batch');
const { candidates } = require('./similar');
const { serveFile } = require('./serve');
const { VideoTool } = require('./video');
const { readJson, writeJson } = require('./store');

const FULL_CACHE_BYTES = 3e9;

protocol.registerSchemesAsPrivileged([
  { scheme: 'photo', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start);

async function start() {
  const data = app.getPath('userData');
  const settingsFile = path.join(data, 'settings.json');
  const settings = readJson(settingsFile, {});
  const thumbDir = path.join(data, 'photo-cache', 'thumb');
  const fullDir = path.join(data, 'photo-cache', 'full');
  for (const dir of [thumbDir, fullDir]) fs.mkdirSync(dir, { recursive: true });
  for (const dir of [thumbDir, fullDir]) {
    // Left behind if the app closed while a picture was being written.
    for (const name of fs.readdirSync(dir)) if (/\.(tmp|jpg)$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
  }
  pruneFullCache(fullDir);

  const cores = os.availableParallelism();
  const exif = new ExifTool({ maxProcs: Math.max(2, Math.min(6, cores - 1)) });
  const pool = new Pool(Math.max(2, Math.min(6, cores - 1)));
  const video = new VideoTool(ffmpegPath());
  // Nothing in this app needs the internet, so web requests are refused outright.
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, done) => done({ cancel: true }));
  const library = new Library(data, (file) => exif.read(file));

  // A folder given on the command line is opened instead of the remembered one.
  const isFolder = (p) => fs.existsSync(p) && fs.statSync(p).isDirectory();
  const arg = process.argv.slice(1)
    .filter((a) => !a.startsWith('-')).map((a) => path.resolve(a))
    .find((a) => a !== app.getAppPath() && isFolder(a));
  if (arg) settings.folder = arg;

  // ---- images ----
  const pending = new Map();
  const failed = new Map(); // damaged files are not decoded again until the app restarts
  async function rendered(photo, size) {
    const out = path.join(size === 'thumb' ? thumbDir : fullDir, `${photo.id}-${photo.key}`);
    if (fs.existsSync(out)) return out;
    if (failed.has(out)) throw failed.get(out);
    if (!pending.has(out)) {
      pending.set(out, renderPhoto(photo, size, out)
        .catch((err) => {
          failed.set(out, err);
          console.error(`Cannot display ${photo.file}: ${err.message}`);
          throw err;
        })
        .finally(() => pending.delete(out)));
    }
    await pending.get(out);
    return out;
  }

  async function renderPhoto(photo, size, out) {
    const kind = kindOf(photo.file);
    if (kind !== 'raw' && kind !== 'video') return pool.run({ source: photo.file, kind, size, out }, size === 'full');
    const preview = `${out}.preview.jpg`;
    try {
      if (kind === 'video') {
        await video.poster(photo.file, preview, photo.duration);
        await pool.run({ source: preview, kind, size, out });
        return;
      }
      await extractRawPreview(photo.file, preview);
      const { Orientation } = await exif.read(photo.file);
      await pool.run({ source: preview, kind, size, out, orientation: Number(Orientation) }, size === 'full');
    } finally {
      await fsp.rm(preview, { force: true });
    }
  }

  async function extractRawPreview(file, preview) {
    for (const method of ['extractJpgFromRaw', 'extractPreview']) {
      try {
        await fsp.rm(preview, { force: true });
        await exif[method](file, preview);
        return;
      } catch { /* try the next preview type */ }
    }
    throw new Error('No preview embedded in this RAW file');
  }

  // The video itself, or the moving half of a Live Photo.
  function clipOf(photo) {
    if (kindOf(photo.file) === 'video') return photo;
    if (photo.live) return photo.live;
    throw new Error('Not a video');
  }
  const convertedPath = (photo) => { const c = clipOf(photo); return path.join(fullDir, `${c.id}-${c.key}-h264`); };

  protocol.handle('photo', async (request) => {
    try {
      const [, size, id] = new URL(request.url).pathname.split('/');
      if (!['thumb', 'full', 'clip', 'converted', 'stream'].includes(size)) return new Response(null, { status: 404 });
      const photo = library.get(id); // only photos in the opened folder can be read
      if (size === 'clip') {
        const { file } = clipOf(photo);
        // Chromium identifies .mov by content but refuses its official type.
        return await serveFile(file, file.toLowerCase().endsWith('.webm') ? 'video/webm' : 'video/mp4', request);
      }
      if (size === 'stream') {
        const live = await video.stream(convertedPath(photo));
        if (live) return new Response(live, { headers: { 'content-type': 'video/mp4', 'cache-control': 'no-store' } });
      }
      if (size === 'converted' || size === 'stream') return await serveFile(convertedPath(photo), 'video/mp4', request);
      const kind = kindOf(photo.file);
      // sharp cannot read BMP, but Chromium can display it directly.
      const direct = kind === 'native' && (size === 'full' || photo.file.toLowerCase().endsWith('.bmp'));
      const file = direct ? photo.file : await rendered(photo, size);
      const type = direct ? mimeOf(photo.file) : kind === 'heic' && size === 'full' ? 'image/jpeg' : 'image/webp';
      return new Response(await fsp.readFile(file), {
        headers: { 'content-type': type, 'cache-control': 'max-age=31536000, immutable' },
      });
    } catch {
      return new Response(null, { status: 500 });
    }
  });

  // ---- window ----
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 1320, height: 860, minWidth: 720, minHeight: 480,
    backgroundColor: '#161719', title: 'Photo Viewer', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  app.on('second-instance', () => { if (win.isMinimized()) win.restore(); win.focus(); });

  // Files are copied, moved or trashed by one command at a time, and the folder is not
  // rescanned or changed meanwhile. Closing waits for the file in progress.
  let working = null;
  let closing = false;
  const stopped = () => closing;
  const refuseWhileWorking = () => { if (working) throw new Error('Files are still being moved or copied'); };
  async function exclusive(work) {
    refuseWhileWorking();
    working = work();
    try { return await working; } finally { working = null; }
  }
  win.on('close', (e) => {
    if (!working) return;
    e.preventDefault();
    if (closing) return;
    closing = true;
    const close = () => setImmediate(() => win.close());
    working.then(close, close);
  });

  // ---- commands from the window ----
  ipcMain.handle('folder', () => settings.folder || null);

  ipcMain.handle('choose-folder', async () => {
    refuseWhileWorking();
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose your photo folder', properties: ['openDirectory'],
      defaultPath: settings.folder || app.getPath('pictures'),
    });
    if (result.canceled) return null;
    settings.folder = result.filePaths[0];
    library.history = [];
    writeJson(settingsFile, settings);
    return settings.folder;
  });

  ipcMain.handle('scan', async (_e, token) => {
    if (!settings.folder) return null;
    refuseWhileWorking();
    return library.scan(settings.folder, (batch) => {
      if (!win.isDestroyed()) win.webContents.send('batch', { token, ...batch });
    });
  });

  ipcMain.handle('details', async (_e, id) => {
    const { file } = library.get(id);
    const [t, all] = await Promise.all([exif.read(file), exif.readRaw(file, { readArgs: ['-G1', '-a'] })]);
    const str = (v) => (v == null ? null : String(v));
    return {
      lens: str(t.LensModel ?? t.LensID ?? t.Lens), exposure: str(t.ExposureTime), aperture: str(t.FNumber),
      iso: str(t.ISO), focal: str(t.FocalLength), focal35: str(t.FocalLengthIn35mmFormat), flash: str(t.Flash),
      latitude: Number.isFinite(t.GPSLatitude) ? t.GPSLatitude : null,
      longitude: Number.isFinite(t.GPSLongitude) ? t.GPSLongitude : null,
      altitude: str(t.GPSAltitude), software: str(t.Software),
      codec: str(t.CompressorName || t.CompressorID || t.VideoCodecID), fps: Number(t.VideoFrameRate) || null,
      tags: Object.entries(all)
        .filter(([k]) => !['SourceFile', 'errors', 'warnings'].includes(k) && !k.startsWith('ExifTool:'))
        .map(([k, v]) => {
          const cut = k.indexOf(':');
          return { group: cut < 0 ? 'Other' : k.slice(0, cut), name: k.slice(cut + 1), value: typeof v === 'object' ? JSON.stringify(v) : String(v) };
        }),
    };
  });

  const convert = async (photo) => {
    const out = convertedPath(photo);
    if (fs.existsSync(out)) return;
    const clip = clipOf(photo);
    await video.convert(clip.file, out, clip.duration, (fraction) => {
      if (!win.isDestroyed()) win.webContents.send('convert-progress', { id: photo.id, fraction });
    });
    pruneFullCache(fullDir);
  };
  ipcMain.handle('is-converted', (_e, id) => fs.existsSync(convertedPath(library.get(id))));
  ipcMain.handle('convert', (_e, id) => convert(library.get(id)));
  // Get the next video ready while this one is being watched. Best effort only.
  ipcMain.handle('convert-ahead', async (_e, id) => {
    try {
      const photo = library.get(id);
      if ((await video.probe(photo.file)).playable || video.conversion) return;
      await convert(photo);
    } catch { /* it will be tried again, and reported, when opened */ }
  });
  ipcMain.handle('cancel-convert', (_e, keepId) => {
    const keep = keepId && library.photos.get(keepId);
    video.cancel(keep && kindOf(keep.file) === 'video' ? convertedPath(keep) : undefined);
  });

  async function dropCached(p) {
    const cached = [path.join(thumbDir, `${p.id}-${p.key}`), path.join(fullDir, `${p.id}-${p.key}`)];
    if (p.live || kindOf(p.file) === 'video') cached.push(convertedPath(p));
    for (const file of cached) await fsp.rm(file, { force: true }).catch(() => {});
  }

  ipcMain.handle('mark', (_e, changes) => library.setMarks(changes));
  ipcMain.handle('undo', () => exclusive(() => library.undo(moveAll, stopped)));

  // ---- finding similar photos ----
  const send = (channel, data) => { if (!win.isDestroyed()) win.webContents.send(channel, data); };
  // Few at a time, so browsing and video playback stay responsive.
  async function inBackground(list, alive, work) {
    let next = 0;
    const lane = async () => { while (next < list.length && alive()) await work(list[next++]); };
    await Promise.all([lane(), lane()]);
    return alive();
  }

  ipcMain.handle('find-similar', async () => {
    const scan = library.scanId;
    const views = [...library.photos.values()].map((p) => library.view(p));
    const todo = candidates(views).filter((v) => !v.hash);
    let batch = [];
    let last = Date.now();
    const flush = () => { if (batch.length) send('hashes', batch); batch = []; last = Date.now(); };
    await inBackground(todo, () => scan === library.scanId && !win.isDestroyed(), async ({ id }) => {
      try {
        const photo = library.get(id);
        const hash = await pool.run({ task: 'fingerprint', source: await rendered(photo, 'thumb') });
        if (!library.photos.has(id)) return;
        library.setHash(photo, hash);
        batch.push({ id, hash });
        if (Date.now() - last > 1500) flush();
      } catch { /* damaged photos are simply not grouped */ }
    });
    flush();
  });

  ipcMain.handle('trash', (_e, ids) => {
    const photos = [...new Set(ids)].map((id) => library.get(id));
    return exclusive(() => trashPhotos(library, photos, { trashItem: (file) => shell.trashItem(file), stopped, onMoved: dropCached }));
  });

  // Choosing the folder is the confirmation. Nothing is ever overwritten.
  // The last folder is remembered separately for copying and for moving.
  async function toFolder(ids, verb, setting, work) {
    const photos = [...new Set(ids)].map((id) => library.get(id));
    const what = photos.length === 1 ? path.basename(photos[0].file) : `${photos.length} items`;
    const choice = await dialog.showOpenDialog(win, {
      title: `${verb} ${what} to…`, buttonLabel: `${verb} here`, properties: ['openDirectory', 'createDirectory'],
      defaultPath: [settings[setting], settings.folder].find((f) => f && fs.existsSync(f)),
    });
    if (choice.canceled) return null;
    const [folder] = choice.filePaths;
    settings[setting] = folder;
    writeJson(settingsFile, settings);
    return exclusive(() => work(library, photos, folder, {
      stopped, onMoved: dropCached, onProgress: (progress) => send('file-progress', progress),
    }));
  }
  ipcMain.handle('copy', (_e, ids) => toFolder(ids, 'Copy', 'copyFolder', copyPhotos));
  ipcMain.handle('move', (_e, ids) => toFolder(ids, 'Move', 'moveFolder', movePhotos));

  ipcMain.handle('reveal', (_e, id) => shell.showItemInFolder(library.get(id).file));

  app.on('window-all-closed', async () => {
    library.saveAnalysis();
    pool.close();
    video.close();
    await exif.end().catch(() => {});
    app.quit();
  });

  await win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// In a packaged app the program must be outside the archive to be run.
function ffmpegPath() {
  return (require('ffmpeg-static') || 'ffmpeg').replace('app.asar', 'app.asar.unpacked');
}

// Full-size copies and converted videos are large, so only the most recent are kept.
function pruneFullCache(dir) {
  const files = fs.readdirSync(dir).filter((name) => !name.endsWith('.tmp')).map((name) => {
    const stat = fs.statSync(path.join(dir, name));
    return { file: path.join(dir, name), time: stat.mtimeMs, size: stat.size };
  }).sort((a, b) => b.time - a.time);
  let total = 0;
  files.forEach(({ file, size }, i) => {
    total += size;
    if (i > 0 && total > FULL_CACHE_BYTES) fs.rmSync(file, { force: true });
  });
}
