// Pure rules shared by the server (functions/) and the phone app (web/).
// No imports: this file must run unchanged in Node and in the browser.

export const LISTS = ['shopping', 'todo'];
export const LIMITS = {
  title: 120, note: 500, who: 40, vendorName: 80, vendorLocation: 200, kind: 40, kinds: 10,
  captureText: 2000, captureItems: 30, vendors: 100,
};
export const ITEM_FIELDS = [
  'list', 'title', 'key', 'note', 'due', 'who', 'vendor', 'done', 'doneAt', 'doneBy',
  'addedAt', 'addedBy', 'source', 'count', 'updatedAt',
];

// Control characters, zero-width characters and bidi overrides are removed:
// they have no use in a shopping list and are a classic way to hide text
// from the person reading the list while a model still sees it.
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

export function clean(value, max) {
  return String(value ?? '').replace(HIDDEN, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function keyOf(title) {
  const t = clean(title, LIMITS.title).toLowerCase();
  const k = t.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
  return k || t;
}

// cyrb53: small, fast, synchronous string hash. Collisions are negligible
// for the few hundred items a household keeps.
function hash53(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

// One document per (list, normalized title). "Milk" added again next week
// re-opens the same document, which is what makes type-ahead and history work
// and makes adding idempotent across phones and agents.
export function itemId(list, title) {
  return `${list}-${hash53(keyOf(title)).toString(36)}`;
}

// Vendors: the businesses the family uses, each with a name, a location and the
// kinds of business it is the family's usual one for ("dry cleaner"). An item's
// "where" is a link to one vendor, so fixing a vendor's location fixes every item.
// One document per normalized name, so "Elm Street Cleaners" said twice is one vendor.
export function vendorId(name) {
  return `v-${hash53(keyOf(clean(name, LIMITS.vendorName))).toString(36)}`;
}
export const validVendorId = (id) => id === '' || /^v-[a-z0-9]{1,16}$/.test(String(id));
// "Dry cleaners", "dry cleaner" and "Dry-cleaner" are one kind.
export function kindKey(kind) {
  return keyOf(clean(kind, LIMITS.kind)).replace(/ies$/, 'y').replace(/([^s])s$/, '$1');
}
// The family's usual vendor for a kind: the most recently updated one that lists it.
export function usualVendor(vendors, kind) {
  const k = kindKey(kind);
  if (!k) return null;
  return vendors.filter((v) => (v.kinds || []).some((x) => kindKey(x) === k))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] || null;
}

export function validDue(due) {
  if (due === '' || due == null) return true;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return false;
  const d = new Date(`${due}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === due;
}

// Normalizes untrusted input for a new item. Returns { error } or { value }.
export function normalizeInput(input) {
  const list = input?.list;
  if (!LISTS.includes(list)) return { error: `list must be one of: ${LISTS.join(', ')}` };
  const title = clean(input.title, LIMITS.title);
  if (!title) return { error: 'title is required' };
  const note = clean(input.note, LIMITS.note);
  const due = input.due == null ? '' : String(input.due);
  if (!validDue(due)) return { error: 'due must be YYYY-MM-DD' };
  const who = clean(input.who, LIMITS.who);
  const vendor = input.vendor == null ? '' : String(input.vendor);
  if (!validVendorId(vendor)) return { error: 'vendor must be a vendor id' };
  return { value: { list, title, note, due, who, vendor } };
}

// The document that results from adding `input` when `existing` (or null) is
// what the store holds. Adding an open item again changes nothing but a new
// note or due date; adding a finished item re-opens it.
export function mergeAdd(existing, input, now, who, source) {
  if (!existing) {
    return {
      list: input.list, title: input.title, key: keyOf(input.title),
      note: input.note || '', due: input.due || '', who: input.who || '', vendor: input.vendor || '',
      done: false, doneAt: 0, doneBy: '',
      addedAt: now, addedBy: who, source, count: 1, updatedAt: now,
    };
  }
  if (!existing.done) {
    const note = input.note || existing.note || '';
    const due = input.due || existing.due || '';
    const who2 = input.who || existing.who || '';
    const vendor = input.vendor || existing.vendor || '';
    // Whoever changes the note, date, who or where of someone else's item is recorded.
    const edited = note !== (existing.note || '') || due !== (existing.due || '')
      || who2 !== (existing.who || '') || vendor !== (existing.vendor || '');
    return {
      ...existing, note, due, who: who2, vendor, updatedAt: now,
      ...(edited ? { editedBy: who, editedSource: source } : {}),
    };
  }
  return {
    ...existing,
    title: input.title,
    note: input.note || existing.note || '',
    due: input.due || '',
    who: input.who || '',
    vendor: input.vendor || existing.vendor || '',
    done: false, doneAt: 0, doneBy: '',
    addedAt: now, addedBy: who, source,
    count: (existing.count || 1) + 1, updatedAt: now,
    editedBy: '', editedSource: '',
  };
}

// Fallback splitter for when the language model is unavailable: commas,
// semicolons, new lines and the word "and". Everything lands on `list`.
export function naiveSplit(text, list = 'shopping') {
  return clean(text, LIMITS.captureText)
    .split(/[,;\n]|\band\b/i)
    .map((s) => clean(s.trim().replace(/^(some|a|an|the)\s+/i, ''), LIMITS.title))
    .filter(Boolean)
    .slice(0, LIMITS.captureItems)
    .map((title) => ({ list, title, note: '', due: '', who: '', vendor: '' }));
}

// check: read, add, and check items off or on again; no edits, no deletes.
export const SCOPES = { read: 1, add: 2, check: 3, write: 4 };

// Can a caller with `scope` over `lists` do an action needing `need` on `list`?
export function allowed(caller, need, list) {
  if (!caller || !SCOPES[caller.scope] || SCOPES[caller.scope] < SCOPES[need]) return false;
  return !list || (caller.lists || []).includes(list);
}
