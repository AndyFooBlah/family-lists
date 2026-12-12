import { initializeApp } from 'firebase/app';
import {
  initializeAuth, indexedDBLocalPersistence, connectAuthEmulator, onAuthStateChanged,
  signInAnonymously, type Auth, type User,
} from 'firebase/auth';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  collection, doc, onSnapshot, setDoc, updateDoc, deleteDoc, writeBatch, type Firestore,
} from 'firebase/firestore';
// @ts-ignore: plain JS shared with the server
import { LISTS, LIMITS, clean, keyOf, itemId, normalizeInput, mergeAdd, vendorId, kindKey } from '../../functions/lib/core.js';

type ListName = 'shopping' | 'todo';
interface ItemData {
  list: ListName; title: string; key: string; note: string; due: string; who?: string; vendor?: string;
  done: boolean; doneAt: number; doneBy: string;
  addedAt: number; addedBy: string; source: string; count: number; updatedAt: number;
  editedBy?: string; editedSource?: string;
}
interface Item extends ItemData { id: string; pending: boolean; }
interface Proposal {
  list: ListName; title: string; note: string; due: string;
  who?: string; vendor?: string; vendor_name?: string; place_kind?: string; place_from?: string;
  // Set here when the person answers or changes the place:
  asked?: boolean; vendor_location?: string;
}
interface Vendor { id: string; name: string; location: string; kinds: string[]; updatedAt: number; }

const DEV = import.meta.env.DEV;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const LABEL: Record<ListName, string> = { shopping: 'Shopping', todo: 'To do' };
const DONE_WORD: Record<ListName, string> = { shopping: 'Got it', todo: 'Done' };
const DONE_WINDOW: Record<ListName, number> = { shopping: 24 * 3600e3, todo: 7 * 24 * 3600e3 };

let auth: Auth;
let db: Firestore;
let me = localStorage.getItem('who') || '';
let current: ListName = localStorage.getItem('tab') === 'todo' ? 'todo' : 'shopping';
const items = new Map<string, Item>();
const vendors = new Map<string, Vendor>(); // by vendor id
let family: string[] = JSON.parse(localStorage.getItem('family') || '[]');
let started = false;
let fromCache = true;

// ---------- small DOM helpers (text only ever goes in via textContent) ----------
function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = ''): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
function button(cls: string, text: string, onTap: () => void): HTMLButtonElement {
  const b = el('button', cls, text);
  b.type = 'button';
  b.addEventListener('click', onTap);
  return b;
}

// ---------- boot ----------
async function loadConfig(): Promise<Record<string, string>> {
  if (DEV) return { projectId: 'demo-family-lists', apiKey: 'demo-key', authDomain: 'localhost', appId: 'demo' };
  // Firebase Hosting serves the project's public web config here, so no
  // configuration is committed to the repository. After the first run the saved
  // copy is used at once and refreshed in the background, which keeps a network
  // round trip off every launch.
  const refresh = fetch('/__/firebase/init.json', { cache: 'no-cache' }).then(async (res) => {
    if (!res.ok) throw new Error('config');
    const cfg = await res.json();
    localStorage.setItem('fbcfg', JSON.stringify(cfg));
    return cfg;
  });
  const cached = localStorage.getItem('fbcfg');
  if (cached) { refresh.catch(() => {}); return JSON.parse(cached); }
  try { return await refresh; } catch { throw new Error('offline-first-run'); }
}

// Launch timing, for debugging slow starts: read it with localStorage.getItem('startup').
const T0 = performance.now();
const marks: Record<string, number> = {};
function mark(name: string) {
  if (marks[name] !== undefined) return;
  marks[name] = Math.round(performance.now() - T0);
  if (name === 'live') {
    console.info('[startup]', JSON.stringify(marks));
    localStorage.setItem('startup', JSON.stringify(marks));
  }
}

// The page opens from the phone's saved copy, so a launch never waits on the network.
// The service worker fetches the page in the background and says when it differs (a
// deploy); the app then reloads into it while nothing is in progress: straight away if
// the launch is a moment old, otherwise the next time the app comes to the front. A
// home-screen app can stay open for days, so coming to the front also checks.
function watchForUpdates() {
  const sw = navigator.serviceWorker;
  sw.register('/sw.js').catch(() => {});
  const hadController = !!sw.controller;
  let updateReady = false;
  const idle = () => voice === 'idle' && $('sheet').hidden && $('toast').hidden &&
    !(document.activeElement instanceof HTMLInputElement && document.activeElement.value);
  const reloadIfIdle = (justOpened: boolean) => {
    if (!updateReady || !idle()) return;
    if (justOpened && performance.now() - T0 > 4000) return;
    console.info('[update] reloading into the new version');
    location.reload();
  };
  sw.addEventListener('message', (e) => {
    if (e.data?.type === 'page-updated') { updateReady = true; reloadIfIdle(true); }
  });
  sw.addEventListener('controllerchange', () => {
    if (!hadController) return; // first install, already running the latest code
    updateReady = true; reloadIfIdle(true);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    reloadIfIdle(false);
    sw.getRegistration().then((r) => r?.update()).catch(() => {});
    // Ask the worker to compare the page too, as it does on a launch.
    sw.controller?.postMessage({ type: 'check-page' });
  });
}

