'use strict';
// Side-by-side comparison. Uses the helpers defined in app.js.
const PANES = 4;
const compare = { list: [], out: new Set(), active: null, zoom: 1, actual: false, u: 0.5, v: 0.5, all: false, then: null, panes: new Map(), face: null, waiting: false };
const comparing = () => !$('compare').hidden;
/** Photos still in the running, of which the first four are on screen. */
const contenders = () => compare.list.filter((p) => !compare.out.has(p.id));

/** @param all whether keeping the best also rejects the other favorites */
function openCompare(photos, all = false) {
  const list = photos.filter((p) => !p.video);
  if (list.length < 2) { toast('Choose at least two photos to compare'); return; }
  // Leave out photos already rejected, unless that would leave nothing to compare.
  const open = list.filter((p) => !p.rejected);
  Object.assign(compare, {
    list, out: new Set(open.length >= 2 ? list.filter((p) => p.rejected).map((p) => p.id) : []),
    zoom: 1, actual: false, u: 0.5, v: 0.5, active: null, all, then: null, face: null, waiting: false,
  });
  stopVideo();
  $('compare').hidden = false;
  $('app').inert = $('viewer').inert = true;
  renderCompare();
}

function closeCompare() {
  $('compare').hidden = true;
  $('panes').replaceChildren();
  compare.panes.clear();
  $('viewer').inert = false;
  if (viewing()) { show(); $('close').focus({ focusVisible: false }); } else { $('app').inert = false; refreshGrid(); }
}

// ---------- faces ----------
// One person at a time, close up in every pane. `compare.face` holds the photo whose people
// are gone through, the one being shown, and how far the user has zoomed or moved from there.
const shapeOfPhoto = (p) => (p.width && p.height ? p.height / p.width : 1);
const shownNow = () => contenders().slice(0, PANES);

/** The face to show of a photo: the one that fits, or the one the user has chosen instead. */
function faceIn(p) {
  const { from, list, at, chosen } = compare.face;
  const key = `${p.id} ${at}`;
  if (chosen.has(key)) return chosen.get(key);
  if (p === from) return list[at];
  if (!p.faces) return null;
  // Where people are looked for, by who it is. Else by how they stand together.
  const who = from.people?.[from.faces.indexOf(list[at])];
  const there = who ? p.people?.indexOf(who) ?? -1 : -1;
  if (there >= 0 && p.faces[there]) return p.faces[there];
  p.match ??= new Map(); // by the photo it was compared with
  if (!p.match.has(from)) p.match.set(from, facing.match(list, p.faces, shapeOfPhoto(from), shapeOfPhoto(p)));
  const found = p.match.get(from)[at];
  const is = found && p.people?.[p.faces.indexOf(found)];
  return who && is ? null : found; // it is known to be someone else
}
/** The name of the person shown, if it has one. */
function faceName() {
  const { from, list, at } = compare.face;
  const name = personOf(from.people?.[from.faces.indexOf(list[at])])?.name;
  return name ? `${name}. ` : '';
}
/** Show the faces, or say why not. */
function openFaces() {
  const shown = shownNow();
  const from = shown.toSorted((a, b) => facing.people(b.faces).length - facing.people(a.faces).length)[0];
  const list = facing.people(from.faces);
  compare.waiting = false;
  if (state.facesOff) toast('Finding faces does not work on this computer');
  else if (shown.some((p) => !p.faces)) { compare.waiting = true; wantFaces(shown, true); renderCompare(); } // it opens when they are there
  else if (!list.length) toast(`No faces were found in ${shown.length === 1 ? 'this photo' : 'these photos'}`);
  else { compare.face = { from, list, at: 0, zoom: 1, x: 0, y: 0, chosen: new Map() }; renderCompare(); }
}
function closeFaces() { compare.face = null; compare.waiting = false; renderCompare(); }
/** The next or previous person. After the last comes the whole photo again. */
function stepFace(by) {
  const { face } = compare;
  if (compare.waiting) { closeFaces(); return; }
  if (!face) { openFaces(); return; }
  if (!face.list[face.at + by]) { closeFaces(); return; }
  Object.assign(face, { at: face.at + by, zoom: 1, x: 0, y: 0 });
  renderCompare();
}
/** When the wrong person is shown in one photo: take the next face there. */
function otherFace(p) {
  const all = facing.people(p.faces);
  compare.face.chosen.set(`${p.id} ${compare.face.at}`, all[(all.indexOf(faceIn(p)) + 1) % all.length]);
  renderCompare();
}
function facesArrived() {
  if (compare.waiting && (state.facesOff || shownNow().every((p) => p.faces))) openFaces(); else renderCompare();
}

