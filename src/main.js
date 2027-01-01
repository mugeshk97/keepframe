'use strict';
const { app, BrowserWindow, dialog, ipcMain, protocol, session, shell, Menu } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const { ExifTool } = require('exiftool-vendored');
const { Library, idOf } = require('./library');
const { Pool } = require('./pool');
const { kindOf, mimeOf } = require('./formats');
const { moveAll } = require('./move');
const { copyPhotos, movePhotos, trashPhotos, savePicks } = require('./batch');
const { prune } = require('./cache');
const { Renders } = require('./renders');
const { candidates } = require('./similar');
const { Embedder, FaceFinder } = require('./embedder');
const { Looks } = require('./looks');
const { Notes } = require('./notes');
const { People, nameOf } = require('./people');
const { dataFolder } = require('./datadir');
const { Events, isConnected, coverName } = require('./events');
const { serveFile } = require('./serve');
const { VideoTool } = require('./video');
const { readJson, writeJson } = require('./store');

const { version, homepage } = require('../package.json');

const FULL_CACHE_BYTES = 3e9;
const THUMB_CACHE_BYTES = 2e9; // some 70,000 photos

protocol.registerSchemesAsPrivileged([
  { scheme: 'photo', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// Before anything reads it. A folder given with --user-data-dir is left as it is.
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', dataFolder(app.getPath('appData')));

if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start);

async function start() {
  const data = app.getPath('userData');
  const settingsFile = path.join(data, 'settings.json');
  const events = new Events(readJson(settingsFile, {}), (settings) => writeJson(settingsFile, settings));
  const thumbDir = path.join(data, 'photo-cache', 'thumb');
  const fullDir = path.join(data, 'photo-cache', 'full');
  const coverDir = path.join(data, 'covers');
  const lookDir = path.join(data, 'looks');
  const faceDir = path.join(data, 'faces');
  const peopleDir = path.join(data, 'people');
  for (const dir of [thumbDir, fullDir, coverDir, lookDir, faceDir, peopleDir]) fs.mkdirSync(dir, { recursive: true });
  for (const dir of [thumbDir, fullDir]) {
    // Left behind if the app closed while a picture was being written.
    for (const name of fs.readdirSync(dir)) if (/\.(tmp|jpg)$/.test(name)) fs.rmSync(path.join(dir, name), { force: true });
  }
  // Full-size copies and converted videos are large, so only the latest are kept.
  // Thumbnails are small, and those of events in use must not be made over and over.
  const limitCache = () => Promise.all([prune(fullDir, FULL_CACHE_BYTES), prune(thumbDir, THUMB_CACHE_BYTES, 86400)])
    .catch((err) => console.error(`The cache could not be tidied: ${err.message}`));

  const cores = os.availableParallelism();
  const exif = new ExifTool({ maxProcs: Math.max(2, Math.min(6, cores - 1)) });
  const pool = new Pool(Math.max(2, Math.min(6, cores - 1)));
  const embedder = new Embedder();
  const faceFinder = new FaceFinder();
  const video = new VideoTool('ffmpeg'); // the one installed on this computer
  // Nothing in this app needs the internet, so web requests are refused outright.
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_details, done) => done({ cancel: true }));
  const library = new Library(data, (file) => exif.read(file));

  // A folder given on the command line is added to the events and opened.
  const isFolder = (p) => fs.existsSync(p) && fs.statSync(p).isDirectory();
  const arg = process.argv.slice(1)
    .filter((a) => !a.startsWith('-')).map((a) => path.resolve(a))
    .find((a) => a !== app.getAppPath() && isFolder(a));
  if (arg) events.open(events.add(arg).folder);

  // ---- images ----
  const renders = new Renders(renderPhoto, (photo, size) => path.join(size === 'thumb' ? thumbDir : fullDir, `${photo.id}-${photo.key}`));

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
      if (size === 'cover') {
        if (!events.list.some((e) => coverName(e.folder) === id)) return new Response(null, { status: 404 });
        return new Response(await fsp.readFile(path.join(coverDir, id)), { headers: { 'content-type': 'image/webp', 'cache-control': 'no-store' } });
      }
      if (size === 'face') return new Response(await fsp.readFile(await portraitOf(id)), { headers: { 'content-type': 'image/webp', 'cache-control': 'max-age=31536000, immutable' } });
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
      const file = direct ? photo.file : await renders.get(photo, size);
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
    backgroundColor: '#161719', title: 'Keepframe', show: false,
    icon: path.join(__dirname, 'renderer', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.once('ready-to-show', () => win.show());
  // Without a menu, making everything larger or smaller needs its own keys.
  win.webContents.on('before-input-event', (e, { type, key, control, meta, alt, isAutoRepeat }) => {
    if (type === 'keyDown' && key === 'F11') {
      e.preventDefault();
      if (!isAutoRepeat) win.setFullScreen(!win.isFullScreen());
      return;
    }
    if (type !== 'keyDown' || !(control || meta) || alt) return;
    const { zoomFactor: now } = win.webContents;
    const next = key === '+' || key === '=' ? now * 1.1 : key === '-' ? now / 1.1 : key === '0' ? 1 : null;
    if (next === null) return;
    e.preventDefault();
    win.webContents.zoomFactor = Math.min(2, Math.max(0.7, next));
  });
  // The desktop can change this too, so the page follows the window and not the key.
  for (const [event, full] of [['enter-full-screen', true], ['leave-full-screen', false]]) win.on(event, () => win.webContents.send('full-screen', full));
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
  const eventList = async () => ({
    current: events.current?.folder ?? null,
    list: await Promise.all(events.list.map(async (e) => ({
      folder: e.folder, name: e.name, people: Boolean(e.people), left: e.left, total: e.total, first: e.first, last: e.last, opened: e.opened,
      cover: e.cover ? `${coverName(e.folder)}?v=${e.cover}` : null, connected: await isConnected(e.folder),
    }))),
  });
  // Only a finished scan can be counted, and only for the event it belongs to.
  let scanned = false;
  function noteProgress() {
    const event = events.current;
    if (!scanned || !event || library.root !== event.folder) return;
    const now = library.progress();
    if (now.left === event.left && now.total === event.total) return;
    try { events.set(event.folder, now); } catch (err) { console.error(`Progress was not saved: ${err.message}`); }
  }
  /** Keep a small picture of the open event for the home page, also for when its drive is away. */
  async function updateCover() {
    const event = events.current;
    if (!scanned || !event || library.root !== event.folder) return;
    for (const photo of library.covers()) {
      const cover = `${photo.id}-${photo.key}`;
      if (event.cover === cover) return;
      try {
        await fsp.copyFile(await renders.get(photo, 'thumb'), path.join(coverDir, coverName(event.folder)));
        if (events.list.includes(event)) events.set(event.folder, { cover });
        return;
      } catch { /* damaged or gone: try the next */ }
    }
  }
  const counted = async (work) => { try { return await work(); } finally { noteProgress(); } };
  function openEvent(folder) {
    if (folder === events.current?.folder) return;
    events.open(folder);
    closePeople();
    scanned = false;
    library.history = [];
  }

  // A folder given on the command line is shown at once, instead of the home page.
  ipcMain.handle('events', async () => { await updateCover(); return { ...await eventList(), direct: Boolean(arg) }; });
  ipcMain.handle('add-event', async () => {
    refuseWhileWorking();
    const near = events.current && path.dirname(events.current.folder);
    const result = await dialog.showOpenDialog(win, {
      title: 'Add event folders', buttonLabel: 'Add', properties: ['openDirectory', 'multiSelections'],
      defaultPath: near && fs.existsSync(near) ? near : app.getPath('pictures'),
    });
    if (result.canceled || !result.filePaths.length) return null;
    const [first] = result.filePaths.map((f) => events.add(f));
    openEvent(first.folder);
    events.set(first.folder, { opened: Date.now() });
    return eventList();
  });
  ipcMain.handle('open-event', (_e, folder) => { refuseWhileWorking(); openEvent(folder); events.set(folder, { opened: Date.now() }); return eventList(); });
  // The folder was moved or renamed: find it again and bring its marks along.
  ipcMain.handle('locate-event', async (_e, folder) => {
    refuseWhileWorking();
    const event = events.get(folder);
    let near = path.dirname(folder);
    while (!fs.existsSync(near) && near !== path.dirname(near)) near = path.dirname(near);
    const choice = await dialog.showOpenDialog(win, {
      title: `Where is “${event.name}” now?`, buttonLabel: 'Use this folder', properties: ['openDirectory'], defaultPath: near,
    });
    if (choice.canceled || !choice.filePaths.length) return null;
    const to = path.resolve(choice.filePaths[0]);
    return exclusive(async () => {
      events.checkFree(folder, to);
      const { known, moves } = to === folder ? { known: 0, moves: [] } : await library.findMoved(folder, to, (progress) => send('file-progress', progress));
      if (known && !moves.length) throw new Error(`none of this event's photos are in “${path.basename(to) || to}”. Choose the event's own folder, not the one around it`);
      if (moves.length < known) {
        const { response } = await dialog.showMessageBox(win, {
          type: 'question', buttons: ['Cancel', 'Use this folder'], defaultId: 0, cancelId: 0, noLink: true,
          message: `Only ${moves.length.toLocaleString()} of ${known.toLocaleString()} files were found`,
          detail: `The others are not in “${path.basename(to) || to}”, or they were changed. Their marks will not come along. If this is only a copy of some of the photos, cancel and choose the folder that has them all.`,
        });
        if (response !== 1) return null;
      }
      library.carry(moves);
      if (to !== folder) {
        const [old, now] = [folder, to].map((f) => path.join(coverDir, coverName(f)));
        try { fs.renameSync(old, now); } catch { /* it had none */ }
        fs.rmSync(path.join(lookDir, coverName(folder)), { force: true }); // made again for the new paths
        carryPeople(folder, to, moves);
        fs.rmSync(path.join(faceDir, coverName(folder)), { force: true });
      }
      events.relocate(folder, to);
      library.dropMoved(moves);
      library.close();
      scanned = false;
      events.open(to);
      events.set(to, { opened: Date.now() });
      return { ...await eventList(), found: moves.length, known };
    });
  });
  ipcMain.handle('rename-event', (_e, folder, name) => { events.rename(folder, name); return eventList(); });
  ipcMain.handle('remove-event', (_e, folder) => {
    refuseWhileWorking();
    if (folder === events.current?.folder) { scanned = false; library.history = []; }
    events.remove(folder);
    if (people?.dir === path.join(peopleDir, coverName(folder))) closePeople(true);
    for (const dir of [coverDir, lookDir, faceDir, peopleDir]) fs.rmSync(path.join(dir, coverName(folder)), { recursive: true, force: true });
    return eventList();
  });

  ipcMain.handle('scan', async (_e, token) => {
    const event = events.current;
    if (!event) return null;
    refuseWhileWorking();
    scanned = false;
    if (!(await isConnected(event.folder))) throw new Error('It may be on a drive that is not connected, or it was moved or renamed. Connect the drive, then choose Rescan. If it was moved, choose Locate folder.');
    if (event !== events.current) return null; // another event was opened meanwhile
    renders.retry();
    const result = await library.scan(event.folder, (batch) => {
      if (!win.isDestroyed()) win.webContents.send('batch', { token, ...batch });
    });
    if (result && event === events.current) { scanned = true; noteProgress(); events.set(event.folder, library.span()); limitCache(); }
    return result;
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
    await limitCache();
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

  ipcMain.handle('mark', (_e, changes) => counted(() => library.setMarks(changes)));
  ipcMain.handle('undo', () => counted(() => exclusive(() => library.undo(moveAll, stopped))));

  // ---- finding similar photos ----
  const send = (channel, data) => { if (!win.isDestroyed()) win.webContents.send(channel, data); };
  // Few at a time, so browsing and video playback stay responsive.
  async function inBackground(list, alive, work) {
    let next = 0;
    const lane = async () => { while (next < list.length && alive()) await work(list[next++]); };
    await Promise.all([lane(), lane()]);
    return alive();
  }

  /**
   * Learn what every photo looks like, the ones taken close together first. Saved looks
   * are sent at once, the others as they are made.
   */
  let looks = null;
  const saveLooks = () => {
    // Only for the event they belong to, and only once all of its photos are known.
    if (!looks || !scanned || looks.file !== path.join(lookDir, coverName(library.root))) return;
    const names = new Set([...library.photos.values()].map((p) => `${p.id}-${p.key}`));
    try { looks.save(names); } catch (err) { console.error(`What photos look like was not saved: ${err.message}`); }
  };
  async function findLooks(alive) {
    const file = path.join(lookDir, coverName(library.root));
    if (looks?.file !== file) looks = new Looks(file);
    const open = looks;
    const views = [...library.photos.values()].map((p) => library.view(p)).filter((v) => !v.video);
    const soon = new Set(candidates(views));
    const nameOf = (v) => `${v.id}-${v.key}`;
    const ready = views.filter((v) => open.get(nameOf(v)));
    const todo = views.filter((v) => !open.get(nameOf(v))).sort((a, b) => soon.has(b) - soon.has(a) || b.time - a.time);
    let left = todo.length;
    let batch = ready.map((v) => ({ id: v.id, look: open.get(nameOf(v)) }));
    let last = Date.now();
    let saved = last;
    const flush = () => { send('looks', { ids: batch.map((b) => b.id), looks: new Uint8Array(Buffer.concat(batch.map((b) => b.look))), left, off: embedder.broken }); batch = []; last = Date.now(); };
    flush();
    await inBackground(todo, () => alive() && !embedder.broken, async (v) => {
      try {
        const look = await embedder.look(await renders.get(library.get(v.id), 'thumb'));
        if (!alive() || !library.photos.has(v.id)) return;
        open.set(nameOf(v), look);
        batch.push({ id: v.id, look });
      } catch { /* a damaged photo is simply not compared */ } finally { left--; }
      if (alive() && Date.now() - last > 1500) flush();
      if (alive() && Date.now() - saved > 30000) { saveLooks(); saved = Date.now(); }
    });
    if (!alive()) return;
    flush();
    saveLooks();
  }

  // ---- faces ----
  // Only for the photos the window asks for: this takes about a second each.
  const FACES = 'faces/1'; // change it when other models or measures are used
  let faces = null;
  let soon = [], later = [], rest = [], looking = false; // rest: everything else, when people are looked for
  const saveFaces = () => {
    if (!faces || !scanned || faces.file !== path.join(faceDir, coverName(library.root))) return;
    try { faces.save(new Set([...library.photos.values()].map((p) => `${p.id}-${p.key}`))); } catch (err) { console.error(`The faces found were not saved: ${err.message}`); }
  };
  /** Hand a full-size picture to `use`. HEIC and RAW have to be developed first, which is only kept when asked. */
  async function withPicture(photo, keep, use) {
    if (['native', 'converted'].includes(kindOf(photo.file))) return use(photo.file);
    if (keep || fs.existsSync(renders.pathOf(photo, 'full'))) return use(await renders.get(photo, 'full'));
    const file = path.join(faceDir, 'picture.tmp'); // one at a time
    try {
      await renderPhoto(photo, 'full', file);
      return await use(file);
    } finally { await fsp.rm(file, { force: true }); }
  }
  async function lookForFaces() {
    if (looking) return;
    looking = true;
    let saved = Date.now();
    while ((soon.length || later.length || rest.length) && !win.isDestroyed()) {
      const waited = soon.length > 0; // for someone, so the photo will be shown as well
      const unasked = !waited && !later.length;
      const { id, key, notes } = soon.shift() ?? later.shift() ?? rest.shift();
      const photo = library.photos.get(id);
      // Another event was opened, or the file has changed.
      if (!photo || photo.key !== key || notes !== faces) continue;
      const name = `${id}-${key}`;
      let found = notes.get(name);
      const open = people, who = Boolean(open && !open.has(photo));
      if (!found || who) {
        try {
          const all = await withPicture(photo, waited, (file) => faceFinder.find(file, who));
          if (who) open.add(photo, all.map((f) => f.print));
          found = all.map(({ print, ...face }) => face);
          notes.set(name, found);
        } catch { found ??= []; if (who && !faceFinder.broken) open.failed.add(name); } // a damaged photo simply has none
      }
      if (faceFinder.broken) { soon = []; later = []; rest = []; }
      if (who && open === people) peopleFound();
      if (!unasked && notes === faces && !win.isDestroyed()) send('faces', { list: [{ id, faces: found }], off: faceFinder.broken });
      if (Date.now() - saved > 30000) { saveFaces(); if (scanned) people?.savePrints([...library.photos.values()]); saved = Date.now(); }
    }
    saveFaces();
    if (scanned) people?.savePrints([...library.photos.values()]);
    looking = false;
  }
  function openFaces() {
    const file = path.join(faceDir, coverName(library.root));
    if (faces?.file !== file) faces = new Notes(file, FACES);
  }
  /** @param now whether someone is waiting for these. The others are done after them. */
  ipcMain.handle('find-faces', (_e, ids, now) => {
    if (!library.root) return;
    if (faceFinder.broken) { send('faces', { list: [], off: true }); return; }
    openFaces();
    const photos = ids.map((id) => library.photos.get(id)).filter(Boolean);
    const known = photos.filter((p) => faces.get(`${p.id}-${p.key}`));
    if (known.length) send('faces', { list: known.map((p) => ({ id: p.id, faces: faces.get(`${p.id}-${p.key}`) })), off: false });
    const list = photos.filter((p) => !known.includes(p)).map((p) => ({ id: p.id, key: p.key, notes: faces }));
    if (now) soon = list; else later = list;
    lookForFaces();
  });

  // ---- people ----
  // Only in events where the user has turned this on. `people` belongs to the open event.
  let people = null;
  let grouping = false, groupAgain = null, groupedAt = 0, groupTook = 0, told = 0;
  const stills = () => [...library.photos.values()].filter((p) => kindOf(p.file) !== 'video');
  function closePeople(forget = false) {
    clearTimeout(groupAgain);
    groupAgain = null;
    rest = [];
    if (forget) people?.forget();
    people = null;
  }
  const progress = () => { const all = stills(); return { folder: library.root, total: all.length, done: all.filter((p) => people.has(p)).length, off: faceFinder.broken }; };
  function sendPeople() {
    if (!people) return;
    send('people', { ...progress(), ...people.list(stills(), (p) => faces.get(nameOf(p))) });
    told = Date.now();
  }
  function peopleFound() {
    if (Date.now() - told > 1000) { send('people', progress()); told = Date.now(); }
    groupPeople(!rest.length);
  }
  /** Sort the faces into people again. It takes longer the more there are, so not after every photo. */
  async function groupPeople(now = false) {
    const pause = now ? 0 : groupedAt + Math.max(4000, 10 * groupTook) - Date.now();
    if (grouping || pause > 0) { // finish with the latest in any case
      if (now || !groupAgain) { clearTimeout(groupAgain); groupAgain = setTimeout(() => { groupAgain = null; groupPeople(); }, Math.max(pause, 300)); groupAgain.unref(); }
      return;
    }
    const open = people;
    if (!open || !scanned) return; // it is asked for again after the scan
    grouping = true;
    const { version } = open, start = Date.now();
    try {
      const list = open.faces(stills());
      const groups = list.length ? await pool.run({ task: 'people', faces: list.map(({ key, ...face }) => face) }) : [];
      if (open !== people || !scanned) return;
      if (version === open.version) { open.settle(list, groups); sendPeople(); } else groupedAt = 0; // the user said something meanwhile
    } catch (err) { if (!win.isDestroyed()) console.error(`People could not be told apart: ${err.message}`); } finally {
      grouping = false;
      groupTook = Date.now() - start;
      if (open === people && version === open.version) groupedAt = Date.now(); else groupPeople(true);
    }
  }
  /** Look for people in the open event. @param start turn it on for this event, which only the user does */
  ipcMain.handle('find-people', (_e, start) => {
    const event = events.current;
    if (!event || library.root !== event.folder || !scanned) return;
    if (start && !event.people) events.set(event.folder, { people: true });
    if (!event.people) return;
    openFaces();
    const dir = path.join(peopleDir, coverName(library.root));
    if (people?.dir !== dir) { closePeople(); people = new People(dir); groupedAt = 0; }
    rest = stills().filter((p) => !people.has(p)).sort((a, b) => b.time - a.time).map((p) => ({ id: p.id, key: p.key, notes: faces }));
    if (faceFinder.broken) rest = [];
    sendPeople(); // as it was the last time
    groupPeople(!rest.length);
    lookForFaces();
  });
  ipcMain.handle('forget-people', () => {
    const event = events.current;
    if (!event) return;
    closePeople(true);
    fs.rmSync(path.join(peopleDir, coverName(event.folder)), { recursive: true, force: true });
    events.set(event.folder, { people: false });
  });
  /** Something the user says about people. It shows at once, and can help to recognize more of them. */
  const say = (channel, work) => ipcMain.handle(channel, (_e, ...args) => {
    if (!people) throw new Error('People are not looked for in this event');
    const result = work(...args);
    sendPeople();
    groupPeople(true);
    return result;
  });
  say('name-person', (id, name) => people.rename(id, name));
  say('join-people', (from, into) => people.join(from, into));
  say('not-person', (id, photos) => people.remove(id, photos.map((p) => library.get(p))));
  say('undo-people', () => people.undo());

  /** A small picture of a person's face, made when it is first shown. */
  const portraits = new Map();
  async function portraitOf(id) {
    const { cover, photo, face } = people.covers.get(id);
    const out = path.join(people.dir, 'pictures', `${cover.replace('/', '-')}.webp`);
    if (fs.existsSync(out)) return out;
    if (!portraits.has(out)) {
      const source = ['native', 'converted'].includes(kindOf(photo.file)) ? photo.file : await renders.get(photo, 'full');
      portraits.set(out, pool.run({ task: 'portrait', source, box: face, out }, true).finally(() => portraits.delete(out)));
    }
    await portraits.get(out);
    return out;
  }
  /** The names given to people come along when an event's folder was moved. */
  function carryPeople(folder, to, moves) {
    const [old, now] = [folder, to].map((f) => path.join(peopleDir, coverName(f)));
    closePeople();
    if (!fs.existsSync(old)) return;
    try {
      fs.rmSync(now, { recursive: true, force: true });
      fs.renameSync(old, now);
      const names = new Map(moves.map((m) => [`${idOf(m.from)}-${m.was}`, `${idOf(m.to)}-${m.key}`]));
      const moved = new People(now);
      moved.follow(names);
      moved.prints.save(new Set(names.values()));
      const kept = new Notes(path.join(faceDir, coverName(folder)), FACES);
      kept.rename(names);
      kept.file = path.join(faceDir, coverName(to));
      kept.save(new Set(names.values()));
      for (const name of fs.readdirSync(path.join(now, 'pictures'))) fs.rmSync(path.join(now, 'pictures', name)); // named after the old paths
    } catch (err) { console.error(`The people of this event did not come along: ${err.message}`); }
  }

  let comparison = 0; // asking again replaces one that is still running
  ipcMain.handle('find-similar', async () => {
    const scan = library.scanId;
    if (!library.root) return;
    const mine = ++comparison;
    const alive = () => mine === comparison && scan === library.scanId && !win.isDestroyed();
    const views = [...library.photos.values()].map((p) => library.view(p));
    const todo = candidates(views).filter((v) => !v.hash);
    let batch = [];
    let last = Date.now();
    const flush = () => { if (batch.length) send('hashes', batch); batch = []; last = Date.now(); };
    await inBackground(todo, alive, async ({ id }) => {
      try {
        const photo = library.get(id);
        const hash = await pool.run({ task: 'fingerprint', source: await renders.get(photo, 'thumb') });
        if (!library.photos.has(id)) return;
        library.setHash(photo, hash);
        batch.push({ id, hash });
        if (Date.now() - last > 1500) flush();
      } catch { /* damaged photos are simply not grouped */ }
    });
    flush();
    if (alive()) await findLooks(alive);
  });

  ipcMain.handle('trash', (_e, ids) => {
    const photos = [...new Set(ids)].map((id) => library.get(id));
    return counted(() => exclusive(() => trashPhotos(library, photos, { trashItem: (file) => shell.trashItem(file), stopped, onMoved: dropCached })));
  });

  // Choosing the folder is the confirmation. Nothing is ever overwritten.
  // Each event remembers its last folder, separately for copying and for moving.
  async function toFolder(ids, verb, setting, work) {
    const photos = [...new Set(ids)].map((id) => library.get(id));
    const event = events.current;
    const what = photos.length === 1 ? path.basename(photos[0].file) : `${photos.length} items`;
    const choice = await dialog.showOpenDialog(win, {
      title: `${verb} ${what} to…`, buttonLabel: `${verb} here`, properties: ['openDirectory', 'createDirectory'],
      defaultPath: [event[setting], event.folder].find((f) => f && fs.existsSync(f)),
    });
    if (choice.canceled) return null;
    const [folder] = choice.filePaths;
    events.set(event.folder, { [setting]: folder });
    return counted(() => exclusive(() => work(library, photos, folder, {
      stopped, onMoved: dropCached, onProgress: (progress) => send('file-progress', progress),
    })));
  }
  ipcMain.handle('copy', (_e, ids) => toFolder(ids, 'Copy', 'copyFolder', copyPhotos));
  ipcMain.handle('move', (_e, ids) => toFolder(ids, 'Move', 'moveFolder', movePhotos));

  // Writes .xmp files beside the photos of the open event, only when asked to.
  ipcMain.handle('save-picks', () => exclusive(() => savePicks(library, [...library.photos.values()], {
    read: (file) => exif.readRaw(file, { readArgs: ['-G1', '-n'] }),
    write: (file, tags) => exif.write(file, tags, { writeArgs: ['-overwrite_original', '-n'] }),
    stopped, onProgress: (progress) => send('file-progress', progress),
  })));

  ipcMain.handle('set-full-screen', (_e, full) => win.setFullScreen(Boolean(full)));
  ipcMain.handle('version', () => version);
  // The addresses are fixed here, so the window can never choose what is opened.
  ipcMain.handle('open-project', () => shell.openExternal(homepage));
  ipcMain.handle('open-notices', async () => {
    const problem = await shell.openPath(path.join(app.getAppPath(), 'THIRD-PARTY-NOTICES.md'));
    if (problem) throw new Error(problem);
  });

  ipcMain.handle('reveal', (_e, id) => shell.showItemInFolder(library.get(id).file));

  app.on('window-all-closed', async () => {
    saveLooks();
    saveFaces();
    try { if (scanned) people?.savePrints([...library.photos.values()]); } catch (err) { console.error(err.message); }
    try { library.saveAnalysis(); library.saveIndexIfChanged(); } catch (err) { console.error(err.message); }
    pool.close();
    embedder.close();
    faceFinder.close();
    video.close();
    await exif.end().catch(() => {});
    app.quit();
  });

  await win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}
