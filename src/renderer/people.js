'use strict';
// The people of an event. Uses the helpers defined in app.js.
// state.people.list has { id, name, cover }; a photo's `people` says who its faces are.

const peopleOn = () => Boolean(state.events.find((e) => e.folder === state.folder)?.people);
const personOf = (id) => state.people.list.find((q) => q.id === id);
const callPerson = (person, unnamed = 'Unnamed person') => person?.name || unnamed;
const faceUrl = (person) => `photo://media/face/${person.id}?v=${encodeURIComponent(person.cover)}`;
const namesIn = (p) => [...new Set(p.people || [])].map((id) => personOf(id)?.name).filter(Boolean);

/** Everyone with photos in this event, those with most photos first. */
function shownPeople() {
  const count = new Map();
  for (const p of state.photos.values()) for (const id of new Set(p.people || [])) if (id) count.set(id, (count.get(id) || 0) + 1);
  return state.people.list.map((q) => ({ ...q, count: count.get(q.id) || 0 })).filter((q) => q.count)
    .sort((a, b) => b.count - a.count || Number(a.id) - Number(b.id));
}

function peopleStatus() {
  const { total, done, off } = state.people;
  if (!peopleOn()) return '';
  if (off) return 'People cannot be looked for on this computer';
  const n = shownPeople().length;
  const people = `${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;
  return !total || done < total ? `${people} so far. Looked at ${done.toLocaleString()} of ${(total || state.photos.size).toLocaleString()} photos…` : people;
}

function renderPeople() {
  const here = state.view === 'people' && !state.error && !state.scanning && state.photos.size > 0;
  $('people').hidden = !here;
  $('scroll').hidden = here;
  if (!here) return;
  const on = peopleOn();
  $('people-start').hidden = on;
  $('people-found').hidden = !on;
  if (!on) return;
  const list = shownPeople();
  const { total, done, off } = state.people;
  const ready = total > 0 && done >= total;
  $('people-tip').textContent = list.length ? 'Choose someone to see their photos. Give them a name with ⋯.'
    : off ? 'The part of Keepframe that finds faces does not work on this computer.'
    : ready ? 'Nobody was found in more than one photo.' : 'People appear here once they are found in two or more photos. You can go on working meanwhile.';
  const old = new Map([...$('faces').children].map((n) => [n.dataset.id, n]));
  list.forEach((q, i) => {
    let item = old.get(q.id);
    old.delete(q.id);
    if (!item) {
      item = el('li');
      item.dataset.id = q.id;
      const go = el('button', 'go'), more = el('button', 'more'), img = el('img');
      img.alt = '';
      img.loading = 'lazy';
      go.append(img, el('b'), el('span'));
      go.onclick = () => openPerson(q.id);
      more.append(icon('more'));
      more.title = 'Name';
      more.onclick = () => editPerson(q.id);
      item.append(go, more);
    }
    const [go, more] = item.children;
    const [img, name, count] = go.children;
    if (img.dataset.cover !== q.cover) { img.dataset.cover = q.cover; img.src = faceUrl(q); }
    name.textContent = q.name || 'Unnamed';
    name.classList.toggle('dim', !q.name);
    count.textContent = plural(q.count);
    more.setAttribute('aria-label', `${q.name ? 'Rename' : 'Name'} ${q.name || `unnamed person with ${plural(q.count)}`}`);
    if ($('faces').children[i] !== item) $('faces').insertBefore(item, $('faces').children[i] || null);
  });
  for (const n of old.values()) n.remove();
}

/** Who the photos are narrowed to, beside the other filters. */
function renderPersonFilter() {
  const person = personOf(filter.person);
  $('f-person').hidden = !person;
  if (!person) return;
  const img = $('f-person').querySelector('img');
  if (img.dataset.cover !== person.cover) { img.dataset.cover = person.cover; img.src = faceUrl(person); }
  $('f-person').querySelector('b').textContent = person.name || 'Add a name';
}

function openPerson(id) {
  clearFilter();
  filter.person = id;
  setView('all');
  if (state.shown.length) select(0);
}
/** Back to the list, and to the person whose photos were open. */
function leavePerson() {
  const id = filter.person;
  clearFilter();
  setView('people');
  focusPerson(id);
}
function focusPerson(id) { [...$('faces').children].find((n) => n.dataset.id === id)?.querySelector('.go').focus(); }

api.onPeople(({ folder, list, who, ...progress }) => {
  if (folder !== state.folder) return;
  Object.assign(state.people, progress);
  if (!list) { if (state.view === 'people' && !viewing() && !comparing()) renderStatus(); return; }
  state.people.list = list;
  for (const p of state.photos.values()) p.people = who[p.id];
  if (filter.person !== null && !personOf(filter.person)) filter.person = null;
  if (comparing()) renderCompare();
  else if (!viewing() && !atHome()) refreshInPlace();
});

/** Tell the main process something about people. Resolves false if it could not be saved. */
async function say(work) {
  try { await work(); } catch (err) { toast(`The change was not saved: ${message(err)}`); return false; }
  state.saidLast = true;
  return true;
}
async function undoPeople() {
  state.saidLast = false;
  try {
    if (await api.undoPeople()) toast('Undid the change to people');
  } catch (err) { toast(`Could not undo: ${message(err)}`); }
}

/** Show a dialog and resolve to the button that closed it. */
function ask(dialog) {
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise((resolve) => { dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }); });
}
async function editPerson(id) {
  const person = personOf(id);
  if (!person) return;
  const dialog = $('person-dialog'), input = $('person-name');
  dialog.querySelector('img').src = faceUrl(person);
  input.value = person.name;
  $('person-names').replaceChildren(...state.people.list.filter((q) => q.name && q.id !== id).map((q) => new Option(q.name)));
  const answer = ask(dialog);
  input.select();
  if (await answer !== 'save') return;
  const name = input.value.trim();
  if (name === person.name) return;
  const twin = name && state.people.list.find((q) => q.id !== id && q.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  const same = twin ? await askSame(person, twin) : 'other';
  if (same === 'cancel') return;
  if (same === 'other') { await say(() => api.namePerson(id, name)); return; }
  const open = filter.person === id;
  if (open) filter.person = twin.id;
  if (await say(() => api.joinPeople(id, twin.id))) { toast(`Joined with ${twin.name}. Ctrl+Z undoes this.`); if (!open) focusPerson(twin.id); } else if (open) filter.person = id;
}
function askSame(a, b) {
  $('same-title').textContent = `Is this the same ${b.name}?`;
  $('same-faces').replaceChildren(...[a, b].map((q) => { const img = el('img'); img.alt = q === a ? 'The person you are naming' : `The ${b.name} already in the list`; img.src = faceUrl(q); return img; }));
  return ask($('same-dialog'));
}
/** These photos were put with the chosen person by mistake. */
async function notThem(photos) {
  const person = personOf(filter.person);
  if (!person || !photos.length) return;
  state.selection.clear();
  if (await say(() => api.notPerson(person.id, photos.map((p) => p.id)))) {
    toast(`${plural(photos.length)} no longer under ${callPerson(person, 'this person')}. Ctrl+Z undoes this.`);
  }
  refreshGrid();
}

$('people-on').onclick = async () => {
  const event = state.events.find((e) => e.folder === state.folder);
  if (state.scanning) return;
  try { await api.findPeople(true); } catch (err) { toast(`That did not work: ${message(err)}`); return; }
  event.people = true;
  refresh();
  $('people-off').focus({ focusVisible: false });
};
$('people-off').onclick = async () => {
  if (await ask($('forget-dialog')) !== 'yes') return;
  try { await api.forgetPeople(); } catch (err) { toast(`That did not work: ${message(err)}`); return; }
  state.events.find((e) => e.folder === state.folder).people = false;
  state.people = { list: [], total: 0, done: 0, off: false };
  state.saidLast = false;
  for (const p of state.photos.values()) p.people = undefined;
  refresh();
  $('people-on').focus({ focusVisible: false });
  toast('People are no longer looked for in this event, and what was saved about them is deleted.');
};
$('f-person-edit').onclick = () => editPerson(filter.person);
$('f-person-off').onclick = () => { setFilter({ person: null }); if (state.shown.length) select(0); };
// Enter in the name field would otherwise press the first button, which cancels.
$('person-name').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('person-dialog').querySelector('[value=save]').click(); } };