function renderCompare() {
  const left = contenders();
  const shown = left.slice(0, PANES);
  if (!compare.waiting) wantFaces(shown, true);
  const faces = compare.face && shown.map(faceIn);
  const sharp = faces ? facing.sharper(faces) : new Set();
  if (!shown.some((p) => p.id === compare.active)) compare.active = shown[Math.min(compare.at || 0, shown.length - 1)]?.id ?? null;
  compare.at = shown.findIndex((p) => p.id === compare.active);
  const wanted = new Set(shown.map((p) => p.id));
  for (const [id, pane] of compare.panes) if (!wanted.has(id)) { pane.remove(); compare.panes.delete(id); }
  shown.forEach((p, i) => {
    let pane = compare.panes.get(p.id);
    if (!pane) { pane = paneFor(p); compare.panes.set(p.id, pane); }
    if ($('panes').children[i] !== pane) $('panes').insertBefore(pane, $('panes').children[i] || null);
    pane.classList.toggle('active', p.id === compare.active);
    pane.querySelector('.name').textContent = `${i + 1}   ${p.name}`;
    pane.querySelector('.tags').replaceChildren(...[
      p.favorite && el('span', 'tag fav', 'Favorite'), p.rejected && el('span', 'tag', 'Rejected'),
      sharp.has(i) && el('span', 'tag good', sharp.size > 1 ? 'Sharper face' : 'Sharpest face'),
      faces ? faces[i] && facing.shut(faces[i]) && shutTag('Eyes may be closed') : shutText(p) && shutTag(shutText(p)),
    ].filter(Boolean));
    pane.querySelector('.other').hidden = !faces || facing.people(p.faces).length < (faces[i] ? 2 : 1);
    const lost = pane.querySelector('.lost');
    lost.hidden = !faces || Boolean(faces[i]);
    lost.textContent = p.faces ? (p.faces.length ? 'Not clear who this is here. Choose Other face.' : 'No faces were found here') : 'Looking for faces…';
  });
  $('panes').dataset.count = shown.length;
  const people = compare.face?.list.length;
  $('c-title').textContent = compare.waiting ? 'Looking for faces…' : people ? `${faceName()}Person ${compare.face.at + 1} of ${people}, from left to right`
    : left.length > PANES ? `Comparing 4 of ${left.length}. Reject one to bring in the next.`
    : left.length === 1 ? 'One photo left' : `Comparing ${left.length} photos`;
  $('c-actual').setAttribute('aria-pressed', compare.actual && !compare.face);
  $('c-faces').setAttribute('aria-pressed', Boolean(compare.face || compare.waiting));
  $('c-prev').hidden = $('c-next').hidden = !(people > 1);
  $('c-prev').disabled = compare.face?.at === 0;
  $('c-next').disabled = compare.face?.at === people - 1;
  placePanes();
}
function shutTag(text) { const t = el('span', 'tag', text); t.prepend(icon('shut')); return t; }