async function boot() {
  let cfg: Record<string, string>;
  try { cfg = await loadConfig(); } catch {
    showGate('Connect to the internet to set this up the first time.');
    return;
  }
  const app = initializeApp(cfg);
  auth = initializeAuth(app, { persistence: indexedDBLocalPersistence });
  db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });
  if (DEV) {
    connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', 8080);
  } else if ('serviceWorker' in navigator) {
    watchForUpdates();
  }
  wireUi();
  // A device that has joined before shows its lists and takes the mic at once, from
  // the saved copy; sign-in finishes in the background (recording needs no sign-in,
  // only sending does, and api() waits for it).
  if (localStorage.getItem('member') === '1') start();

  onAuthStateChanged(auth, async (user) => {
    mark('auth');
    if (!user) {
      localStorage.removeItem('member'); localStorage.removeItem('snap');
      try { await signInAnonymously(auth); } catch { showGate('Connect to the internet to set this up the first time.'); }
      return;
    }
    // A device that has joined before starts straight from the local cache,
    // online or not; membership is re-checked in the background.
    if (localStorage.getItem('member') === '1') start();
    try {
      const res = await user.getIdTokenResult(localStorage.getItem('member') !== '1');
      if (res.claims.fam === true) {
        me = String(res.claims.who || 'Family');
        localStorage.setItem('who', me);
        localStorage.setItem('member', '1');
        start();
      } else {
        localStorage.removeItem('member'); localStorage.removeItem('snap');
        // A code in the address signs this device in at once, in Safari or from the Home Screen.
        const code = codeFromHash();
        if (code) redeem(user, code); else showGate();
      }
    } catch { if (localStorage.getItem('member') !== '1') showGate(); }
  });
}

const isStandalone = () => DEV || (navigator as any).standalone === true || matchMedia('(display-mode: standalone)').matches;
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
// iOS opens a Home Screen icon at the manifest's start_url ("/"), which drops the code. With
// a code in the address, take the manifest away so the icon opens at this exact address
// (the apple-* meta tags still make it a full-screen app with the right name and icon).
if (/code=/.test(location.hash) && !isStandalone()) document.querySelector('link[rel="manifest"]')?.remove();
// A link opened in a tab that already shows the app only changes the hash: start again with it.
addEventListener('hashchange', () => { if (codeFromHash() && localStorage.getItem('member') !== '1') location.reload(); });

function codeFromHash(): string {
  const m = /code=([A-Za-z0-9-]{8,20})/.exec(location.hash);
  return m ? m[1].toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
}

// ---------- gate ----------
function showGate(message = '') {
  started = false;
  $('app').classList.remove('loading');
  $('main').hidden = true;
  $('gate').hidden = false;
  $('gate-error').textContent = message;
  const code = codeFromHash();
  if (isIos() && !isStandalone()) {
    $('gate-install').hidden = false;
    if (code) {
      $('gate-code-show').hidden = false;
      $('gate-code-show').textContent = code.match(/.{1,4}/g)!.join('-');
    }
  } else if (code) {
    $<HTMLInputElement>('gate-code').value = code.match(/.{1,4}/g)!.join('-');
  }
}

async function redeem(user: User, code: string) {
  const btn = $('gate-form').querySelector('button') as HTMLButtonElement;
  btn.disabled = true;
  $('gate-error').textContent = '';
  try {
    const out = await api('/redeem', { code });
    me = out.name;
    localStorage.setItem('who', me);
    await user.getIdToken(true); // pick up the new membership claim
    localStorage.setItem('member', '1');
    // In Safari the code stays in the address, so that Add to Home Screen carries it to the
    // icon, whose storage is separate and needs its own sign-in.
    if (isStandalone()) history.replaceState(null, '', location.pathname);
    start();
  } catch (err: any) {
    showGate(err?.message || 'Could not join. Check the code and try again.');
  } finally { btn.disabled = false; }
}

const apiGet = (path: string) => api(path, undefined, 'GET');
async function api(path: string, body: unknown, method = 'POST'): Promise<any> {
  await auth.authStateReady();
  if (!auth.currentUser) throw new Error('Not signed in yet. Try again in a moment.');
  const token = await auth.currentUser.getIdToken();
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch { throw new Error('No connection. Try again in a moment.'); }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || 'Something went wrong.');
  return json;
}

// ---------- data ----------
// A copy of the lists in localStorage, drawn at launch before Firestore (which waits
// for sign-in) has answered. The same data Firestore already keeps on the device.
function saveSnapshot() {
  try {
    localStorage.setItem('snap', JSON.stringify({ items: [...items.values()], vendors: [...vendors.values()] }));
  } catch { /* full: the next launch just waits for Firestore */ }
}
function restoreSnapshot() {
  try {
    const s = JSON.parse(localStorage.getItem('snap') || 'null');
    if (!s || items.size) return;
    for (const i of s.items || []) items.set(i.id, i);
    for (const v of s.vendors || []) vendors.set(v.id, v);
  } catch { /* ignore a bad copy */ }
}

