'use strict';
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const icon = (name) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true'); // the button or label says it in words
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
};

// Photo times are wall-clock values stored as UTC, so always format them in UTC.
const fmt = (options) => { const f = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', ...options }); return (t) => f.format(t); };
const fmtDay = fmt({ weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtMonth = fmt({ month: 'long' });
const fmtFull = fmt({ dateStyle: 'full', timeStyle: 'medium' });
const fmtSize = (b) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} KB`);
const dayKey = (t) => new Date(t).toISOString().slice(0, 10);
const plural = (n, word = 'photo') => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
/** "3 photos", "2 videos" or, for a mix, "5 items". */
function countOf(list) {
  const videos = list.reduce((n, p) => n + (p.video ? 1 : 0), 0);
  return plural(list.length, videos === 0 ? 'photo' : videos === list.length ? 'video' : 'item');
}
const fmtLength = (s) => { const t = Math.round(s); const m = Math.floor(t / 60) % 60; const h = Math.floor(t / 3600);
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(t % 60).padStart(2, '0')}`; };
const url = (p, size) => `photo://media/${size}/${p.id}?v=${p.key}`;

const state = { folder: null, events: [], photos: new Map(), shown: [], view: 'all', selection: new Set(), anchor: null, busy: false, sort: 'new', scanning: null, groups: [], skipped: 0, error: null, token: 0, selected: 0,
  sets: [], fine: new Set(), like: null, looksLeft: 0, looksOff: false, facesOff: false,
  people: { list: [], total: 0, done: 0, off: false }, saidLast: false };

// ---------- timeline grid ----------
const HEAD = 48, GAP = 4;
let layout = { items: [], cols: 1, cell: 180 };
const nodes = new Map();

const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
const SORTS = {
  new: (a, b) => b.time - a.time || byName(a, b),
  old: (a, b) => a.time - b.time || byName(a, b),
  camera: (a, b) => (a.camera === '') - (b.camera === '') || a.camera.localeCompare(b.camera) || b.time - a.time,
  size: (a, b) => b.size - a.size || byName(a, b),
  name: byName,
};
const VIEWS = {
  all: () => true,
  videos: (p) => p.video,
  similar: (p) => Boolean(p.group),
  undecided: (p) => !p.favorite && !p.rejected,
  favorites: (p) => p.favorite,
  rejected: (p) => p.rejected,
  check: (p) => Boolean(p.set),
  like: (p) => p.near !== undefined,
  people: () => false, // it lists people instead
};
// Groups keep their own order, or they would fall apart.
const ORDER = { similar: byGroup, check: (a, b) => a.set.at - b.set.at || a.set.photos.indexOf(a) - b.set.photos.indexOf(b), like: (a, b) => a.near - b.near };
const isTimeline = () => !['check', 'like', 'people'].includes(state.view) && ( state.view === 'similar' || state.sort === 'new' || state.sort === 'old');

const NO_FILTER = { text: '', from: '', to: '', camera: null, person: null };
let filter = { ...NO_FILTER };
/** Change part of the filter and show the result from the top. */
function setFilter(change) {
  filter = { ...filter, ...change };
  $('scroll').scrollTop = 0;
  refresh();
}
function clearFilter() {
  filter = { ...NO_FILTER };
  for (const id of ['f-text', 'f-from', 'f-to']) $(id).value = '';
}
const filtering = () => filters.matcher(filter) !== null;

/** List the cameras in this folder. An option's value is '' for any camera, or '=' and the name. */
function renderFilters() {
  const names = new Set([...state.photos.values()].map((p) => p.camera));
  if (filter.camera !== null) names.add(filter.camera); // stays chosen during a rescan
  const sorted = [...names].sort((a, b) => (a === '') - (b === '') || a.localeCompare(b));
  const box = $('f-camera');
  const key = sorted.join('\n');
  if (box.dataset.names !== key || !box.options.length) {
    box.dataset.names = key;
    box.replaceChildren(new Option('Any camera', ''), ...sorted.map((n) => new Option(n || 'Unknown camera', `=${n}`)));
  }
  box.value = filter.camera === null ? '' : `=${filter.camera}`;
  for (const [id, on] of [['f-text', filter.text.trim()], ['f-from', filter.from], ['f-to', filter.to], ['f-camera', filter.camera !== null]]) $(id).classList.toggle('on', Boolean(on));
  $('filters').hidden = !state.folder || state.view === 'people';
  renderPersonFilter();
  $('f-clear').hidden = !filters.matcher({ ...filter, person: null }); // a person has a button to leave them
}

function refresh() {
  const keep = state.shown[state.selected]?.id;
  const match = filters.matcher(filter);
  regroup();
  const all = [...state.photos.values()].filter(match || (() => true)); // the counts follow the filter too
  renderFilters();
  renderEvents();
  state.shown = all.filter(VIEWS[state.view]).sort(ORDER[state.view] || SORTS[state.sort]);
  const at = state.shown.findIndex((p) => p.id === keep);
  state.selected = at >= 0 ? at : Math.min(state.selected, Math.max(0, state.shown.length - 1));
  // Only photos on show can be selected, so bulk actions never touch hidden ones.
  if (state.selection.size) {
    const shown = new Set(state.shown.map((p) => p.id));
    for (const id of state.selection) if (!shown.has(id)) state.selection.delete(id);
  }
  for (const b of document.querySelectorAll('[data-view]')) {
    b.lastElementChild.textContent = b.dataset.view === 'people' ? (peopleOn() ? shownPeople().length.toLocaleString() : '') : all.filter(VIEWS[b.dataset.view]).length.toLocaleString();
    setCurrent(b, b.dataset.view === state.view);
  }
  relayout();
  renderMonths();
  renderStatus();
  renderPeople();
}

function byGroup(a, b) {
  if (a.group === b.group) return a.group.indexOf(a) - b.group.indexOf(b);
  const x = a.group[0], y = b.group[0];
  return (state.sort === 'old' ? x.time - y.time : y.time - x.time) || x.id.localeCompare(y.id);
}

function regroup() {
  const all = [...state.photos.values()];
  for (const p of all) p.group = null;
  state.groups = similar.groupSimilar(all);
  for (const group of state.groups) for (const p of group) p.group = group;
  for (const p of all) p.set = p.near = undefined;
  state.sets = similar.checkPicks(all, state.groups).filter((s) => !state.fine.has(setKey(s)));
  state.sets.forEach((set, at) => { set.at = at; for (const p of set.photos) p.set = set; });
  if (state.view !== 'like') return;
  const like = state.photos.get(state.like.id);
  if (like?.look) similar.findLike(like, all).forEach((p, i) => { p.near = i; });
  else state.view = state.like.from; // it is no longer in this event
}
/** A set the user is content with stays away until one of its photos changes. */
const setKey = (s) => `${s.kind} ${s.photos.map((p) => p.id).sort().join(' ')}`;

function groupOf(p) {
  if (state.view === 'similar') return { key: p.group[0].id, label: fmtFull(p.group[0].time) };
  if (state.view === 'like') return { key: '', label: `Like ${state.photos.get(state.like.id).name}, closest first` };
  if (state.view === 'check') {
    const { kind, at, photos } = p.set;
    return { key: at, set: p.set, label: `${kind === 'same' ? 'Favorites that look alike' : 'Nothing kept'}, ${fmtShort(photos[0].time)}` };
  }
  if (isTimeline()) return { key: dayKey(p.time), label: fmtDay(p.time) };
  if (state.sort === 'camera') return { key: p.camera, label: p.camera || 'Unknown camera' };
  return { key: '', label: state.sort === 'size' ? 'Largest first' : 'By name' };
}

/** Mark the one shown among the buttons of a list. */
function setCurrent(b, on) { if (on) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }
$('loading').append(...Array.from({ length: 60 }, () => el('i')));

function relayout() {
  const width = $('scroll').clientWidth - 32;
  const cols = Math.max(2, Math.round(width / 190));
  const cell = Math.floor((width - GAP * (cols - 1)) / cols);
  const items = [];
  let y = 0;
  for (let i = 0; i < state.shown.length;) {
    const g = groupOf(state.shown[i]);
    let end = i;
    while (end < state.shown.length && groupOf(state.shown[end]).key === g.key) end++;
    items.push({ y, h: HEAD, label: g.label, set: g.set, count: end - i, start: i });
    y += HEAD;
    for (; i < end; i += cols) {
      items.push({ y, h: cell + GAP, start: i, count: Math.min(cols, end - i) });
      y += cell + GAP;
    }
    i = end;
  }
  layout = { items, cols, cell };
  $('grid').style.height = `${y + 24}px`;
  // Photo cells are kept and moved, so thumbnails and focus survive a re-layout.
  for (const [key, n] of nodes) if (n.className === 'head') { n.remove(); nodes.delete(key); }
  draw();
}

// Index of the last item starting at or above y.
function itemAt(y) {
  let lo = 0, hi = layout.items.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (layout.items[mid].y <= y) lo = mid; else hi = mid - 1;
  }
  return lo;
}