function paneFor(p) {
  const pane = el('div', 'pane');
  const img = el('img');
  img.alt = p.name;
  img.draggable = false;
  img.onload = placePanes;
  img.src = url(p, 'thumb');
  const full = new Image();
  full.onload = () => { img.src = full.src; };
  const note = el('p', 'note', NO_FULL);
  note.hidden = true;
  full.onerror = () => { note.hidden = false; };
  img.onerror = () => { note.textContent = 'This photo could not be displayed.'; };
  full.src = url(p, 'full');
  const foot = el('div', 'foot');
  const act = (label, title, fn) => {
    const b = el('button', 'text', label);
    b.title = title;
    b.onclick = () => { compare.active = p.id; fn(p); };
    return b;
  };
  const other = act('Other face', 'Show another face of this photo', otherFace);
  other.classList.add('other');
  const lost = el('p', 'note lost');
  foot.append(el('span', 'name'), el('span', 'tags'), other, act('Reject', 'Reject (X)', compareReject), act('Keep best', compare.all ? 'Favorite this, reject the others, favorites too (B)' : 'Favorite this, reject the others (B)', compareBest));
  const view = el('div', 'view');
  view.append(img, note, lost);
  view.addEventListener('wheel', (e) => { e.preventDefault(); zoomPanes(view, e, zoomNow() * Math.exp(-e.deltaY / 400)); }, { passive: false });
  view.ondblclick = (e) => actualPanes(view, e);
  view.onpointerdown = (e) => {
    setActive(p.id);
    view.setPointerCapture(e.pointerId);
    view.onpointermove = (m) => {
      const s = shapeOf(view);
      if (!s) return;
      if (compare.face) { compare.face.x -= m.movementX / FACE_PX(view); compare.face.y -= m.movementY / FACE_PX(view); placePanes(); return; }
      compare.u -= m.movementX / (s.w * s.zoom);
      compare.v -= m.movementY / (s.h * s.zoom);
      limitCenter(s);
      placePanes();
    };
  };
  view.onpointerup = view.onpointercancel = () => { view.onpointermove = null; };
  pane.append(view, foot);
  return pane;
}
function setActive(id) { compare.active = id; renderCompare(); }

// Zoom and position are kept as a point on the picture, so photos of different
// shapes and sizes stay on the same detail.
function shapeOf(view) {
  const img = view.firstChild;
  const p = compare.list.find((x) => compare.panes.get(x.id)?.firstChild === view);
  if (!img.naturalWidth || !p) return null;
  const fit = Math.min(view.clientWidth / img.naturalWidth, view.clientHeight / img.naturalHeight);
  const pixels = Math.max(img.naturalWidth, p.width); // real size even while the thumbnail is up
  const actual = Math.max(1, pixels / img.naturalWidth / fit / devicePixelRatio);
  return { w: img.naturalWidth * fit, h: img.naturalHeight * fit, W: view.clientWidth, H: view.clientHeight, zoom: compare.actual ? actual : compare.zoom };
}
function limitCenter({ w, h, W, H, zoom }) {
  const mx = Math.max(0, (1 - W / (w * zoom)) / 2), my = Math.max(0, (1 - H / (h * zoom)) / 2);
  compare.u = Math.max(0.5 - mx, Math.min(0.5 + mx, compare.u));
  compare.v = Math.max(0.5 - my, Math.min(0.5 + my, compare.v));
}
/** How large a face is shown: half of the pane, and as large in every photo. */
const FACE_PX = (view) => Math.min(view.clientWidth, view.clientHeight) * 0.5 * compare.face.zoom;
function placeFace(view, s, f) {
  const px = FACE_PX(view);
  const zoom = px / Math.max(f.w * s.w, f.h * s.h);
  const x = (0.5 - f.x - f.w / 2) * s.w * zoom - compare.face.x * px, y = (0.5 - f.y - f.h / 2) * s.h * zoom - compare.face.y * px;
  view.firstChild.style.transform = `translate(${x}px,${y}px) scale(${zoom})`;
}
function placePanes() {
  for (const pane of compare.panes.values()) {
    const view = pane.firstChild;
    const s = shapeOf(view);
    if (!s) continue;
    if (compare.face) {
      const p = compare.list.find((x) => compare.panes.get(x.id) === pane);
      const f = faceIn(p);
      if (f) placeFace(view, s, f); else view.firstChild.style.transform = '';
      continue;
    }
    const mx = Math.max(0, (s.w * s.zoom - s.W) / 2), my = Math.max(0, (s.h * s.zoom - s.H) / 2);
    const x = Math.max(-mx, Math.min(mx, (0.5 - compare.u) * s.w * s.zoom));
    const y = Math.max(-my, Math.min(my, (0.5 - compare.v) * s.h * s.zoom));
    view.firstChild.style.transform = `translate(${x}px,${y}px) scale(${s.zoom})`;
  }
}
/** Zoom every pane, keeping the point under the mouse in place. */
function zoomPanes(view, e, zoom, actual = false) {
  if (compare.face && !actual) { Object.assign(compare.face, { zoom: Math.max(0.2, Math.min(8, zoom)) }, zoom === 1 && { x: 0, y: 0 }); placePanes(); return; }
  const before = shapeOf(view);
  if (!before) return;
  const r = view.getBoundingClientRect();
  const cx = e ? e.clientX - r.left - r.width / 2 : 0, cy = e ? e.clientY - r.top - r.height / 2 : 0;
  const u = compare.u + cx / (before.w * before.zoom), v = compare.v + cy / (before.h * before.zoom);
  compare.zoom = Math.max(1, Math.min(40, actual ? 1 : compare.actual ? before.zoom * (zoom / compare.zoom) : zoom));
  compare.actual = actual;
  const after = shapeOf(view);
  compare.u = u - cx / (after.w * after.zoom);
  compare.v = v - cy / (after.h * after.zoom);
  limitCenter(after);
  $('c-actual').setAttribute('aria-pressed', compare.actual);
  placePanes();
}
const zoomNow = () => compare.face?.zoom ?? compare.zoom;
function actualPanes(view = compare.panes.get(compare.active)?.firstChild, e = null) {
  if (compare.face) { // stay on this person
    const f = faceIn(activePhoto());
    Object.assign(compare, { face: null, zoom: 1, actual: true }, f && { u: f.x + f.w / 2, v: f.y + f.h / 2 });
    renderCompare();
    return;
  }
  if (view) zoomPanes(view, e, 1, !compare.actual && compare.zoom === 1);
}