function start() {
  if (started) return;
  started = true;
  $('app').classList.remove('loading');
  $('gate').hidden = true;
  $('main').hidden = false;
  $('install-tip').hidden = !(isIos() && !isStandalone());
  restoreSnapshot();
  selectTab(current);
  mark('shown');
  onSnapshot(collection(db, 'items'), { includeMetadataChanges: true }, (snap) => {
    items.clear();
    snap.forEach((d) => items.set(d.id, { ...(d.data() as ItemData), id: d.id, pending: d.metadata.hasPendingWrites }));
    fromCache = snap.metadata.fromCache;
    mark(fromCache ? 'cache' : 'live');
    saveSnapshot();
    render();
  }, (err) => {
    if (err.code === 'permission-denied') {
      localStorage.removeItem('member'); localStorage.removeItem('snap');
      auth.currentUser?.getIdToken(true).catch(() => {});
      showGate('This device is no longer signed in. Enter an invite code.');
    }
  });
  onSnapshot(collection(db, 'vendors'), (snap) => {
    vendors.clear();
    snap.forEach((d) => {
      const v = d.data();
      if (v.name) vendors.set(d.id, { id: d.id, name: v.name, location: v.location || '', kinds: v.kinds || [], updatedAt: v.updatedAt || 0 });
    });
    saveSnapshot();
    render();
  }, () => {});
  // The people an item can be for (the names on live invites).
  apiGet('/me').then((out) => {
    if (Array.isArray(out.family)) { family = out.family; localStorage.setItem('family', JSON.stringify(family)); }
  }).catch(() => {});
}

// Finds or creates the vendor called `name`, updates its location when one is given,
// and, with `kind`, makes it the family's usual one for that kind. Returns its id.
function saveVendor(nameRaw: string, locationRaw = '', kindRaw = ''): string {
  const name = clean(nameRaw, LIMITS.vendorName);
  if (!name) return '';
  const id = vendorId(name);
  const old = vendors.get(id);
  const location = clean(locationRaw, LIMITS.vendorLocation) || old?.location || '';
  const kind = clean(kindRaw, LIMITS.kind).toLowerCase();
  const kinds = [...(old?.kinds || [])];
  if (kind && !kinds.some((k) => kindKey(k) === kindKey(kind))) kinds.push(kind);
  const changed = !old || old.location !== location || old.kinds.length !== kinds.length || old.name !== name;
  if (changed) {
    const v = { id, name, location, kinds: kinds.slice(0, LIMITS.kinds), updatedAt: Date.now() };
    vendors.set(id, v);
    report(setDoc(doc(db, 'vendors', id), { name, location, kinds: v.kinds, updatedAt: v.updatedAt, updatedBy: me }));
  }
  return id;
}

function vendorOptions(): HTMLDataListElement {
  const names = el('datalist'); names.id = 'vendor-names';
  names.append(...[...vendors.values()].sort((a, b) => a.name.localeCompare(b.name)).map((v) => { const o = el('option'); o.value = v.name; return o; }));
  return names;
}

const ref = (id: string) => doc(db, 'items', id);
const strip = ({ id, pending, ...data }: Item): ItemData => data;
const report = (p: Promise<unknown>) => p.catch((e) => { console.error(e); toast('Could not save that.'); });

function addItem(input: { list: ListName; title: string; note?: string; due?: string; who?: string; vendor?: string }, source = 'app'): Item | null {
  const n = normalizeInput(input);
  if (n.error || !n.value) return null;
  n.value.title = n.value.title.charAt(0).toUpperCase() + n.value.title.slice(1); // "apples" and "Apples" look alike on the list
  const id = itemId(n.value.list, n.value.title);
  const existing = items.get(id);
  const data: ItemData = mergeAdd(existing ? strip(existing) : null, n.value, Date.now(), me, source);
  report(setDoc(ref(id), data));
  return { ...data, id, pending: true };
}

function setDone(item: Item, done: boolean) {
  report(updateDoc(ref(item.id), { done, doneAt: done ? Date.now() : 0, doneBy: done ? me : '', updatedAt: Date.now() }));
}

function removeItem(item: Item) {
  report(deleteDoc(ref(item.id)));
  toast(`Deleted ${item.title}`, () => report(setDoc(ref(item.id), strip(item))));
}