// Only items near the viewport exist in the page, so huge libraries stay fast.
let holdDraw = false;
function draw() {
  if (holdDraw) return;
  const { scrollTop, clientHeight } = $('scroll');
  const wanted = new Set();
  const top = scrollTop - 500, bottom = scrollTop + clientHeight + 500;
  for (let i = layout.items.length ? itemAt(Math.max(0, top)) : 0; i < layout.items.length && layout.items[i].y < bottom; i++) {
    const item = layout.items[i];
    if (item.label !== undefined) {
      const key = `h${item.start}`;
      wanted.add(key);
      if (!nodes.has(key)) {
        const h = el('div', 'head');
        h.append(el('h2', '', item.label));
        const pick = el('button', '', 'Select');
        pick.setAttribute('aria-label', `Select ${item.label}`);
        pick.onclick = () => toggleGroup(item);
        if (state.view === 'similar' || item.set) {
          const go = el('button', '', 'Compare');
          // Choosing one of several favorites has to be able to drop the others.
          go.onclick = () => openCompare(state.shown.slice(item.start, item.start + item.count), Boolean(item.set));
          h.append(el('span', '', countOf(state.shown.slice(item.start, item.start + item.count))), go);
          if (item.set) {
            const fine = el('button', '', 'Fine as it is');
            fine.title = 'Take this off the list. Nothing is changed.';
            fine.onclick = () => { state.fine.add(setKey(item.set)); refreshGrid(); };
            h.append(fine);
          }
          h.append(pick);
        } else h.append(el('span', '', countOf(state.shown.slice(item.start, item.start + item.count))), pick);
        h.style.top = `${item.y}px`;
        add(key, h);
      }
      continue;
    }
    for (let c = 0; c < item.count; c++) {
      const p = state.shown[item.start + c];
      wanted.add(p.id);
      if (!nodes.has(p.id)) add(p.id, cellFor(p));
      placeCell(nodes.get(p.id), p, item.start + c, c, item.y);
    }
  }
  for (const [key, n] of nodes) if (!wanted.has(key)) { n.remove(); nodes.delete(key); }
  markMonth(scrollTop);
}
function add(key, node) { nodes.set(key, node); $('grid').append(node); }

function placeCell(b, p, index, col, y) {
  const s = layout.cell;
  b.index = index;
  b.style.cssText = `left:${col * (s + GAP)}px;top:${y}px;width:${s}px;height:${s}px`;
  b.tabIndex = index === state.selected ? 0 : -1;
  b.classList.toggle('selected', state.selection.has(p.id));
  b.classList.toggle('rejected', p.rejected);
  const count = p.group && state.view !== 'similar' ? p.group.length : 0;
  const shut = shutText(p);
  b.setAttribute('aria-label', [p.name, fmtDay(p.time), p.video && `video ${fmtLength(p.duration)}`, p.live && 'Live', p.raw && 'RAW', count && `${count} similar photos`, shut,
    p.favorite && 'favorite', p.rejected && 'rejected', state.selection.has(p.id) && 'selected'].filter(Boolean).join(', '));
  if (b.dataset.tags !== `${count} ${shut}`) {
    b.dataset.tags = `${count} ${shut}`;
    b.querySelector('.tags')?.remove();
    const box = el('span', 'tags');
    for (const [name, text, title] of [shut && ['shut', '', shut], count && ['stack', count, `${count} similar photos`]].filter(Boolean)) {
      const t = el('span', 'tag', text);
      t.prepend(icon(name));
      t.title = title;
      box.append(t);
    }
    if (box.children.length) { box.prepend(' '); b.append(box); } // or it would be one word with the badge
  }
  const mark = p.favorite ? 'heart' : p.rejected ? 'reject' : '';
  if (b.dataset.mark !== mark) {
    b.dataset.mark = mark;
    b.querySelector('.mark')?.remove();
    if (mark) { const m = icon(mark); m.classList.add('mark', ...(p.rejected ? ['rejected'] : [])); b.append(m); }
  }
}

function cellFor(p) {
  const b = el('button', 'cell');
  b.title = p.name;
  const img = el('img');
  img.alt = '';
  img.onerror = () => {
    const box = el('div', 'broken');
    box.append(el('b', '', p.ext), el('span', '', p.name));
    img.replaceWith(box);
  };
  img.src = url(p, 'thumb');
  const check = el('span', 'check');
  check.append(icon('check'));
  b.append(img, check);
  if (p.video || p.live || p.raw) {
    const badge = el('span', p.video ? 'badge film' : 'badge');
    if (p.video) badge.append(icon('play'), fmtLength(p.duration));
    if (p.live) badge.append(icon('live'), 'Live');
    if (p.raw) badge.append(p.live ? ' + RAW' : 'RAW');
    b.append(badge);
  }
  b.onfocus = () => {
    nodes.get(state.shown[state.selected]?.id)?.setAttribute('tabindex', -1);
    state.selected = b.index;
    b.tabIndex = 0;
  };
  b.onclick = (e) => {
    if (e.shiftKey) selectRange(b.index);
    else if (e.ctrlKey || e.metaKey || state.selection.size || e.target.closest('.check')) toggleSelected(b.index);
    else openViewer(b.index);
  };
  return b;
}

function select(index) {
  if (!state.shown.length) return;
  state.selected = Math.max(0, Math.min(state.shown.length - 1, index));
  const row = layout.items.find((i) => i.label === undefined && state.selected >= i.start && state.selected < i.start + i.count);
  const s = $('scroll');
  if (row.y - HEAD < s.scrollTop) s.scrollTop = row.y - HEAD;
  else if (row.y + row.h > s.scrollTop + s.clientHeight) s.scrollTop = row.y + row.h - s.clientHeight + 12;
  draw();
  nodes.get(state.shown[state.selected].id)?.focus({ preventScroll: true });
}

// ---------- selection ----------
function selectionChanged() {
  $('grid').classList.toggle('selecting', state.selection.size > 0);
  draw();
  renderStatus();
}
function toggleSelected(index) {
  const { id } = state.shown[index];
  if (!state.selection.delete(id)) state.selection.add(id);
  state.anchor = id;
  selectionChanged();
}
function selectRange(index) {
  let from = state.shown.findIndex((p) => p.id === state.anchor);
  if (from < 0) { from = state.selected; state.anchor = state.shown[from].id; }
  for (let i = Math.min(from, index); i <= Math.max(from, index); i++) state.selection.add(state.shown[i].id);
  selectionChanged();
}
function toggleGroup({ start, count }) {
  const ids = state.shown.slice(start, start + count).map((p) => p.id);
  const all = ids.every((id) => state.selection.has(id));
  for (const id of ids) if (all) state.selection.delete(id); else state.selection.add(id);
  selectionChanged();
}
function selectAll() { for (const p of state.shown) state.selection.add(p.id); selectionChanged(); }
function clearSelection() { state.selection.clear(); state.anchor = null; selectionChanged(); }
const selectedPhotos = () => state.shown.filter((p) => state.selection.has(p.id));
/** Show everything in this event that looks like one photo. */
function findLike(p) {
  if (!p.look) {
    toast(p.video ? 'This works for photos only' : state.looksOff ? 'Finding photos by their look does not work on this computer' : state.looksLeft || state.scanning ? 'This photo has not been compared yet. Try again in a moment.' : 'This photo could not be compared');
    return;
  }
  if (viewing()) closeViewer();
  state.like = { id: p.id, from: state.view === 'like' ? state.like.from : state.view };
  setView('like');
  if (state.shown.length) select(0);
}
/** Return from there to the view it was opened from, and to the photo. */
function leaveLike() {
  const { id, from } = state.like;
  setView(from);
  const at = state.shown.findIndex((p) => p.id === id);
  if (state.shown.length) select(Math.max(0, at));
}
function setView(view) {
  if (view === 'people') clearFilter(); // it lists everyone
  state.view = view;
  state.selection.clear();
  $('scroll').scrollTop = 0;
  refresh();
}

// ---------- month list ----------
function renderMonths() {
  const box = $('months');
  box.replaceChildren();
  if (!isTimeline()) return;
  let year, month, button;
  state.shown.forEach((p, i) => {
    const m = dayKey(p.time).slice(0, 7);
    if (m !== month) {
      month = m;
      if (m.slice(0, 4) !== year) { year = m.slice(0, 4); box.append(el('h2', '', year)); }
      button = el('button', 'side', fmtMonth(p.time));
      button.dataset.month = m;
      button.append(el('span', '', '0'));
      button.onclick = () => { $('scroll').scrollTop = layout.items.find((it) => it.label !== undefined && it.start === i).y; };
      box.append(button);
    }
    button.lastChild.textContent = Number(button.lastChild.textContent) + 1;
  });
  markMonth($('scroll').scrollTop);
}
function markMonth(scrollTop) {
  if (!isTimeline() || !layout.items.length) return;
  const m = dayKey(state.shown[layout.items[itemAt(scrollTop + 1)].start].time).slice(0, 7);
  for (const b of $('months').querySelectorAll('.side')) setCurrent(b, b.dataset.month === m);
}