const activePhoto = () => compare.list.find((p) => p.id === compare.active);
async function compareReject(p) {
  if (contenders().length < 2) { toast('This is the last photo left. Press B to keep it.'); return; }
  if (await setMark([p], 'rejected')) { compare.out.add(p.id); renderCompare(); }
}
/** Keep one and reject the rest, but never photos that were only thought to be alike and not seen yet. */
async function compareBest(p) {
  const unseen = contenders().length - PANES;
  if (unseen > 0 && (compare.all || compare.list.some((q) => q.group?.loose))) {
    toast(`${plural(unseen, 'photo')} of this set ${unseen === 1 ? 'has' : 'have'} not been shown yet. Press X to reject one and bring in the next.`);
    return;
  }
  const { then } = compare;
  if (!(await keepBest(p, compare.list, compare.all))) return;
  closeCompare();
  then?.();
}

function compareKey(key, shift) {
  const shown = contenders().slice(0, PANES);
  const go = (by) => setActive(shown[(compare.at + by + shown.length) % shown.length].id);
  const p = activePhoto();
  const actions = {
    Escape: () => { if (compare.face || compare.waiting) closeFaces(); else closeCompare(); }, e: () => stepFace(shift ? -1 : 1), c: closeCompare, ArrowLeft: () => go(-1), ArrowRight: () => go(1), z: () => actualPanes(),
    x: () => compareReject(p), b: () => compareBest(p), p: () => setMark([p], 'favorite'), f: () => toggleMark([p], 'favorite'), u: () => setMark([p], null),
    '+': () => zoomPanes(compare.panes.get(p.id).firstChild, null, zoomNow() * 1.4), '-': () => zoomPanes(compare.panes.get(p.id).firstChild, null, zoomNow() / 1.4),
    0: () => zoomPanes(compare.panes.get(p.id).firstChild, null, 1),
  };
  actions['='] = actions['+'];
  shown.forEach((q, i) => { actions[i + 1] = () => setActive(q.id); });
  return actions[key];
}
$('c-close').onclick = closeCompare;
$('c-actual').onclick = () => actualPanes();
$('c-faces').onclick = () => { if (compare.face || compare.waiting) closeFaces(); else openFaces(); };
$('c-prev').onclick = () => stepFace(-1);
$('c-next').onclick = () => stepFace(1);
new ResizeObserver(() => { if (comparing()) placePanes(); }).observe($('panes'));