// Saves edits from the detail sheet. A new title or list means a new id.
function saveEdits(old: Item, list: ListName, titleRaw: string, note: string, due: string, who: string, vendor: string) {
  const title = clean(titleRaw, LIMITS.title) || old.title;
  note = clean(note, LIMITS.note);
  const newId = itemId(list, title);
  if (newId === old.id) {
    if (title === old.title && note === old.note && due === old.due && who === (old.who || '') && vendor === (old.vendor || '')) return;
    report(updateDoc(ref(old.id), { title, note, due, who, vendor, updatedAt: Date.now(), editedBy: me, editedSource: 'app' }));
    return;
  }
  const target = items.get(newId);
  const data: ItemData = target
    ? { ...strip(target), title, note: note || target.note, due: due || target.due, who: who || target.who || '', vendor: vendor || target.vendor || '', done: old.done && target.done, updatedAt: Date.now() }
    : { ...strip(old), list, title, key: keyOf(title), note, due, who, vendor, updatedAt: Date.now() };
  const batch = writeBatch(db);
  batch.delete(ref(old.id));
  batch.set(ref(newId), data);
  report(batch.commit());
}

// ---------- rendering ----------
function todayIso(offsetDays = 0): string {
  const d = new Date(Date.now() + offsetDays * 86400e3);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function dueLabel(due: string): { text: string; late: boolean } {
  const today = todayIso();
  if (due < today) return { text: `Was ${shortDate(due)}`, late: true };
  if (due === today) return { text: 'Today', late: true };
  if (due === todayIso(1)) return { text: 'Tomorrow', late: false };
  return { text: shortDate(due), late: false };
}
function shortDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  const days = (d.getTime() - Date.now()) / 86400e3;
  return days > 0 && days < 6
    ? d.toLocaleDateString(undefined, { weekday: 'short' })
    : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function sortedOpen(list: ListName): Item[] {
  const open = [...items.values()].filter((i) => i.list === list && !i.done);
  if (list === 'todo') {
    return open.sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || b.addedAt - a.addedAt);
  }
  return open.sort((a, b) => b.addedAt - a.addedAt);
}

function row(item: Item): HTMLLIElement {
  const li = el('li', item.pending ? 'pending' : '');
  const main = button('row-main', '', () => {
    setDone(item, !item.done);
    if (!item.done) toast(`${DONE_WORD[item.list]}: ${item.title}`, () => setDone(item, false));
  });
  main.setAttribute('aria-label', `${item.done ? 'Put back' : 'Mark done'}: ${item.title}`);
  main.append(el('span', 'check'));
  const text = el('span', 'text', item.title);
  const v = item.vendor ? vendors.get(item.vendor) : undefined;
  const sub = [v ? `at ${v.name}` : '', item.note].filter(Boolean).join(' · ');
  if (sub) text.append(el('span', 'note', sub));
  main.append(text);
  if (item.who && !item.done) main.append(el('span', item.who === me ? 'tag who me' : 'tag who', item.who === me ? 'Me' : item.who));
  if (item.source?.startsWith('agent:') && !item.done) main.append(el('span', 'tag', `via ${item.source.slice(6)}`));
  else if (item.editedSource?.startsWith('agent:') && !item.done) main.append(el('span', 'tag', `edited via ${item.editedSource.slice(6)}`));
  if (item.due && !item.done) {
    const d = dueLabel(item.due);
    main.append(el('span', d.late ? 'tag late' : 'tag', d.text));
  }
  const more = button('more', '···', () => openDetails(item));
  more.setAttribute('aria-label', `Details for ${item.title}`);
  li.append(main, more);
  return li;
}

function render() {
  if (!started) return;
  for (const l of LISTS as ListName[]) {
    const n = [...items.values()].filter((i) => i.list === l && !i.done).length;
    $(`count-${l}`).textContent = n ? String(n) : '';
  }
  const open = sortedOpen(current);
  $('open-list').replaceChildren(...open.map(row));

  const cutoff = Date.now() - DONE_WINDOW[current];
  const done = [...items.values()]
    .filter((i) => i.list === current && i.done && i.doneAt > cutoff)
    .sort((a, b) => b.doneAt - a.doneAt).slice(0, 40);
  $('done-list').replaceChildren(...done.map(row));
  $('done-head').hidden = !done.length;
  $('done-head').textContent = current === 'shopping' ? 'Got it' : 'Done';

  $('empty').hidden = open.length > 0;
  $('empty').textContent = current === 'shopping' ? 'Nothing to buy.' : 'Nothing to do.';

  renderUsual();
  renderSuggest();
  const offline = !navigator.onLine;
  const waiting = [...items.values()].some((i) => i.pending);
  $('status').hidden = !(offline || (fromCache && waiting));
  $('status').textContent = waiting ? 'Offline. Your changes are saved here and will sync.' : 'Offline. Showing the last synced list.';
}

// Finished items ranked by how often they come back: the "usual" one-tap chips.
function usualItems(): Item[] {
  return [...items.values()]
    .filter((i) => i.list === current && i.done)
    .sort((a, b) => (b.count || 1) - (a.count || 1) || b.doneAt - a.doneAt);
}
function renderUsual() {
  const input = $<HTMLInputElement>('add-input');
  const top = input.value.trim() ? [] : usualItems().slice(0, 14);
  $('usual').hidden = !top.length;
  $('usual').replaceChildren(...top.map((i) => {
    const b = button('', i.title, () => { addItem({ list: i.list, title: i.title }); });
    return b;
  }));
}