// ---------- status, scanning ----------
function renderStatus() {
  const s = state.scanning;
  let text = countOf(state.shown);
  if (s) text = s.total ? `Reading ${s.done.toLocaleString()} of ${s.total.toLocaleString()}…` : 'Looking for photos…';
  else if (state.skipped) text += ` (${state.skipped} files or folders could not be read)`;
  if (!s && filtering()) text = `${countOf(state.shown)} found`;
  if (!s && state.view === 'like') text = state.shown.length > 1 ? `${countOf(state.shown.slice(1))} like this one` : 'Nothing else here looks like this one';
  if (!s && state.looksLeft && ['like', 'similar', 'check'].includes(state.view)) text += `. Still comparing ${plural(state.looksLeft)}…`;
  if (!s && state.view === 'people') text = peopleStatus();
  $('sort-box').hidden = state.view === 'people';
  $('like-back').hidden = state.view !== 'like' && filter.person === null;
  $('status').textContent = state.folder ? text : '';
  $('rescan').hidden = !state.folder;
  $('save-picks').hidden = !state.photos.size || Boolean(s);
  const n = state.selection.size;
  $('grid').classList.toggle('selecting', n > 0);
  $('selection').hidden = n === 0;
  $('toolbar').hidden = n > 0;
  $('select-all').hidden = state.shown.length === 0;
  $('selected-count').textContent = `${n.toLocaleString()} selected`;
  $('s-all').hidden = n === state.shown.length;
  if (n) {
    const picked = selectedPhotos();
    $('s-not').hidden = filter.person === null;
    $('s-not').textContent = `Not ${callPerson(personOf(filter.person), 'this person')}`;
    $('s-like').hidden = n !== 1 || picked[0]?.video;
    $('s-compare').hidden = picked.filter((p) => !p.video).length < 2;
    $('s-fav').textContent = picked.every((p) => p.favorite) ? 'Remove favorite' : 'Favorite';
    $('s-reject').textContent = picked.every((p) => p.rejected) ? 'Remove reject' : 'Reject';
  }

  // Counting up is for the eye only: read aloud, it would never stop.
  $('status').setAttribute('aria-live', s || state.looksLeft ? 'off' : 'polite');
  $('scroll').setAttribute('aria-busy', Boolean(s));
  $('loading').hidden = !s || state.shown.length > 0;

  const empty = $('empty');
  empty.hidden = state.shown.length > 0 || Boolean(s) || (state.view === 'people' && !state.error && state.photos.size > 0);
  const [title, body, button] = !state.folder
    ? ['Add your first event', 'Choose the folder of an event. You can add as many as you like, from anywhere on this computer. Subfolders are included.', true]
    : state.error ? ['This event could not be opened', state.error, true]
      : state.photos.size && filtering() ? ['Nothing found', `No ${{ all: 'photos or videos', undecided: 'undecided photos', similar: 'similar photos', check: 'photos to check', like: 'photos like this one' }[state.view] || (state.view === 'videos' ? 'videos' : `${state.view} in this folder`)} match these filters.`, true]
      : state.photos.size && state.view !== 'all' ? {
        videos: ['No videos', 'This folder and its subfolders contain only photos.', false],
        similar: ['No similar photos', 'Photos of the same scene taken within a minute of each other appear here.', false],
        undecided: ['Every photo is decided', 'Review the ones you rejected, then move them to the trash.', false],
        favorites: ['No favorites yet', 'Open a photo and press P to keep it and move on. You can then copy your favorites to a folder.', false],
        check: [...state.photos.values()].some((p) => p.favorite || p.rejected)
          ? ['Nothing to check', 'No favorites look alike, and something was kept of every group of similar shots that is decided.', false]
          : ['No picks yet', 'Once you have marked photos, favorites that look alike and groups where nothing was kept appear here.', false],
        like: ['Nothing found', 'The photo is no longer in this event.', false],
        people: ['', '', false], // has a page of its own
        rejected: ['No rejected photos', 'Open a photo and press X to reject it and move on.', false],
      }[state.view]
        : ['No photos or videos in this folder', 'Neither this folder nor its subfolders contain supported files.', false];
  $('welcome').toggleAttribute('hidden', Boolean(state.folder));
  empty.querySelector('h1').textContent = title;
  empty.querySelector('p').textContent = body;
  const act = empty.querySelector('button');
  act.hidden = !button;
  act.dataset.act = state.folder && state.error ? 'locate' : state.photos.size && filtering() ? 'clear' : 'choose';
  act.textContent = { locate: 'Locate folder…', clear: 'Clear filters', choose: 'Add folder' }[act.dataset.act];
}

/** True, with a message, while files are being moved or copied: rescanning then would show a half-done state. */
function waitForFiles() {
  if (state.busy) toast('Wait until the files have been moved or copied');
  return state.busy;
}

async function scan() {
  if (waitForFiles()) return;
  const token = ++state.token;
  lastRefresh = 0;
  for (const n of nodes.values()) n.remove(); // files may have changed on disk
  nodes.clear();
  state.photos = new Map();
  state.selection.clear();
  state.error = null;
  state.skipped = 0;
  state.looksLeft = 0;
  state.scanning = state.folder ? { done: 0, total: 0 } : null;
  refresh();
  if (!state.folder) return; // the last event was removed
  try {
    const result = await api.scan(token);
    if (token !== state.token || !result) return;
    state.skipped = result.skipped;
  } catch (err) {
    if (token !== state.token) return;
    state.error = message(err);
  }
  state.scanning = null;
  refreshInPlace();
  checkConnected();
  // Groups fill in as photos are compared. Once they are known, their faces are looked for.
  api.findSimilar().then(() => {
    if (token !== state.token) return;
    regroup();
    wantFaces([...state.groups].sort((a, b) => b[0].time - a[0].time).flat(), false);
  }).catch(() => {});
  if (peopleOn() && !state.error) api.findPeople().catch(() => {});
}
api.onBatch(({ token, photos, done, total }) => {
  if (token !== state.token) return;
  for (const p of photos) state.photos.set(p.id, p);
  // The last batch can arrive after the scan's own reply; it must not reopen the scan.
  if (state.scanning) state.scanning = { done, total };
  // Fill the first screens quickly, then re-sort only now and then.
  if (!state.scanning || state.shown.length < 100 || Date.now() - lastRefresh > 3000) refreshInPlace();
  else renderStatus();
});

// Refresh without moving the photos being looked at when others are inserted above them.
let lastRefresh = 0;
function refreshInPlace() {
  lastRefresh = Date.now();
  const s = $('scroll');
  const rowOf = (i) => layout.items.find((it) => it.label === undefined && i >= it.start && i < it.start + it.count);
  const top = s.scrollTop > 0 && layout.items.length ? layout.items[itemAt(s.scrollTop)] : null;
  const anchor = top && state.shown[top.start];
  const offset = anchor && rowOf(top.start).y - s.scrollTop;
  holdDraw = true; // drawing before the scroll is restored would discard the visible cells
  try { refresh(); } finally { holdDraw = false; }
  const at = anchor ? state.shown.indexOf(anchor) : -1;
  if (at >= 0) s.scrollTop = rowOf(at).y - offset;
  draw();
}

// Fingerprints arrive in batches after a scan; similar photos are grouped as they do.
let hashTimer = null;
api.onHashes((list) => {
  for (const { id, hash } of list) { const p = state.photos.get(id); if (p) p.hash = hash; }
  regroupSoon();
});
api.onLooks(({ ids, looks, left, off }) => { // `looks` holds those of all ids, one after the other
  const size = looks.length / ids.length;
  ids.forEach((id, i) => { const p = state.photos.get(id); if (p) p.look = similar.unpackLook(looks.subarray(i * size, (i + 1) * size)); });
  state.looksLeft = off ? 0 : left;
  state.looksOff = off;
  regroupSoon();
});
/** Have faces looked for in these photos. @param now they are on screen, so before any others */
function wantFaces(photos, now) {
  const ids = photos.filter((p) => !p.video && !p.faces).map((p) => p.id);
  if (ids.length && !state.facesOff) api.findFaces(ids, now).catch(() => {});
}
api.onFaces(({ list, off }) => {
  state.facesOff = off;
  for (const { id, faces } of list) { const p = state.photos.get(id); if (p) p.faces = faces; }
  if (comparing()) { if (off || list.some(({ id }) => compare.panes.has(id))) facesArrived(); }
  else if (viewing()) showShut();
  else if (!atHome()) draw();
});
/** What to say about closed eyes, or nothing. It is a guess, so it never marks a photo by itself. */
function shutText(p) {
  const n = facing.shutCount(p.faces);
  if (!n) return '';
  if (n > 1) return `${n} people may have their eyes closed`;
  return facing.people(p.faces).length > 1 ? 'One person may have their eyes closed' : 'Eyes may be closed';
}
function showShut() {
  const text = shutText(current());
  $('v-shut').hidden = !text;
  $('v-shut').replaceChildren(...(text ? [icon('shut'), text] : []));
}
function regroupSoon() {
  hashTimer ??= setTimeout(() => {
    hashTimer = null;
    if (comparing()) return; // the grid is refreshed when comparing ends
    if (viewing()) { regroup(); showCaption(); } else refreshInPlace();
  }, 700);
}

// ---------- events ----------
/**
 * Take over the list from the main process and, if another event is open now, show it.
 * @param open whether this may leave the home page
 */
function setEvents({ list, current: folder }, open = false) {
  state.events = list;
  if (!list.length || (atHome() && !open)) { // renamed or removed, not opened
    if (state.folder && !list.some((e) => e.folder === state.folder)) { state.folder = null; scan(); }
    renderEvents();
    showHome();
    return;
  }
  hideHome();
  if (folder === state.folder) { renderEvents(); return; }
  state.folder = folder;
  state.people = { list: [], total: 0, done: 0, off: false };
  state.saidLast = false;
  clearFilter();
  $('scroll').scrollTop = 0;
  scan();
}
function renderEvents() {
  const open = state.events.find((e) => e.folder === state.folder);
  if (open && !state.scanning && !state.error) {
    open.total = state.photos.size;
    open.left = [...state.photos.values()].filter(VIEWS.undecided).length;
  }
  const box = $('event-list');
  const old = new Map([...box.children].map((n) => [n.dataset.folder, n]));
  state.events.forEach((e, i) => {
    let row = old.get(e.folder);
    old.delete(e.folder);
    if (!row) {
      row = el('div', 'event');
      row.dataset.folder = e.folder;
      const go = el('button', 'side'), more = el('button', 'more');
      go.append(el('b'), el('span'));
      go.title = e.folder;
      go.onclick = () => openEvent(e.folder);
      more.append(icon('more'));
      more.onclick = () => editEvent(e.folder);
      row.append(go, more);
    }
    if (box.children[i] !== row) box.insertBefore(row, box.children[i] || null);
    const [go, more] = row.children;
    go.firstChild.textContent = e.name;
    go.lastChild.textContent = !e.connected ? 'not connected' : e.total === undefined ? ''
      : e.total === 0 ? 'empty' : e.left === 0 ? 'done' : `${e.left.toLocaleString()} left`;
    go.classList.toggle('off', !e.connected);
    setCurrent(go, e === open);
    more.setAttribute('aria-label', `Edit ${e.name}`);
    more.title = 'Rename, locate or remove';
  });
  for (const n of old.values()) n.remove();
}
/** Run a change to the events, reporting a failure. */
async function changeEvents(work, open) {
  try {
    const result = await work();
    if (result) setEvents(result, open);
    return Boolean(result);
  } catch (err) {
    toast(`That did not work: ${message(err)}`);
    return false;
  }
}
function openEvent(folder) {
  if (folder === state.folder) { hideHome(); return; }
  if (!waitForFiles()) changeEvents(() => api.openEvent(folder), true);
}
async function choose() {
  if (waitForFiles()) return;
  state.busy = true; // the folder window is open
  let result;
  const added = await changeEvents(async () => {
    try { result = await api.addEvent(); } finally { state.busy = false; }
    return result;
  }, true);
  if (added) $('event-list').querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
}
/** Point an event to where its folder is now, and open it there. */
async function locateEvent(folder) {
  if (waitForFiles()) return;
  state.busy = true; // the folder window is open
  fileVerb = 'Looking for files, checked';
  let result;
  await changeEvents(async () => {
    try { result = await api.locateEvent(folder); } finally { state.busy = false; }
    if (result && result.current === state.folder) state.folder = null; // the same path: read it again
    return result;
  }, true);
  if (!result) return;
  const { name } = result.list.find((e) => e.folder === result.current);
  toast(result.found < result.known ? `${name} was found, with ${result.found.toLocaleString()} of its ${result.known.toLocaleString()} files. Their marks came along.`
    : `${name} was found.${result.known ? ' Its marks came along.' : ''}`);
}
function editEvent(folder) {
  const event = state.events.find((e) => e.folder === folder);
  const dialog = $('event-dialog');
  $('event-name').value = event.name;
  $('event-folder').textContent = folder;
  dialog.returnValue = 'cancel';
  dialog.onclose = async () => {
    if (dialog.returnValue === 'save') changeEvents(() => api.renameEvent(folder, $('event-name').value));
    if (dialog.returnValue === 'locate') locateEvent(folder);
    if (dialog.returnValue === 'remove' && !waitForFiles() && await changeEvents(() => api.removeEvent(folder))) {
      toast(`${event.name} was taken off the list. Its photos were not touched.`);
    }
  };
  dialog.showModal();
  $('event-name').select();
}
api.version().then((version) => { $('about-version').textContent = `Version ${version}`; });
$('about-hello').onclick = () => { $('about-dialog').close(); showHello(); };
$('about').onclick = $('home-about').onclick = () => $('about-dialog').showModal();
$('about-project').onclick = () => api.openProject().catch(() => toast('The project page could not be opened'));
$('about-notices').onclick = () => api.openNotices().catch(() => toast('The license file could not be opened'));
// Enter in the name field would otherwise press the first button, which removes.
$('event-name').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('event-dialog').querySelector('[value=save]').click(); } };
// A drive may have been connected or removed while another window was in front.
async function checkConnected() {
  const { list } = await api.events();
  for (const e of state.events) {
    const now = list.find((n) => n.folder === e.folder);
    if (now) Object.assign(e, { connected: now.connected, cover: now.cover, first: now.first, last: now.last });
  }
  renderEvents();
  if (atHome()) renderHome();
}

// ---------- home page and welcome page ----------
// Both lie over the open event, which stays as it was.
const atHome = () => !$('home').hidden || !$('hello').hidden;
function showHome() {
  if (!state.events.length) { $('home').hidden = true; showHello(); return; }
  $('hello').hidden = true;
  $('home').inert = false;
  $('app').inert = true;
  const opening = $('home').hidden;
  $('home').hidden = false;
  renderHome();
  if (opening) $('home').scrollTop = 0;
  if (opening || document.activeElement === document.body) $('cards').querySelector('.go')?.focus();
}
function goHome() { showHome(); checkConnected().catch(() => {}); } // brings covers up to date
function hideHome() {
  if (!atHome()) return;
  $('home').hidden = $('hello').hidden = true;
  $('app').inert = $('home').inert = false;
  if (state.shown.length) select(state.selected);
}

const fmtShort = fmt({ day: 'numeric', month: 'short', year: 'numeric' });
const shortRange = new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const datesOf = (e) => (e.first == null ? '' : dayKey(e.first) === dayKey(e.last) ? fmtShort(e.first) : shortRange.formatRange(e.first, e.last));

function renderHome() {
  const left = state.events.reduce((n, e) => n + (e.left || 0), 0);
  $('home-sum').textContent = `${plural(state.events.length, 'event')}${left ? `, ${left.toLocaleString()} left to decide` : state.events.every((e) => e.left === 0) ? ', all decided' : ''}`;
  const focused = document.activeElement?.closest?.('.card')?.dataset.folder;
  const more = document.activeElement?.matches?.('.card .more');
  // The latest first, as that is most likely the one to go on with.
  const list = [...state.events].sort((a, b) => (b.opened || 0) - (a.opened || 0));
  $('cards').replaceChildren(...list.map(cardFor));
  const [last] = list;
  if (last?.opened && last.connected && last.left) $('cards').firstChild.classList.add('lead');
  const card = focused && [...$('cards').children].find((c) => c.dataset.folder === focused);
  if (card) card.querySelector(more ? '.more' : '.go').focus();
  else if (focused && $('hello').hidden) $('cards').querySelector('.go')?.focus(); // that event was removed
}
function cardFor(e) {
  const card = el('li', e.connected ? 'card' : 'card off');
  card.dataset.folder = e.folder;
  const go = el('button', 'go'), cover = el('span', 'cover'), body = el('span', 'body');
  cover.append(icon('folder'));
  if (e.cover) {
    const img = el('img');
    img.alt = '';
    img.onerror = () => img.remove();
    img.src = `photo://media/cover/${e.cover}`;
    cover.append(img);
  }
  const known = e.total !== undefined;
  const bar = el('span', 'bar'), done = el('i');
  done.style.width = e.total ? `${100 * (e.total - e.left) / e.total}%` : '0';
  bar.append(done);
  body.append(el('b', '', e.name), el('small', '', datesOf(e)), bar, el('span', 'state', !e.connected ? 'Not connected' : !known ? 'Not started'
    : !e.total ? 'No photos' : !e.left ? `Done, ${e.total.toLocaleString()} decided` : `${e.left.toLocaleString()} of ${e.total.toLocaleString()} left`));
  body.append(el('span', 'resume', 'Continue'));
  go.append(cover, body);
  go.title = e.folder;
  go.onclick = () => openEvent(e.folder);
  const edit = el('button', 'more');
  edit.append(icon('more'));
  edit.setAttribute('aria-label', `Edit ${e.name}`);
  edit.title = 'Rename, locate or remove';
  edit.onclick = () => editEvent(e.folder);
  card.append(go, edit);
  return card;
}

/** The first page a new user sees, also reached from the About window. */
function showHello() {
  $('hello').hidden = false;
  $('app').inert = true;
  $('home').inert = true;
  $('hello-back').hidden = !state.events.length;
  $('hello-add').textContent = state.events.length ? 'Add an event' : 'Add your first event';
  startPractice();
  $('hello').scrollTop = 0;
  $('hello-add').focus();
}
function leaveHello() {
  $('hello').hidden = true;
  $('home').inert = false;
  $('app').inert = !$('home').hidden;
  if (!$('home').hidden) $('cards').querySelector('.go')?.focus();
}

// Four pretend photos to practise on: two scenes, each once sharp and once blurred.
const PRACTICE = [
  ['sunset', true, 'The boat moved and this one is blurry. Press X to reject it.'],
  ['sunset', false, 'The same scene, but sharp. Press P to keep it.'],
  ['forest', false, 'Your turn: keep it or reject it?'],
  ['forest', true, 'And this one?'],
];
const practice = { at: 0, kept: 0 };
function startPractice() { practice.at = practice.kept = 0; drawPractice(); }
function drawPractice() {
  const stage = $('try-stage');
  const [scene, blurry, text] = PRACTICE[practice.at] || [];
  stage.querySelector('.result')?.remove();
  for (const svg of stage.children) {
    svg.classList.toggle('on', svg.dataset.scene === scene);
    svg.classList.toggle('blurry', Boolean(blurry));
  }
  if (!scene) {
    const box = el('div', 'result', `${practice.kept} kept, ${PRACTICE.length - practice.kept} rejected`);
    box.prepend(icon('check'));
    stage.append(box);
  }
  $('try-text').textContent = scene ? `${practice.at + 1} of ${PRACTICE.length}. ${text}` : 'That is all there is to it. Now try it with your own photos.';
  $('try-keep').hidden = $('try-reject').hidden = !scene;
  $('try-again').hidden = Boolean(scene);
}
function practise(keep) {
  if (practice.at >= PRACTICE.length) return;
  practice.at++;
  if (keep) practice.kept++;
  drawPractice();
}
window.addEventListener('focus', checkConnected);

const message = (err) => String(err.message || err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000);
}

// ---------- viewer ----------
// The viewer walks its own list, so un-favoriting does not pull the photo away.
const viewer = { list: [], at: 0, scale: 1, x: 0, y: 0, info: true, tags: [], actual: false, u: 0.5, v: 0.5, session: null };
const viewing = () => !$('viewer').hidden;
const current = () => viewer.list[viewer.at];

function openViewer(index) {
  viewer.list = state.shown.slice();
  viewer.at = index;
  $('viewer').hidden = false;
  $('app').inert = true;
  wake();
  show();
  $('close').focus({ focusVisible: false });
}
function closeViewer() {
  const id = current()?.id;
  $('viewer').hidden = true;
  $('app').inert = false;
  stopVideo();
  $('strip').replaceChildren();
  $('low').removeAttribute('src');
  $('full').removeAttribute('src');
  refresh();
  const at = state.shown.findIndex((p) => p.id === id);
  if (state.shown.length) select(at >= 0 ? at : state.selected);
}
function step(by) {
  const to = viewer.at + by;
  if (to < 0 || to >= viewer.list.length) return;
  viewer.at = to;
  show();
}