function renderSuggest() {
  const input = $<HTMLInputElement>('add-input');
  const raw = input.value.trim();
  const box = $('suggest');
  if (!raw) { box.hidden = true; box.replaceChildren(); return; }
  const q = keyOf(raw);
  const pool = [...items.values()].filter((i) => i.list === current && q && i.key?.includes(q) && i.key !== q);
  pool.sort((a, b) =>
    Number(b.key.startsWith(q)) - Number(a.key.startsWith(q))
    || Number(a.done ? 0 : 1) - Number(b.done ? 0 : 1)
    || (b.count || 1) - (a.count || 1));
  const rows: HTMLElement[] = pool.slice(0, 5).map((i) => {
    const b = el('button', i.done ? '' : 'on-list');
    b.type = 'button';
    b.append(el('span', 's-title', i.title), el('span', 's-meta', i.done ? (i.note || '') : 'on the list'));
    keepKeyboard(b, () => {
      if (i.done) addItem({ list: i.list, title: i.title });
      else toast(`${i.title} is already on the list`);
      input.value = '';
      render();
    });
    return b;
  });
  box.hidden = !rows.length;
  box.replaceChildren(...rows);
}

// Tapping a suggestion must not dismiss the iPhone keyboard.
function keepKeyboard(b: HTMLElement, onTap: () => void) {
  b.addEventListener('pointerdown', (e) => e.preventDefault());
  b.addEventListener('click', onTap);
}

function selectTab(list: ListName) {
  current = list;
  localStorage.setItem('tab', list);
  document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.list === list));
  $<HTMLInputElement>('add-input').placeholder = 'Type, or hold the mic and say it…';
  $('scroll').scrollTop = 0;
  render();
}

// ---------- toast ----------
let toastTimer = 0;
function toast(message: string, undo?: () => void) {
  const t = $('toast');
  clearTimeout(toastTimer);
  const kids: HTMLElement[] = [el('span', '', message)];
  if (undo) kids.push(button('', 'Undo', () => { undo(); t.hidden = true; }));
  t.replaceChildren(...kids);
  t.hidden = false;
  toastTimer = window.setTimeout(() => { t.hidden = true; }, undo ? 5000 : 2500);
}

// ---------- sheets ----------
let onSheetClose: (() => void) | null = null;
function openSheet(content: HTMLElement[], onClose?: () => void) {
  $('sheet').replaceChildren(...content);
  $('sheet').hidden = false;
  $('backdrop').hidden = false;
  onSheetClose = onClose || null;
}
function closeSheet(runClose = true) {
  const cb = onSheetClose;
  onSheetClose = null;
  $('sheet').hidden = true;
  $('backdrop').hidden = true;
  $('sheet').replaceChildren();
  if (runClose && cb) cb();
}

function field(labelText: string, input: HTMLElement): HTMLElement[] {
  const label = el('label', '', labelText);
  const id = `f-${labelText.toLowerCase().replace(/\W+/g, '-')}`;
  input.id = id;
  label.htmlFor = id;
  return [label, input];
}