// ---------- full screen ----------
// Only the photo is left on screen: the bar and the arrows go away until the mouse moves.
const IDLE = 2500;
let fullScreen = false, idleTimer = null;
function wake() {
  clearTimeout(idleTimer);
  $('viewer').classList.remove('idle');
  if (fullScreen) idleTimer = setTimeout(() => $('viewer').classList.add('idle'), IDLE);
}
api.onFullScreen((on) => {
  if (on === fullScreen) return;
  fullScreen = on;
  document.body.classList.toggle('full', on);
  // Details start hidden but can still be opened; afterwards they are as they were before.
  if (on) { viewer.infoBefore = viewer.info; viewer.info = false; } else viewer.info = viewer.infoBefore;
  const label = on ? 'Leave full screen' : 'Full screen';
  $('v-full').setAttribute('aria-label', label);
  $('v-full').title = `${label} (F11)`;
  wake();
  if (viewing()) { loadInfo(current()); drawStrip(); }
});

const NO_FULL = 'Full-size image could not be loaded. This is only a small preview, so it looks less sharp than the photo.';
/** Say so when the photo, or all but its thumbnail, could not be displayed. */
function showFailure() {
  const only = viewer.failed && !$('video').dataset.id;
  $('stage-note').hidden = !only || $('low').hidden;
  $('stage-note').textContent = NO_FULL;
  if (only && $('low').hidden) {
    $('stage-msg').hidden = false;
    $('stage-msg').textContent = 'This file could not be displayed. It may be damaged.';
  }
}

function show() {
  const p = current();
  stopVideo(p.id);
  if (viewer.actual && !p.video) placeActual(p.width, p.height); else { const keep = viewer.actual; zoomTo(1); viewer.actual = keep; }
  const low = $('low'), full = $('full'), msg = $('stage-msg');
  low.hidden = false;
  low.src = url(p, 'thumb');
  viewer.failed = false;
  low.onerror = () => { low.hidden = true; showFailure(); };
  full.hidden = true;
  msg.hidden = true;
  full.onload = () => { full.hidden = false; low.hidden = true; if (viewer.actual) placeActual(full.naturalWidth, full.naturalHeight); };
  full.onerror = () => { viewer.failed = true; showFailure(); };
  showFailure();
  full.alt = p.name;
  if (p.video) full.removeAttribute('src'); else full.src = url(p, 'full');
  $('v-live').hidden = !p.live;
  showCaption();
  $('v-actual').hidden = p.video;
  $('v-compare').hidden = $('v-like').hidden = p.video;
  showMark();
  showShut();
  clearTimeout(viewer.faceTimer); // not for photos that are only passed by
  viewer.faceTimer = setTimeout(() => { if (viewing() && !comparing() && current() === p) wantFaces([p], true); }, 400);
  drawStrip();
  $('prev').disabled = viewer.at === 0;
  $('next').disabled = viewer.at === viewer.list.length - 1;
  const next = viewer.list[viewer.at + 1];
  if (p.video) playVideo(p);
  else full.decode().then(() => { if (next && !next.video && viewing() && current() === p) new Image().src = url(next, 'full'); }, () => {});
  loadInfo(p);
}

function showCaption() {
  const p = current();
  const group = p.group?.length > 1 ? `   ${p.group.indexOf(p) + 1} of ${p.group.length} similar` : '';
  $('caption').replaceChildren(el('b', '', p.name), ...[`${viewer.at + 1} of ${viewer.list.length}`, fmtFull(p.time), group.trim()].filter(Boolean).flatMap((t) => [' ', el('span', '', t)]));
}
/** The open photo's similar shots, or else it and the next photo. */
function compareCurrent() {
  const p = current();
  if (p.video) return;
  const next = viewer.list.slice(viewer.at + 1).find((q) => !q.video) || viewer.list.slice(0, viewer.at).findLast((q) => !q.video);
  openCompare(p.group || [p, next].filter(Boolean));
  if (comparing()) setActive(p.id);
}

// ---------- 100% view ----------
/** Show one photo pixel per screen pixel, centred on the remembered spot. */
function placeActual(width, height) {
  if (!width || !height) return;
  const stage = $('stage');
  const fit = Math.min(stage.clientWidth / width, stage.clientHeight / height);
  viewer.scale = Math.max(1, 1 / (fit * devicePixelRatio));
  viewer.x = (0.5 - viewer.u) * width * fit * viewer.scale;
  viewer.y = (0.5 - viewer.v) * height * fit * viewer.scale;
  place();
}
/** Remember which spot of the photo is in the middle, to return to it on the next one. */
function rememberSpot() {
  const p = current();
  const full = $('full');
  const [w, h] = !full.hidden && full.naturalWidth ? [full.naturalWidth, full.naturalHeight] : [p.width, p.height];
  if (!w) return;
  const fit = Math.min($('stage').clientWidth / w, $('stage').clientHeight / h);
  viewer.u = Math.max(0, Math.min(1, 0.5 - viewer.x / (w * fit * viewer.scale)));
  viewer.v = Math.max(0, Math.min(1, 0.5 - viewer.y / (h * fit * viewer.scale)));
}
let pointer = null; // last mouse position over the photo, so 100% opens where you are looking
function toggleActual() {
  if (current().video || $('video').dataset.id) return;
  if (viewer.actual) { zoomTo(1); return; }
  const full = $('full');
  const [w, h] = !full.hidden && full.naturalWidth ? [full.naturalWidth, full.naturalHeight] : [current().width, current().height];
  if (!w) return;
  const fit = Math.min($('stage').clientWidth / w, $('stage').clientHeight / h);
  zoomTo(1 / (fit * devicePixelRatio), ...(pointer || [0, 0]));
  rememberSpot();
  viewer.actual = true;
  $('v-actual').setAttribute('aria-pressed', true);
}

// ---------- video ----------
/**
 * Play the original. If Chromium cannot decode it, play a converted copy, which
 * can be watched while it is still being made.
 */
function playVideo(p) {
  const video = $('video'), msg = $('stage-msg');
  const session = {}; // tells this playback apart from an earlier one of the same video
  viewer.session = session;
  const alive = () => viewing() && viewer.session === session;
  const say = (text) => { msg.hidden = !text; msg.textContent = text || ''; };
  let mode = 'original'; // then 'stream' while converting, then 'saved'
  let ready = false; // the saved copy exists

  const load = (next, size) => {
    mode = next;
    video.loop = mode !== 'stream';
    video.src = `${url(p, size)}${mode === 'stream' ? `&t=${Date.now()}` : ''}`;
  };
  // The stream cannot be searched, so change to the saved copy at a moment it will not be noticed.
  const useSaved = () => {
    if (!alive() || mode !== 'stream' || !ready) return;
    const at = video.ended ? 0 : video.currentTime;
    const play = video.ended || !video.paused || video.hidden;
    video.addEventListener('loadedmetadata', () => { if (alive()) { video.currentTime = at; if (!play) video.pause(); } }, { once: true });
    session.keepPaused = !play;
    load('saved', 'converted');
  };
  const convert = async () => {
    video.hidden = true;
    say('Preparing video…');
    try {
      ready = await api.isConverted(p.id);
      if (!alive()) return;
      if (ready) { load('saved', 'converted'); prepareNext(p); return; }
      const finished = api.convert(p.id);
      load('stream', 'stream');
      await finished;
      ready = true;
      if (!alive()) return;
      if (video.hidden || video.error || video.paused || video.ended) useSaved();
      prepareNext(p);
    } catch (err) {
      if (alive()) { video.hidden = true; say(`This video could not be played: ${message(err)}`); }
    }
  };

  video.dataset.id = p.id;
  showFailure(); // that is about the photo, not its clip
  video.onerror = () => {
    if (!alive() || !video.hasAttribute('src')) return;
    if (mode === 'original') convert();
    else if (mode === 'saved') { video.hidden = true; say('This video could not be played. It may be damaged.'); }
    // An error in the stream is settled when the conversion ends.
  };
  video.onloadeddata = () => {
    if (!alive()) return;
    // Sound without a picture means the video track is in an unsupported format.
    if (!video.videoWidth) { if (mode === 'original') convert(); return; }
    say('');
    video.hidden = false;
    $('low').hidden = true;
    $('full').hidden = true;
    if (!session.keepPaused) video.play().catch(() => {});
    session.keepPaused = false;
    if (mode === 'original') prepareNext(p);
  };
  video.onwaiting = () => { if (alive() && mode === 'stream' && !ready) session.waiting = true; };
  video.onplaying = () => { if (alive()) { session.waiting = false; say(''); } };
  video.onpause = video.onended = video.onpointerenter = useSaved;
  load('original', 'clip');
}
function prepareNext(p) {
  const next = viewer.list[viewer.at + 1];
  if (p.video && next?.video) api.convertAhead(next.id);
}
/** @param keepId a video whose background conversion should carry on */
function stopVideo(keepId) {
  const video = $('video');
  api.cancelConvert(keepId);
  if (!video.dataset.id) return;
  delete video.dataset.id;
  viewer.session = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
  video.hidden = true;
  $('v-live').setAttribute('aria-pressed', false);
}
api.onConvertProgress(({ id, fraction }) => {
  if (!viewing() || $('video').dataset.id !== id || !($('video').hidden || viewer.session?.waiting)) return;
  $('stage-msg').hidden = false;
  $('stage-msg').textContent = `Preparing video… ${Math.round(fraction * 100)}%`;
});
function toggleLive() {
  const p = current();
  if (!p.live) return;
  if ($('video').dataset.id) {
    stopVideo();
    $('stage-msg').hidden = true;
    const ready = $('full').complete && $('full').naturalWidth > 0;
    $('full').hidden = !ready;
    $('low').hidden = ready || !$('low').naturalWidth;
    showFailure();
    if (viewer.actual && ready) placeActual($('full').naturalWidth, $('full').naturalHeight);
    return;
  }
  const keep = viewer.actual;
  zoomTo(1);
  viewer.actual = keep;
  playVideo(p);
  $('v-live').setAttribute('aria-pressed', true);
}
function togglePlay() {
  const video = $('video');
  if (video.hidden) return;
  if (video.paused) video.play().catch(() => {}); else video.pause();
}

// ---------- strip of previous and next photos ----------
const STRIP_STEP = 72;
function drawStrip() {
  const strip = $('strip');
  const each = Math.ceil(strip.clientWidth / STRIP_STEP / 2); // as many as fit on each side
  const middle = strip.clientWidth / 2 - 32;
  const old = new Map([...strip.children].map((n) => [n.dataset.id, n]));
  for (let i = Math.max(0, viewer.at - each); i <= Math.min(viewer.list.length - 1, viewer.at + each); i++) {
    const p = viewer.list[i];
    let b = old.get(p.id);
    old.delete(p.id);
    if (!b) {
      b = el('button');
      b.dataset.id = p.id;
      b.tabIndex = -1; // arrow keys already do this
      b.title = p.name;
      const img = el('img');
      img.alt = '';
      img.onerror = () => img.replaceWith(el('span', 'ext', p.ext));
      img.src = url(p, 'thumb');
      b.append(img);
      if (p.video) { const film = icon('play'); film.classList.add('film'); b.append(film); }
      b.onclick = () => { const to = viewer.list.indexOf(p); if (to >= 0 && to !== viewer.at) step(to - viewer.at); };
      strip.append(b);
    }
    b.style.left = `${middle + (i - viewer.at) * STRIP_STEP}px`;
    b.className = `${i === viewer.at ? 'now' : ''} ${p.rejected ? 'rejected' : ''}`;
    b.setAttribute('aria-label', `${p.name}${p.favorite ? ', favorite' : ''}${p.rejected ? ', rejected' : ''}`);
    if (i === viewer.at) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    b.querySelector('.mark')?.remove();
    if (p.favorite || p.rejected) { const m = icon(p.favorite ? 'heart' : 'reject'); m.classList.add('mark'); b.append(m); }
  }
  for (const n of old.values()) n.remove();
}

async function loadInfo(p) {
  $('info').hidden = !viewer.info;
  $('v-info').setAttribute('aria-pressed', viewer.info);
  if (!viewer.info) return;
  renderKey(p, null);
  viewer.tags = [];
  $('tags').replaceChildren();
  try {
    const d = await api.details(p.id);
    if (current() !== p) return;
    renderKey(p, d);
    viewer.tags = d.tags;
    renderTags();
  } catch (err) {
    if (current() === p) $('tags').replaceChildren(el('p', '', `Metadata could not be read: ${message(err)}`));
  }
}
function renderKey(p, d) {
  const rows = [];
  const row = (name, value, note) => { if (value) rows.push([name, value, note]); };
  row('Taken', fmtFull(p.time), p.dateSource.startsWith('file') ? `No capture date in the photo; using ${p.dateSource}` : null);
  row('People', namesIn(p).join(', '));
  row('Camera', p.camera, d?.lens);
  if (d) {
    row('Exposure', [d.exposure && `${d.exposure} s`, d.aperture && `f/${d.aperture}`, d.iso && `ISO ${d.iso}`].filter(Boolean).join('   '), d.flash && `Flash: ${d.flash}`);
    row('Focal length', d.focal, d.focal35 && `${d.focal35} (35 mm equivalent)`);
    if (d.latitude !== null && d.longitude !== null) row('Location', `${d.latitude.toFixed(5)}, ${d.longitude.toFixed(5)}`, d.altitude && `Altitude ${d.altitude}`);
    if (p.video) row('Video', [fmtLength(p.duration), d.fps && `${Math.round(d.fps)} fps`, d.codec].filter(Boolean).join('   '));
    row('Software', d.software);
  }
  if (p.width) row('Dimensions', `${p.width} × ${p.height}`, p.video ? null : `${(p.width * p.height / 1e6).toFixed(1)} megapixels`);
  row('File', p.name, p.raw ? `With ${p.raw}, ${fmtSize(p.size)} together` : `${p.ext}, ${fmtSize(p.size)}`);
  row('Folder', p.folder);
  $('key').replaceChildren(...rows.map(([name, value, note]) => {
    const div = el('div'), dd = el('dd', '', value);
    if (note) dd.append(el('small', '', note));
    div.append(el('dt', '', name), dd);
    return div;
  }));
}
function renderTags() {
  const q = $('tag-filter').value.trim().toLowerCase();
  const out = [];
  let group;
  for (const t of viewer.tags) {
    if (q && !`${t.group} ${t.name} ${t.value}`.toLowerCase().includes(q)) continue;
    if (t.group !== group) { group = t.group; out.push(el('h3', '', group)); }
    const row = el('div');
    row.append(el('span', '', t.name), el('span', '', t.value));
    out.push(row);
  }
  $('tags').replaceChildren(...(out.length ? out : [el('p', '', 'No matching metadata')]));
}

function zoomTo(scale, cx = 0, cy = 0) {
  viewer.actual = false; // any other zoom leaves the 100% view
  const s = $('video').dataset.id ? 1 : Math.max(1, Math.min(40, scale)); // only photos zoom
  const k = s / viewer.scale;
  viewer.x = s === 1 ? 0 : cx - (cx - viewer.x) * k;
  viewer.y = s === 1 ? 0 : cy - (cy - viewer.y) * k;
  viewer.scale = s;
  place();
}
function place() {
  const stage = $('stage');
  const mx = stage.clientWidth * (viewer.scale - 1) / 2, my = stage.clientHeight * (viewer.scale - 1) / 2;
  viewer.x = Math.max(-mx, Math.min(mx, viewer.x));
  viewer.y = Math.max(-my, Math.min(my, viewer.y));
  for (const id of ['low', 'full']) $(id).style.transform = `translate(${viewer.x}px,${viewer.y}px) scale(${viewer.scale})`;
  stage.classList.toggle('zoomed', viewer.scale > 1);
  $('v-actual').setAttribute('aria-pressed', viewer.actual);
}
const fromCenter = (e) => {
  const r = $('stage').getBoundingClientRect();
  return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2];
};

// ---------- marks and delete ----------
function showMark() {
  $('v-fav').setAttribute('aria-pressed', current().favorite);
  $('v-reject').setAttribute('aria-pressed', current().rejected);
  const mark = current().favorite ? 'heart' : current().rejected ? 'reject' : '';
  $('stage-mark').className = mark;
  $('stage-mark').replaceChildren(...(mark ? [icon(mark)] : []));
}

/** Give photos their marks, as [[photo, mark]]. Resolves false if it could not be saved. */
async function setMarks(changes) {
  if (!changes.length || state.busy) return false;
  try {
    await api.mark(changes.map(([p, mark]) => [p.id, mark]));
  } catch (err) {
    toast(`The change was not saved: ${message(err)}`);
    return false;
  }
  state.saidLast = false;
  for (const [p, mark] of changes) { p.favorite = mark === 'favorite'; p.rejected = mark === 'rejected'; }
  marksChanged();
  return true;
}
/** Mark photos 'favorite', 'rejected' or null. */
const setMark = (photos, mark) => setMarks(photos.map((p) => [p, mark]));
function marksChanged() {
  if (comparing()) renderCompare();
  else if (viewing()) { showMark(); drawStrip(); } else refreshGrid();
}

/** Favorite one photo and reject the rest of its set. Others already favorited are left alone unless `all` is set. */
async function keepBest(p, group, all = false) {
  const others = group.filter((q) => q !== p && !q.rejected && (all || !q.favorite));
  if (!(await setMarks([[p, 'favorite'], ...others.map((q) => [q, 'rejected'])]))) return false;
  toast(`Kept ${p.name}${others.length ? `, rejected ${plural(others.length, 'other')}` : ''}. Ctrl+Z undoes this.`);
  return true;
}
/** Keep the open photo as the best of its similar shots and go to the photo after them. */
async function best() {
  const p = current();
  if (!p.group) { toast('This photo has no similar shots. Press P to keep it.'); return; }
  const { group } = p;
  if (group.loose) { // matched only by its look, so nothing is rejected unseen
    compareCurrent();
    compare.then = () => { if (viewing()) goPast(group); };
    toast('These only look alike. Check them, then press B to keep the best one.');
    return;
  }
  if (!(await keepBest(p, group)) || !viewing() || current() !== p) return;
  goPast(group);
}
function goPast(group) {
  const to = viewer.list.findIndex((q, i) => i > viewer.at && !group.includes(q));
  if (to >= 0) step(to - viewer.at);
}

async function undo() {
  if (state.busy || $('confirm').open) return;
  if (state.saidLast) { await undoPeople(); return; }
  state.busy = true;
  let result;
  try { result = await api.undo(); } catch (err) { toast(`Could not undo: ${message(err)}`); return; } finally { state.busy = false; }
  if (!result) { toast('Nothing to undo'); return; }
  if (result.type === 'trash') { toast('Deleted photos cannot be brought back here. Restore them from the system trash.'); return; }
  let ids;
  if (result.type === 'mark') {
    ids = result.changed.map((c) => c.id);
    for (const { id, favorite, rejected } of result.changed) {
      const p = state.photos.get(id);
      if (p) Object.assign(p, { favorite, rejected });
      if (!rejected) compare.out.delete(id);
    }
    toast(ids.length === 1 ? `Undid the change to ${result.changed[0].name}` : `Undid the change to ${plural(ids.length)}`);
  } else {
    for (const id of result.removed) state.photos.delete(id);
    for (const p of result.restored) state.photos.set(p.id, p);
    ids = result.restored.map((p) => p.id);
    compareNew(result.restored);
    if (viewing()) {
      viewer.list = viewer.list.filter((p) => state.photos.has(p.id));
      viewer.list.splice(viewer.at, 0, ...result.restored);
    }
    const [first] = result.failed;
    toast(`${plural(ids.length, 'item')} moved back.${first ? ` ${plural(result.failed.length, 'file')} could not be, including ${first.name}: ${first.error}` : ''}`);
  }
  if (comparing()) { if (compare.list.some((p) => p.id === ids[0])) compare.active = ids[0]; renderCompare(); return; }
  if (!viewing()) {
    refresh();
    const at = state.shown.findIndex((p) => ids.includes(p.id));
    if (state.shown.length) select(at >= 0 ? at : state.selected);
    return;
  }
  const at = viewer.list.findIndex((p) => ids.includes(p.id));
  if (at >= 0) viewer.at = at;
  show(); // back to the photo that was changed
}