function openDetails(item: Item) {
  let list: ListName = item.list;
  let deleted = false;
  const title = el('input'); title.type = 'text'; title.value = item.title; title.maxLength = LIMITS.title;
  const note = el('textarea'); note.value = item.note; note.maxLength = LIMITS.note;
  note.placeholder = item.list === 'shopping' ? 'Brand, size, how many, which store…' : 'Anything worth remembering…';
  // Who: anyone, or one of the family.
  let who = item.who || '';
  const whoRow = el('div', 'chips');
  const drawWho = () => whoRow.replaceChildren(...['', ...new Set([...family, ...(who ? [who] : [])])].map((n) => {
    const b = button(n === who ? 'chip on' : 'chip', n ? (n === me ? `Me (${n})` : n) : 'Anyone', () => { who = n; drawWho(); });
    return b;
  }));
  drawWho();
  // Where: a vendor, by name; its location belongs to the vendor and shows on every item linked to it.
  const linked = item.vendor ? vendors.get(item.vendor) : undefined;
  const vname = el('input'); vname.type = 'text'; vname.value = linked?.name || ''; vname.maxLength = LIMITS.vendorName;
  vname.placeholder = 'Store or business (optional)';
  vname.setAttribute('list', 'vendor-names');
  const vloc = el('input'); vloc.type = 'text'; vloc.value = linked?.location || ''; vloc.maxLength = LIMITS.vendorLocation;
  vloc.placeholder = 'Location (optional)';
  vname.addEventListener('change', () => {
    const v = vendors.get(vendorId(vname.value));
    if (v) vloc.value = v.location;
  });
  const names = vendorOptions();
  const due = el('input'); due.type = 'date'; due.value = item.due;
  const clear = button('btn', 'No date', () => { due.value = ''; });
  const dueRow = el('div', 'due-row'); dueRow.append(due, clear);

  const other: ListName = item.list === 'shopping' ? 'todo' : 'shopping';
  const move = button('btn', `Move to ${LABEL[other]}`, () => { list = other; closeSheet(); toast(`Moved to ${LABEL[other]}`); });
  const del = button('btn danger', 'Delete', () => { deleted = true; closeSheet(); removeItem(item); });
  const done = button('btn go', 'Done', () => closeSheet());
  const actions = el('div', 'sheet-row'); actions.append(move, del);
  const bottom = el('div', 'sheet-row'); bottom.append(done);

  const added = item.addedAt ? new Date(item.addedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
  const via = item.source?.startsWith('agent:') ? ` through the agent "${item.source.slice(6)}"` : item.source === 'voice' ? ' by voice' : '';
  const edited = item.editedSource?.startsWith('agent:') ? ` Last changed through the agent "${item.editedSource.slice(6)}".` : item.editedBy ? ` Last changed by ${item.editedBy}.` : '';
  const meta = el('p', 'meta', `Added ${added}${item.addedBy ? ` by ${item.addedBy}` : ''}${via}. On the list ${item.count || 1} time${(item.count || 1) === 1 ? '' : 's'}.${edited}`);

  openSheet(
    [...field('Item', title), ...field('Note', note), ...field('Due', dueRow), ...field('Who', whoRow),
      ...field('Where', vname), vloc, names, actions, bottom, meta],
    () => {
      if (deleted) return;
      const vendor = vname.value.trim() ? saveVendor(vname.value, vloc.value) : '';
      saveEdits(item, list, title.value, note.value, due.value, who, vendor);
    },
  );
}

// ---------- capture: one button for voice, one box for text ----------
// Hold the mic and talk, let go to file it; or tap once to start and again to stop.
// The server sorts what was said into items, lists, dates and places, and the items
// are added at once with an Undo. It stops to ask only when it needs the person
// (a kind of place with no usual place on file).
type VoiceState = 'idle' | 'starting' | 'recording' | 'sorting';
let voice: VoiceState = 'idle';
let rec: MediaRecorder | null = null;
let recStream: MediaStream | null = null;
let recChunks: Blob[] = [];
let recCancelled = false;
let stopWhenReady = false;
let pressedAt = 0;
let recLimit = 0;
const HOLD_MS = 400;

function setBar(text: string, cancel?: () => void) {
  const bar = $('rec-bar');
  if (!text) { bar.hidden = true; bar.replaceChildren(); return; }
  const kids: HTMLElement[] = [el('span', '', text)];
  if (cancel) kids.push(button('', 'Cancel', cancel));
  bar.replaceChildren(...kids);
  bar.hidden = false;
}

function setVoice(state: VoiceState) {
  voice = state;
  const mic = $('mic');
  mic.classList.toggle('rec', state === 'starting' || state === 'recording');
  mic.classList.toggle('busy', state === 'sorting');
  mic.setAttribute('aria-label', state === 'recording' ? 'Finish recording' : 'Add by voice');
  if (state === 'idle') setBar('');
  else if (state === 'sorting') setBar('Sorting…');
  else setBar('Listening… let go, or tap the mic, when done.', cancelVoice);
}

async function startVoice() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    toast('Use the microphone on the keyboard instead.');
    $('add-input').focus();
    return;
  }
  recCancelled = false;
  stopWhenReady = false;
  setVoice('starting');
  let stream: MediaStream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch {
    setVoice('idle');
    toast('Microphone is blocked. Use the keyboard microphone.');
    return;
  }
  if (recCancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
  recStream = stream;
  const mime = ['audio/mp4', 'audio/webm'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
  const r = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 48000 } : undefined);
  rec = r;
  recChunks = [];
  r.ondataavailable = (e) => { if (e.data.size) recChunks.push(e.data); };
  r.onstop = () => finishVoice(r.mimeType || mime || 'audio/mp4');
  r.start();
  setVoice('recording');
  navigator.vibrate?.(15);
  recLimit = window.setTimeout(stopVoice, 90_000);
  if (stopWhenReady) stopVoice();
}

function stopVoice() {
  if (voice === 'starting') { stopWhenReady = true; return; }
  if (voice === 'recording' && rec?.state === 'recording') rec.stop();
}

function cancelVoice() {
  recCancelled = true;
  if (rec?.state === 'recording') rec.stop();
  else { recStream?.getTracks().forEach((t) => t.stop()); setVoice('idle'); }
}