const toggleMark = (photos, mark) => {
  const key = mark === 'favorite' ? 'favorite' : 'rejected';
  return setMark(photos, photos.every((p) => p[key]) ? null : mark);
};
/** Culling: mark the open photo and go straight to the next one. */
async function decide(mark) {
  const p = current();
  if (await setMark([p], mark) && viewing() && current() === p) step(1);
}
function refreshGrid() {
  refresh();
  if (state.shown.length) select(state.selected);
}

function confirmTrash(photos) {
  const dialog = $('confirm');
  const one = photos.length === 1;
  const favorites = photos.filter((p) => p.favorite).length;
  const live = photos.filter((p) => p.live).length;
  const raw = photos.filter((p) => p.raw).length;
  $('confirm-title').textContent = one ? `Move this ${photos[0].video ? 'video' : 'photo'} to the trash?` : `Move ${countOf(photos)} to the trash?`;
  $('confirm-name').textContent = one ? `${photos[0].name}${favorites ? ' is a favorite.' : ''}`
    : favorites ? `${favorites.toLocaleString()} of them ${favorites === 1 ? 'is a favorite' : 'are favorites'}.` : 'You can restore them from the system trash.';
  if (live) $('confirm-name').append(el('br'), one ? 'Its Live Photo clip goes with it.' : `Includes ${plural(live, 'Live Photo clip')}.`);
  if (raw) $('confirm-name').append(el('br'), one ? 'Its RAW file goes with it.' : `Includes the RAW ${raw === 1 ? 'file' : 'files'} of ${plural(raw)}.`);
  dialog.returnValue = 'no';
  dialog.showModal();
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}
async function trash(photos) {
  if (!photos.length || state.busy || $('confirm').open || !(await confirmTrash(photos))) return;
  state.busy = true;
  if (photos.length > 1) toast(`Moving ${countOf(photos)} to the trash…`);
  let result;
  try {
    result = await api.trash(photos.map((p) => p.id));
  } catch (err) {
    toast(`Something went wrong while deleting: ${message(err)}. Use Rescan to see what is left.`);
    return;
  } finally {
    state.busy = false;
  }
  state.saidLast = false;
  const moved = new Set(result.moved);
  for (const id of moved) { state.photos.delete(id); state.selection.delete(id); }
  const gone = countOf(photos.filter((p) => moved.has(p.id)));
  const [first] = result.failed;
  if (first) toast(`${gone} moved to the trash. ${plural(result.failed.length, 'file')} could not be moved, including ${first.name}: ${first.error}`);
  else toast(photos.length === 1 ? `${photos[0].name} moved to the trash` : `${gone} moved to the trash`);
  leaveView(moved);
}

/** Photos that came from elsewhere have to be compared first. */
function compareNew(photos) { if (photos.length) api.findSimilar().then(() => peopleOn() && api.findPeople()).catch(() => {}); }

/** Update the grid or viewer after photos were trashed or moved away. */
function leaveView(moved) {
  if (!viewing()) { refreshGrid(); return; }
  const before = viewer.list.slice(0, viewer.at).filter((p) => moved.has(p.id)).length;
  viewer.list = viewer.list.filter((p) => !moved.has(p.id));
  viewer.at = Math.max(0, Math.min(viewer.at - before, viewer.list.length - 1));
  if (viewer.list.length) show(); else closeViewer();
}

async function copyToFolder(photos) {
  if (!photos.length || state.busy || $('confirm').open) return;
  state.busy = true;
  fileVerb = 'Copying';
  let result;
  try {
    result = await api.copy(photos.map((p) => p.id));
  } catch (err) {
    toast(`Something went wrong while copying: ${message(err)}`);
    return;
  } finally {
    state.busy = false;
  }
  if (!result) return; // cancelled
  for (const p of result.added) state.photos.set(p.id, p);
  const copied = new Set(result.copied);
  const parts = [];
  if (copied.size || !result.already) parts.push(`${countOf(photos.filter((p) => copied.has(p.id)))} copied to ${result.folder}`);
  if (result.already) parts.push(`${plural(result.already, 'file')} already in that folder`);
  const [first] = result.failed;
  if (first) parts.push(`${plural(result.failed.length, 'file')} could not be copied, including ${first.name}: ${first.error}`);
  toast(parts.join('. '));
  compareNew(result.added);
  if (result.added.length && !viewing()) refreshInPlace(); // copied to somewhere inside this folder
}

async function moveToFolder(photos) {
  if (!photos.length || state.busy || $('confirm').open) return;
  state.busy = true;
  let result;
  try {
    fileVerb = 'Moving';
    result = await api.move(photos.map((p) => p.id));
  } catch (err) {
    toast(`Something went wrong while moving: ${message(err)}. Use Rescan to see what is left.`);
    return;
  } finally {
    state.busy = false;
  }
  if (!result) return; // cancelled
  state.saidLast = false;
  const moved = new Set(result.moved);
  for (const id of moved) { state.photos.delete(id); state.selection.delete(id); }
  for (const p of result.added) state.photos.set(p.id, p);
  const parts = [];
  if (moved.size || !result.already) parts.push(`${countOf(photos.filter((p) => moved.has(p.id)))} moved to ${result.folder}`);
  if (result.already) parts.push(`${plural(result.already, 'file')} already in that folder`);
  const [first] = result.failed;
  if (first) parts.push(`${plural(result.failed.length, 'file')} could not be moved, including ${first.name}: ${first.error}`);
  toast(parts.join('. '));
  compareNew(result.added);
  if (moved.size) leaveView(moved);
}

/** Write every mark of the open event, whatever is filtered, for other apps to read. */
async function savePicks() {
  if (waitForFiles()) return;
  const all = [...state.photos.values()];
  const favorites = all.filter((p) => p.favorite).length, rejected = all.filter((p) => p.rejected).length;
  const dialog = $('picks-dialog');
  $('picks-count').textContent = `This event has ${plural(favorites, 'favorite')} and ${rejected.toLocaleString()} rejected.`;
  dialog.returnValue = 'no';
  dialog.showModal();
  await new Promise((resolve) => { dialog.addEventListener('close', resolve, { once: true }); });
  if (dialog.returnValue !== 'yes' || waitForFiles()) return;
  state.busy = true;
  fileVerb = 'Saving picks,';
  let result;
  try { result = await api.savePicks(); } catch (err) { toast(`The picks were not saved: ${message(err)}`); return; } finally { state.busy = false; }
  const [first] = result.failed;
  const left = result.left ? ` ${plural(result.left)} already in darktable ${result.left === 1 ? 'was' : 'were'} left as ${result.left === 1 ? 'it is' : 'they are'}.` : '';
  toast(`Picks saved for ${plural(result.saved)}.${left}${first ? ` ${plural(result.failed.length, 'photo')} could not be, including ${first.name}: ${first.error}` : ''}`);
}
let fileVerb = 'Moving';
api.onFileProgress(({ done, total }) => { if (state.busy && total > 1) toast(`${fileVerb} ${done.toLocaleString()} of ${total.toLocaleString()}…`); });

// ---------- events ----------
let frame = 0;
$('scroll').onscroll = () => { frame ||= requestAnimationFrame(() => { frame = 0; draw(); }); };
new ResizeObserver(() => relayout()).observe($('scroll'));
for (const b of document.querySelectorAll('[data-view]')) b.onclick = () => setView(b.dataset.view);
$('select-all').onclick = $('s-all').onclick = selectAll;
$('s-clear').onclick = clearSelection;
$('s-fav').onclick = () => toggleMark(selectedPhotos(), 'favorite');
$('s-reject').onclick = () => toggleMark(selectedPhotos(), 'rejected');
$('s-compare').onclick = () => openCompare(selectedPhotos());
$('v-compare').onclick = compareCurrent;
$('s-like').onclick = () => findLike(selectedPhotos()[0]);
$('v-like').onclick = () => findLike(current());
$('like-back').onclick = () => { if (state.view === 'like') leaveLike(); else leavePerson(); };
$('s-not').onclick = () => notThem(selectedPhotos());
$('v-actual').onclick = () => { pointer = null; toggleActual(); };
$('s-copy').onclick = () => copyToFolder(selectedPhotos());
$('v-copy').onclick = () => copyToFolder([current()]);
$('s-trash').onclick = () => trash(selectedPhotos());
$('sort').onchange = (e) => { state.sort = e.target.value; $('scroll').scrollTop = 0; refresh(); };
$('choose').onclick = $('home-add').onclick = $('hello-add').onclick = choose;
$('go-home').onclick = goHome;
$('hello-back').onclick = leaveHello;
$('try-keep').onclick = () => practise(true);
$('try-reject').onclick = () => practise(false);
$('try-again').onclick = startPractice;
$('empty').querySelector('button').onclick = (e) => {
  const { act } = e.target.dataset;
  if (act === 'clear') $('f-clear').onclick(); else if (act === 'locate') locateEvent(state.folder); else choose();
};
let typing;
$('f-text').oninput = (e) => { clearTimeout(typing); typing = setTimeout(() => setFilter({ text: e.target.value }), 120); };
$('f-text').onkeydown = (e) => { if (e.key === 'Enter') { clearTimeout(typing); setFilter({ text: e.target.value }); select(0); } };
$('f-from').onchange = (e) => setFilter({ from: e.target.value });
$('f-to').onchange = (e) => setFilter({ to: e.target.value });
$('f-camera').onchange = (e) => setFilter({ camera: e.target.value ? e.target.value.slice(1) : null });
$('f-clear').onclick = () => { clearTimeout(typing); clearFilter(); setFilter({}); $('f-text').focus(); };
$('rescan').onclick = scan;
$('save-picks').onclick = savePicks;
$('close').onclick = closeViewer;
$('prev').onclick = () => step(-1);
$('next').onclick = () => step(1);
$('v-fav').onclick = () => toggleMark([current()], 'favorite');
$('v-reject').onclick = () => toggleMark([current()], 'rejected');
$('v-trash').onclick = () => trash([current()]);
$('v-live').onclick = toggleLive;
new ResizeObserver(() => { if (viewing()) drawStrip(); }).observe($('strip'));
$('v-folder').onclick = () => api.reveal(current().id);
$('v-full').onclick = () => api.setFullScreen(!fullScreen);
for (const type of ['pointermove', 'pointerdown', 'wheel']) $('viewer').addEventListener(type, wake, { passive: true });
$('viewer').addEventListener('keydown', (e) => { if (e.key === 'Tab') wake(); });
$('v-info').onclick = () => toggleInfo();
$('tag-filter').oninput = renderTags;
function toggleInfo() { viewer.info = !viewer.info; loadInfo(current()); }