async function finishVoice(mime: string) {
  clearTimeout(recLimit);
  recStream?.getTracks().forEach((t) => t.stop());
  recStream = null;
  rec = null;
  if (recCancelled) { setVoice('idle'); return; }
  const blob = new Blob(recChunks, { type: mime });
  if (blob.size < 1500) { setVoice('idle'); toast('Did not catch anything. Hold the mic while you talk.'); return; }
  setVoice('sorting');
  try {
    const audio = await toBase64(blob);
    const out = await api('/capture', { audio, mime: blob.type, list: current });
    setVoice('idle');
    fileProposals(out.transcript, out.items, 'voice');
  } catch (err: any) { setVoice('idle'); toast(err?.message || 'Could not understand that.'); }
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] || '');
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function captureText(text: string) {
  setBar('Sorting…');
  try {
    const out = await api('/capture', { text, list: current });
    setBar('');
    fileProposals('', out.items, 'app');
  } catch {
    // Offline, over the day's limit, or the service is down: split on commas here and carry on.
    setBar('');
    const parts = splitLocal(text);
    parts.forEach((title) => addItem({ list: current, title }));
    toast(`Added ${parts.length} item${parts.length === 1 ? '' : 's'} to ${LABEL[current]}`);
  }
}

// Adds proposals and returns an Undo that puts every touched item back as it was.
function commitProposals(proposals: Proposal[], source: string): () => void {
  const touched: { id: string; before: Item | undefined }[] = [];
  for (const p of proposals) {
    const kind = p.place_kind || '';
    let vendor = p.vendor || '';
    // A business the person typed or named becomes (or updates) a vendor record. It becomes
    // the usual one for the kind when they answered the question, or when none was on file.
    if (p.vendor_name && (p.asked || !vendor)) {
      const hasUsual = [...vendors.values()].some((v) => v.kinds.some((k) => kindKey(k) === kindKey(kind)));
      vendor = saveVendor(p.vendor_name, p.vendor_location || '', p.asked || !hasUsual ? kind : '');
    }
    const id = itemId(p.list, p.title);
    const before = items.get(id);
    if (addItem({ list: p.list, title: p.title, note: p.note, due: p.due, who: p.who || '', vendor }, source)) {
      touched.push({ id, before: before ? { ...before } : undefined });
    }
  }
  return () => touched.forEach(({ id, before }) => report(before ? setDoc(ref(id), strip(before)) : deleteDoc(ref(id))));
}

function addedMessage(proposals: Proposal[]): string {
  if (proposals.length === 1) {
    const p = proposals[0];
    const when = p.due ? `, ${dueLabel(p.due).text.toLowerCase()}` : '';
    const at = p.vendor_name ? ` at ${p.vendor_name}` : '';
    return `${p.title}${at}${when} → ${LABEL[p.list]}`;
  }
  const lists = [...new Set(proposals.map((p) => LABEL[p.list]))].join(' and ');
  return `Added ${proposals.length} to ${lists}: ${proposals.map((p) => p.title).join(', ')}`;
}

function fileProposals(transcript: string, proposals: Proposal[], source: string) {
  if (!proposals.length) { toast(transcript ? `Nothing to add from “${transcript}”` : 'Nothing to add from that.'); return; }
  if (proposals.some((p) => p.place_kind && !p.vendor_name)) { showProposals(transcript, proposals, source); return; }
  toast(addedMessage(proposals), commitProposals(proposals, source));
}

const DATE_WORDS = /\b(today|tonight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|next week)\b/i;
const wordCount = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
// Typed text: one word, or something already on either list ("paper towels"), is
// added at once; "buy X" goes straight to shopping; anything else is sorted by the
// server so that "call the dentist" lands on To do whichever tab is open.
function quickAdd(raw: string): { list: ListName; title: string } | null {
  if (/[,;]/.test(raw)) return null;
  const known = [...items.values()].filter((i) => i.key === keyOf(raw)).sort((a, b) => Number(a.done) - Number(b.done))[0];
  if (known) return { list: known.list, title: known.title };
  if (wordCount(raw) === 1) return { list: current, title: raw };
  const buy = /^(?:buy|get more|get some|pick up some)\s+(?:some\s+|more\s+)?(.+)$/i.exec(raw);
  if (buy && !DATE_WORDS.test(raw) && !/\b(at|from)\b/i.test(buy[1]) && wordCount(buy[1]) <= 3) return { list: 'shopping', title: buy[1] };
  return null;
}

const splitLocal = (text: string): string[] =>
  text.split(/[,;\n]/).map((s) => clean(s, LIMITS.title)).filter(Boolean).slice(0, LIMITS.captureItems);