$('stage').addEventListener('wheel', (e) => { e.preventDefault(); zoomTo(viewer.scale * Math.exp(-e.deltaY / 400), ...fromCenter(e)); }, { passive: false });
$('stage').ondblclick = (e) => { if (!e.target.closest('button, video')) zoomTo(viewer.scale > 1 ? 1 : 3, ...fromCenter(e)); };
$('stage').onpointerdown = (e) => {
  if (viewer.scale === 1 || e.target.closest('button')) return;
  $('stage').setPointerCapture(e.pointerId);
  $('stage').onpointermove = (m) => { viewer.x += m.movementX; viewer.y += m.movementY; place(); if (viewer.actual) rememberSpot(); };
};
$('stage').onpointerup = $('stage').onpointercancel = () => { $('stage').onpointermove = null; };

$('stage').addEventListener('pointermove', (e) => { pointer = e.target.closest('button') ? pointer : fromCenter(e); });
$('stage').addEventListener('pointerleave', () => { pointer = null; });
new ResizeObserver(() => { if (viewing() && viewer.actual) placeActual($('full').naturalWidth || current().width, $('full').naturalHeight || current().height); }).observe($('stage'));

// ---------- list of shortcuts ----------
// ' ' separates keys pressed together, ' / ' alternatives.
const SHORTCUTS = [
  ['Anywhere', [['?', 'Show this list'], ['F11', 'Full screen on or off'], ['Ctrl Z', 'Undo a mark or a move'], ['Ctrl + / − / 0', 'Everything larger, smaller, normal']]],
  ['Photo', [['P', 'Favorite, go to next'], ['X', 'Reject, go to next'], ['U', 'Clear mark, go to next'], ['F', 'Favorite on or off'], ['B', 'Keep the best of its similar shots, go on'],
    ['C', 'Compare similar shots, and faces'], ['S', 'Find photos like this one'], ['← / →', 'Previous, next'], ['Z', 'Actual size, 100%'], ['+ / − / 0', 'Zoom in, out, fit'], ['I', 'Details'], ['L', 'Play a Live Photo'], ['Space', 'Play or pause a video'],
    ['M', 'Copy to a folder'], ['Shift M', 'Move to a folder'], ['Delete', 'Move to trash'], ['Esc', 'Leave full screen, then close']]],
  ['Grid', [['P', 'Favorite'], ['X', 'Reject'], ['U', 'Clear mark'], ['F', 'Favorite on or off'], ['Enter', 'Open the photo'], ['C', 'Compare'], ['S', 'Find photos like this one'], ['Space', 'Select'], ['Shift arrows', 'Select a range'], ['Ctrl A', 'Select all in this view'],
    ['Ctrl F', 'Search file names'], ['M', 'Copy to a folder'], ['Shift M', 'Move to a folder'], ['Delete', 'Move to trash'], ['Esc', 'Clear selection, or go back']]],
  ['Compare', [['1 / 2 / 3 / 4', 'Choose a photo'], ['← / →', 'Choose the one beside it'], ['E', 'Faces close up, then the next person'], ['Shift E', 'The person before'], ['B', 'Keep the best, reject the rest'], ['X', 'Reject, bring in the next'], ['P', 'Favorite'], ['F', 'Favorite on or off'], ['U', 'Clear mark'], ['Z', 'Actual size, 100%'], ['+ / − / 0', 'Zoom in, out, fit'], ['Esc', 'Leave the faces, then close']]],
];
$('keys-list').append(...SHORTCUTS.map(([title, rows]) => {
  const section = el('section'), list = el('dl');
  for (const [keys, what] of rows) {
    const row = el('div'), dt = el('dt');
    keys.split(' / ').forEach((combo, i) => {
      if (i) dt.append(' ');
      const group = el('span');
      combo.split(' ').forEach((k, j) => { if (j) group.append(' '); group.append(el('kbd', '', k)); });
      dt.append(group);
    });
    row.append(dt, el('dd', '', what));
    list.append(row);
  }
  section.append(el('h3', '', title), list);
  return section;
}));
function showKeys() { $('keys-dialog').showModal(); $('keys-list').scrollTop = 0; }
$('keys').onclick = showKeys;
$('about-keys').onclick = () => { $('about-dialog').close(); showKeys(); };

document.addEventListener('keydown', (e) => {
  if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && !e.target.matches('input, select')) {
    if ($('keys-dialog').open) { $('keys-dialog').close(); return; }
    if (!document.querySelector('dialog[open]')) { e.preventDefault(); showKeys(); return; }
  }
  if (document.querySelector('dialog[open]')) return; // it handles its own keys
  if (atHome()) { // the photos below must not react
    if (e.key === 'Escape' && fullScreen) { api.setFullScreen(false); return; }
    if ($('hello').hidden || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const key = e.key.toLowerCase();
    if (key === 'p' || key === 'x') practise(key === 'p');
    if (key === 'escape' && state.events.length) leaveHello();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !e.target.matches('input')) {
    e.preventDefault();
    if (!e.repeat) undo();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && !viewing() && !comparing() && !e.target.matches('input')) {
    e.preventDefault();
    selectAll();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && state.folder && !viewing() && !comparing()) {
    e.preventDefault();
    if (state.view === 'people') setView('all');
    $('f-text').select();
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.matches('input, select')) { if (e.key === 'Escape') e.target.blur(); return; }
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  const toFolder = e.shiftKey ? moveToFolder : copyToFolder;
  let actions;
  if (comparing()) actions = { [key]: compareKey(key, e.shiftKey) };
  else if (viewing()) {
    actions = {
      ...(!e.target.closest('button') || e.target.id === 'close' ? { ' ': togglePlay } : {}),
      Escape: () => { if (fullScreen) api.setFullScreen(false); else closeViewer(); }, ArrowLeft: () => step(-1), ArrowRight: () => step(1), i: toggleInfo, l: toggleLive,
      f: () => toggleMark([current()], 'favorite'), Delete: () => trash([current()]), m: () => toFolder([current()]),
      b: best, c: compareCurrent, s: () => findLike(current()), z: toggleActual,
      p: () => decide('favorite'), x: () => decide('rejected'), u: () => decide(null),
      '+': () => zoomTo(viewer.scale * 1.4), '=': () => zoomTo(viewer.scale * 1.4), '-': () => zoomTo(viewer.scale / 1.4), 0: () => zoomTo(1),
    };
  } else {
    const many = state.selection.size > 0;
    const onCell = e.target.matches('.cell');
    const move = (by) => () => {
      const from = state.selected;
      if (e.shiftKey && state.anchor === null) state.anchor = state.shown[from].id;
      select(from + by);
      if (e.shiftKey) selectRange(state.selected);
    };
    const targets = many ? selectedPhotos() : onCell ? [state.shown[state.selected]] : [];
    actions = {
      ...(filter.person !== null && { Escape: leavePerson }),
      ...(state.view === 'like' && { Escape: leaveLike }),
      ...(fullScreen && { Escape: () => api.setFullScreen(false) }),
      ...(many && { Escape: clearSelection, c: () => openCompare(selectedPhotos()) }),
      ...(!many && onCell && { c: () => { const p = state.shown[state.selected]; if (p.group) openCompare(p.group); else toast('Select two or more photos to compare'); } }),
      ...(targets.length === 1 && { s: () => findLike(targets[0]) }),
      ...(targets.length && {
        f: () => toggleMark(targets, 'favorite'), p: () => setMark(targets, 'favorite'),
        x: () => setMark(targets, 'rejected'), u: () => setMark(targets, null), Delete: () => trash(targets), m: () => toFolder(targets),
      }),
      ...(onCell && {
        ArrowLeft: move(-1), ArrowRight: move(1), ArrowUp: move(-layout.cols), ArrowDown: move(layout.cols),
        ' ': () => toggleSelected(state.selected), Enter: () => openViewer(state.selected),
      }),
    };
  }
  if (actions?.[key]) { e.preventDefault(); actions[key](); }
});

window.addEventListener('DOMContentLoaded', async () => { // once the other scripts are there
  const events = await api.events();
  state.events = events.list;
  refresh();
  if (events.direct && events.current) setEvents(events, true); else showHome();
});