// The place line under a proposal. A kind of business with no usual vendor on file
// asks which one the family uses (and where it is); a known one can be changed.
// Either answer is remembered as the usual one for that kind when the item is added.
function placeEditor(p: Proposal): HTMLElement | null {
  const kind = p.place_kind || '';
  if (!kind && !p.vendor_name) return null;
  const box = el('div', 'p-place');
  const ask = () => {
    const name = el('input');
    name.type = 'text'; name.maxLength = LIMITS.vendorName; name.value = p.vendor_name || '';
    name.placeholder = 'Name, or leave blank';
    name.setAttribute('aria-label', kind ? `Which ${kind} do you use?` : 'Where');
    name.setAttribute('list', 'vendor-names');
    const loc = el('input');
    loc.type = 'text'; loc.maxLength = LIMITS.vendorLocation; loc.placeholder = 'Location (optional)';
    loc.setAttribute('aria-label', 'Location');
    name.addEventListener('input', () => {
      p.vendor_name = clean(name.value, LIMITS.vendorName); p.vendor = ''; p.asked = true;
      const v = vendors.get(vendorId(name.value));
      if (v && !loc.value) loc.value = v.location;
      p.vendor_location = loc.value;
    });
    loc.addEventListener('input', () => { p.vendor_location = clean(loc.value, LIMITS.vendorLocation); p.asked = true; });
    box.replaceChildren(el('span', 'p-ask', kind ? `Which ${kind} do you use?` : 'Where?'), name, loc);
    return name;
  };
  if (!p.vendor_name) { ask(); return box; }
  const v = p.vendor ? vendors.get(p.vendor) : undefined;
  const where = v?.location ? `${p.vendor_name}, ${v.location}` : p.vendor_name;
  const label = el('span', 'p-note', `at ${where}${p.place_from === 'usual' && kind ? ` (your usual ${kind})` : ''}`);
  const change = button('p-change', 'Change', () => { ask().focus(); });
  box.append(label, change);
  return box;
}

function showProposals(transcript: string, proposals: Proposal[], source: string) {
  if (!proposals.length) { closeSheet(false); toast('Nothing to add from that.'); return; }
  const list = el('ul', 'proposals');
  const names = vendorOptions();
  const add = button('btn go', '', () => {
    const undo = commitProposals(proposals, source);
    closeSheet(false);
    toast(addedMessage(proposals), undo);
  });
  const draw = () => {
    list.replaceChildren(...proposals.map((p, idx) => {
      const li = el('li');
      const which = button(`p-list ${p.list}`, LABEL[p.list], () => { p.list = p.list === 'shopping' ? 'todo' : 'shopping'; draw(); });
      const text = el('span', 'p-text', p.title);
      const extra = [p.who ? (p.who === me ? 'me' : p.who) : '', p.note, p.due ? `due ${dueLabel(p.due).text}` : ''].filter(Boolean).join(' · ');
      if (extra) text.append(el('span', 'p-note', extra));
      const where = placeEditor(p);
      if (where) text.append(where);
      const x = button('p-x', '×', () => { proposals.splice(idx, 1); if (!proposals.length) closeSheet(false); else draw(); });
      x.setAttribute('aria-label', `Leave out ${p.title}`);
      li.append(which, text, x);
      return li;
    }));
    add.textContent = `Add ${proposals.length} item${proposals.length === 1 ? '' : 's'}`;
  };
  draw();
  const rowEl = el('div', 'sheet-row');
  rowEl.append(button('btn', 'Cancel', () => closeSheet(false)), add);
  const head: HTMLElement[] = [el('h3', '', 'Add these?')];
  if (transcript) head.push(el('p', 'transcript', `“${transcript}”`));
  openSheet([...head, list, names, rowEl]);
}

// ---------- wiring ----------
let wired = false;
function wireUi() {
  if (wired) return;
  wired = true;
  const input = $<HTMLInputElement>('add-input');

  $('gate-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $<HTMLInputElement>('gate-code').value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length < 8) { $('gate-error').textContent = 'Enter the whole code.'; return; }
    if (auth.currentUser) redeem(auth.currentUser, code);
    else $('gate-error').textContent = 'Still connecting. Try again in a moment.';
  });

  $('add-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const raw = input.value.trim();
    if (!raw) { input.focus(); return; }
    const quick = quickAdd(raw);
    if (!quick) { input.value = ''; render(); captureText(raw); return; }
    addItem(quick);
    if (quick.list !== current) toast(`${quick.title.charAt(0).toUpperCase()}${quick.title.slice(1)} → ${LABEL[quick.list]}`);
    input.value = '';
    input.focus();
    render();
  });
  input.addEventListener('input', () => { renderSuggest(); renderUsual(); });
  $('add-btn').addEventListener('pointerdown', (e) => e.preventDefault());
  const mic = $('mic');
  mic.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (voice === 'idle') { pressedAt = Date.now(); startVoice(); }
    else if (voice === 'starting' || voice === 'recording') { pressedAt = 0; stopVoice(); }
  });
  // Held down: letting go files it. A quick tap leaves it listening until the next tap.
  const release = () => {
    if (pressedAt && Date.now() - pressedAt > HOLD_MS && (voice === 'starting' || voice === 'recording')) stopVoice();
    pressedAt = 0;
  };
  mic.addEventListener('pointerup', release);
  mic.addEventListener('pointercancel', release);
  mic.addEventListener('contextmenu', (e) => e.preventDefault());
  document.querySelectorAll<HTMLButtonElement>('#tabs button').forEach((b) =>
    b.addEventListener('click', () => selectTab(b.dataset.list as ListName)));
  $('backdrop').addEventListener('click', () => closeSheet());
  addEventListener('online', render);
  addEventListener('offline', render);
  // Refresh "Today / Tomorrow" labels and the done window when the app comes back to the front.
  document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
}

boot();
