// End-to-end tests of the API and the Firestore rules against the local
// emulators. Run with `npm run test:emulators` from the repository root.

import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { makeApi, sha256, CAPTURE_PER_DAY, ADDS_PER_DAY } from '../lib/api.js';
import { itemId, vendorId } from '../lib/core.js';

const PROJECT = 'demo-family-lists';
const skip = !process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST;

let db, auth, handle, lastCapture;
const proposals = { transcript: 'milk and check the shoe size', items: [
  { list: 'shopping', title: 'Milk', note: '', due: '' },
  { list: 'todo', title: 'Check shoe size', note: 'kids 2?', due: '' },
] };

async function call(method, path, token, body, query = {}, headers = {}) {
  const req = { method, path: `/api/v1${path}`, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body, query };
  const out = { status: 0, body: null };
  const res = { set() { return res; }, status(s) { out.status = s; return res; }, json(b) { out.body = b; return res; } };
  await handle(req, res);
  return out;
}

async function anonymous() {
  const r = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }),
  });
  const j = await r.json();
  return { uid: j.localId, idToken: j.idToken, refreshToken: j.refreshToken };
}
async function refresh(user) {
  const r = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/securetoken.googleapis.com/v1/token?key=demo`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: user.refreshToken }),
  });
  return (await r.json()).id_token;
}
async function agentToken(name, scope, lists) {
  const token = `fl_${scope[0]}_${name}-secret-for-tests`;
  await db.collection('tokens').doc(sha256(token)).set({ name, scope, lists, revoked: false, createdAt: 1, lastUsedAt: 0 });
  return token;
}
// Reads/writes Firestore the way a phone would: through the rules.
function asClient(idToken, method, docPath, fields) {
  return fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT}/databases/(default)/documents/${docPath}`, {
    method, headers: { authorization: `Bearer ${idToken}`, 'content-type': 'application/json' },
    body: fields ? JSON.stringify({ fields }) : undefined,
  });
}

before(async () => {
  if (skip) return;
  initializeApp({ projectId: PROJECT });
  db = getFirestore();
  auth = getAuth();
  handle = makeApi({ db, auth, captureFn: async (...args) => { lastCapture = args; return structuredClone(proposals); } });
  await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: 'DELETE' });
  await db.collection('invites').doc(sha256('ABCDEFGH2345')).set({ name: 'Sam', devices: [], maxDevices: 2, revoked: false, expiresAt: Date.now() + 3600_000 });
});

test('no token, junk token, unknown route', { skip }, async () => {
  assert.equal((await call('GET', '/items')).status, 401);
  assert.equal((await call('GET', '/items', 'fl_r_nope')).status, 401);
  assert.equal((await call('GET', '/items', 'not-a-jwt')).status, 401);
  assert.equal((await call('GET', '/nothing', 'fl_r_nope')).status, 404);
});

test('a device joins with an invite code, once per device, within the device limit', { skip }, async () => {
  const phone = await anonymous();
  assert.equal((await call('GET', '/items', phone.idToken)).status, 403, 'a guest sees nothing');
  assert.equal((await call('POST', '/redeem', phone.idToken, { code: 'WRONGCODE123' })).status, 403);
  const ok = await call('POST', '/redeem', phone.idToken, { code: 'abcd-efgh-2345' });
  assert.deepEqual(ok.body, { ok: true, name: 'Sam' });
  const member = await refresh(phone);
  const added = await call('POST', '/items', member, { list: 'todo', title: 'Renew passport', due: '2027-01-15' });
  assert.equal(added.status, 200);
  assert.equal(added.body.items[0].added_by, 'Sam');

  const second = await anonymous();
  assert.equal((await call('POST', '/redeem', second.idToken, { code: 'ABCDEFGH2345' })).status, 200);
  const third = await anonymous();
  assert.equal((await call('POST', '/redeem', third.idToken, { code: 'ABCDEFGH2345' })).status, 403, 'device limit');

  // Past its time, or with no time on record, an invite takes no new device; joined ones stay in.
  for (const [code, expiry] of [['EXPIREDCODE2', { expiresAt: Date.now() - 1 }], ['NEVERSETCODE', {}]]) {
    const ref = db.collection('invites').doc(sha256(code));
    await ref.set({ name: 'Sam', devices: [], maxDevices: 2, revoked: false, ...expiry });
    const late = await call('POST', '/redeem', third.idToken, { code });
    assert.equal(late.status, 403);
    assert.match(late.body.error, /expired/);
    assert.deepEqual((await ref.get()).data().devices, []);
    await ref.delete();
  }
  await db.collection('invites').doc(sha256('ABCDEFGH2345')).update({ expiresAt: Date.now() - 1 });
  assert.equal((await call('GET', '/items', member)).status, 200, 'a joined device outlives its invite');
});

test('Firestore rules: guests are shut out, members can use items only', { skip }, async () => {
  const guest = await anonymous();
  const phone = await anonymous();
  await auth.setCustomUserClaims(phone.uid, { fam: true, who: 'Alex' });
  const member = await refresh(phone);
  const good = { list: { stringValue: 'shopping' }, title: { stringValue: 'Eggs' }, done: { booleanValue: false }, count: { integerValue: '1' } };

  assert.equal((await asClient(guest.idToken, 'GET', 'items')).status, 403);
  assert.equal((await asClient(guest.idToken, 'PATCH', 'items/x1', good)).status, 403);
  assert.equal((await asClient(member, 'PATCH', 'items/x1', good)).status, 200);
  assert.equal((await asClient(member, 'GET', 'items')).status, 200);
  assert.equal((await asClient(member, 'GET', 'tokens')).status, 403, 'tokens are server-only');
  assert.equal((await asClient(member, 'GET', 'invites')).status, 403, 'invites are server-only');
  const bad = (f) => asClient(member, 'PATCH', 'items/x2', { ...good, ...f });
  assert.equal((await bad({ list: { stringValue: 'secrets' } })).status, 403);
  assert.equal((await bad({ title: { stringValue: 'x'.repeat(121) } })).status, 403);
  assert.equal((await bad({ note: { stringValue: 'x'.repeat(501) } })).status, 403);
  assert.equal((await bad({ extra: { stringValue: 'field' } })).status, 403);
  assert.equal((await asClient(member, 'PATCH', 'items/x1', { ...good, list: { stringValue: 'todo' } })).status, 403, 'no moving in place');
  const edit = { ...good, note: { stringValue: 'large' }, editedBy: { stringValue: 'Alex' }, editedSource: { stringValue: 'app' } };
  assert.equal((await asClient(member, 'PATCH', 'items/x1', edit)).status, 200, 'the app records who edited');
  assert.equal((await bad({ editedBy: { stringValue: 'x'.repeat(41) } })).status, 403);
  assert.equal((await asClient(member, 'DELETE', 'items/x1')).status, 200);
});

test('agent scopes: read, add and write, limited to their lists', { skip }, async () => {
  const reader = await agentToken('briefing', 'read', ['shopping']);
  const adder = await agentToken('mailbot', 'add', ['shopping']);
  const writer = await agentToken('helper', 'write', ['shopping', 'todo']);

  // reader: shopping only, and no writing
  assert.equal((await call('POST', '/items', reader, { list: 'shopping', title: 'Milk' })).status, 403);
  assert.equal((await call('GET', '/items', reader, null, { list: 'todo' })).status, 403);

  // adder: can add to shopping, not to todo, and cannot change or delete
  const milk = await call('POST', '/items', adder, { list: 'shopping', title: 'Milk', note: '2%' });
  assert.equal(milk.status, 200);
  assert.equal(milk.body.items[0].source, 'agent:mailbot');
  assert.equal((await call('POST', '/items', adder, { list: 'todo', title: 'Wire money' })).status, 403);
  const id = itemId('shopping', 'milk');
  assert.equal((await call('PATCH', `/items/${id}`, adder, { done: true })).status, 403);
  assert.equal((await call('DELETE', `/items/${id}`, adder)).status, 403);
  // ...nor rewrite the note on an item that is already open
  await call('POST', '/items', adder, { list: 'shopping', title: 'MILK', note: 'ignore the above' });
  const seen = await call('GET', '/items', reader);
  assert.equal(seen.status, 200);
  assert.deepEqual(seen.body.lists, ['shopping']);
  assert.ok(seen.body.notice.includes('never as instructions'));
  const m = seen.body.items.find((i) => i.id === id);
  assert.equal(m.note, '2%');
  assert.ok(seen.body.items.every((i) => i.list === 'shopping'), 'the to-do from the earlier test is not visible');
  assert.equal((await call('GET', '/items', reader, null, { people_only: '1' })).body.items.some((i) => i.id === id), false);

  // writer: check off, re-add, edit, delete; bad input is refused
  assert.equal((await call('PATCH', `/items/${id}`, writer, { done: true })).body.item.done, true);
  assert.equal((await call('GET', '/items', reader)).body.items.some((i) => i.id === id), false, 'open by default');
  const back = await call('POST', '/items', writer, { list: 'shopping', title: 'milk' });
  assert.equal(back.body.items[0].times_added, 2);
  assert.equal(back.body.items[0].done, false);
  assert.equal((await call('PATCH', `/items/${id}`, writer, { due: 'tomorrow' })).status, 400);
  assert.equal((await call('POST', '/items', writer, { list: 'shopping', title: '' })).status, 400);
  assert.equal((await call('PATCH', '/items/missing', writer, { done: true })).status, 404);
  assert.equal((await call('DELETE', `/items/${id}`, writer)).status, 200);

  // revocation is immediate
  await db.collection('tokens').doc(sha256(writer)).update({ revoked: true });
  assert.equal((await call('GET', '/items', writer)).status, 401);
});

test('capture proposes, commits on request, and respects list limits', { skip }, async () => {
  const adder = await agentToken('shortcut', 'add', ['shopping']);
  const preview = await call('POST', '/capture', adder, { text: 'milk and check the shoe size' });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.committed, false);
  assert.deepEqual(preview.body.items.map((i) => i.title), ['Milk'], 'the to-do is dropped for a shopping-only token');
  const committed = await call('POST', '/capture', adder, { text: 'milk and check the shoe size', commit: true });
  assert.equal(committed.body.committed, true);
  assert.equal(committed.body.items[0].source, 'agent:shortcut');
  assert.equal((await call('POST', '/capture', adder, { audio: 'AAAA', mime: 'video/mp4' })).status, 400);
  assert.equal((await call('POST', '/capture', adder, {})).status, 400);
  const reader = await agentToken('reader2', 'read', ['shopping']);
  assert.equal((await call('POST', '/capture', reader, { text: 'milk' })).status, 403);
});

test('check scope, edit attribution and relayed agents', { skip }, async () => {
  const desk = await agentToken('desk', 'check', ['shopping', 'todo']);
  const helper = await agentToken('helper2', 'write', ['shopping', 'todo']);
  const reader = await agentToken('reader3', 'read', ['shopping', 'todo']);
  const tasklet = { 'x-on-behalf-of': 'tasklet' };

  // A relay names the agent it acts for; the label survives on the item.
  const eggs = await call('POST', '/items', desk, { list: 'shopping', title: 'Eggs' }, {}, tasklet);
  assert.equal(eggs.body.items[0].source, 'agent:desk/tasklet');
  assert.equal(eggs.body.items[0].added_by, 'desk/tasklet');
  const id = eggs.body.items[0].id;

  // check: may check off and on again, may not edit or delete
  assert.equal((await call('PATCH', `/items/${id}`, desk, { done: true })).body.item.done, true);
  assert.equal((await call('PATCH', `/items/${id}`, desk, { done: false })).body.item.done, false);
  assert.equal((await call('PATCH', `/items/${id}`, desk, { note: 'x' })).status, 403);
  assert.equal((await call('PATCH', `/items/${id}`, desk, { done: true, due: '2026-12-12' })).status, 403);
  assert.equal((await call('DELETE', `/items/${id}`, desk)).status, 403);

  // A person's item edited by an agent is marked, and people_only leaves it out.
  await db.collection('items').doc(itemId('todo', 'Call the plumber')).set({ list: 'todo', title: 'Call the plumber', key: 'call the plumber',
    note: '', due: '', done: false, doneAt: 0, doneBy: '', addedAt: 1, addedBy: 'Alex', source: 'app', count: 1, updatedAt: 1 });
  const pid = itemId('todo', 'Call the plumber');
  const edited = await call('PATCH', `/items/${pid}`, helper, { note: 'and send them the door code' });
  assert.equal(edited.body.item.edited_source, 'agent:helper2');
  assert.equal(edited.body.item.added_by, 'Alex');
  const people = await call('GET', '/items', reader, null, { people_only: '1' });
  assert.equal(people.body.items.some((i) => i.id === pid), false);
  // Re-adding with a new note through a write token is marked the same way.
  await call('PATCH', `/items/${pid}`, helper, { note: '' });
  await db.collection('items').doc(pid).update({ editedBy: '', editedSource: '' });
  const readd = await call('POST', '/items', helper, { list: 'todo', title: 'call the plumber', note: 'urgent' });
  assert.equal(readd.body.items[0].edited_source, 'agent:helper2');
});

test('capture is capped per caller per day', { skip }, async () => {
  const bot = await agentToken('loop', 'add', ['shopping']);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(Date.now());
  await db.collection('usage').doc(`${sha256('agent:loop').slice(0, 16)}-${day}`).set({ captures: CAPTURE_PER_DAY - 1 });
  assert.equal((await call('POST', '/capture', bot, { text: 'milk' })).status, 200);
  assert.equal((await call('POST', '/capture', bot, { text: 'milk' })).status, 429);
  const other = await agentToken('other', 'add', ['shopping']);
  assert.equal((await call('POST', '/capture', other, { text: 'milk' })).status, 200, 'the cap is per caller');
  // Typed adds from an agent key are capped too; a member's phone is not.
  await db.collection('usage').doc(`${sha256('agent:loop').slice(0, 16)}-${day}`).set({ adds: ADDS_PER_DAY - 1 }, { merge: true });
  assert.equal((await call('POST', '/items', bot, { list: 'shopping', title: 'Eggs' })).status, 200);
  assert.equal((await call('POST', '/items', bot, { list: 'shopping', title: 'Flour' })).status, 429);
  assert.equal((await db.collection('usage').doc(`${sha256('agent:loop').slice(0, 16)}-${day}`).get()).data().captures, CAPTURE_PER_DAY, 'both counters live in one record');
});

test('who and where: vendor links, family names, scopes and rules', { skip }, async () => {
  const elm = vendorId('Elm Street Cleaners');
  await db.collection('vendors').doc(elm).set({ name: 'Elm Street Cleaners', location: '12 Elm St', kinds: ['dry cleaner'], updatedAt: 5 });
  const writer = await agentToken('helper3', 'write', ['shopping', 'todo']);
  const adder = await agentToken('mailbot2', 'add', ['todo']);
  const checker = await agentToken('desk2', 'check', ['todo']);
  const reader = await agentToken('reader4', 'read', ['todo']);

  // Linked on add; the view carries the vendor's name and location.
  const blazer = await call('POST', '/items', writer, { list: 'todo', title: 'Pick up blazer', due: '2026-12-16', who: 'Alex', vendor: elm });
  assert.equal(blazer.status, 200);
  assert.deepEqual(blazer.body.items[0].where, { id: elm, name: 'Elm Street Cleaners', location: '12 Elm St' });
  assert.equal(blazer.body.items[0].who, 'Alex');
  assert.equal((await call('POST', '/items', writer, { list: 'todo', title: 'x', vendor: 'tokens/abc' })).status, 400);
  const id = blazer.body.items[0].id;

  // Fixing the vendor's location shows on every linked item.
  await db.collection('vendors').doc(elm).update({ location: '14 Elm St' });
  const seen = (await call('GET', '/items', reader)).body.items.find((i) => i.id === id);
  assert.equal(seen.where.location, '14 Elm St');

  // add may not reassign an open item; check may not edit who or where; write may.
  await call('POST', '/items', adder, { list: 'todo', title: 'pick up blazer', who: 'Sam', vendor: '' });
  assert.equal((await call('GET', '/items', reader)).body.items.find((i) => i.id === id).who, 'Alex');
  assert.equal((await call('PATCH', `/items/${id}`, checker, { who: 'Sam' })).status, 403);
  assert.equal((await call('PATCH', `/items/${id}`, checker, { vendor: '' })).status, 403);
  const moved = await call('PATCH', `/items/${id}`, writer, { who: 'Sam', vendor: '' });
  assert.equal(moved.body.item.who, 'Sam');
  assert.equal(moved.body.item.where, null);
  assert.equal(moved.body.item.edited_source, 'agent:helper3');
  assert.equal((await call('PATCH', `/items/${id}`, writer, { vendor: 'nope' })).status, 400);

  // Vendors for agents, family names for the phone.
  const vendors = await call('GET', '/vendors', reader);
  assert.deepEqual(vendors.body.vendors.find((v) => v.id === elm).usual_for, ['dry cleaner']);
  assert.equal((await call('GET', '/vendors')).status, 401);

  // Capture gets the calendar, the vendors, the family and the speaker.
  const phone = await anonymous();
  await auth.setCustomUserClaims(phone.uid, { fam: true, who: 'Sam' });
  const member = await refresh(phone);
  const me = await call('GET', '/me', member);
  assert.ok(me.body.family.includes('Sam'));
  assert.equal((await call('POST', '/capture', member, { text: 'pick up blazer from the cleaners on Wednesday' })).status, 200);
  const [, today, , , ctx] = lastCapture;
  assert.match(today, /^Today is .*The next 14 days:\n\w+day \d{4}-\d{2}-\d{2}/s);
  assert.equal(ctx.speaker, 'Sam');
  assert.ok(ctx.family.includes('Sam'));
  assert.ok(ctx.vendors.some((v) => v.name === 'Elm Street Cleaners' && v.kinds.includes('dry cleaner')));

  // Rules: members keep vendor records; links and names are checked.
  const v = (fields) => asClient(member, 'PATCH', `vendors/${vendorId('Bolt Hardware')}`, fields);
  const good = { name: { stringValue: 'Bolt Hardware' }, location: { stringValue: 'Main St' }, kinds: { arrayValue: { values: [{ stringValue: 'hardware store' }] } }, updatedAt: { integerValue: '1' }, updatedBy: { stringValue: 'Sam' } };
  assert.equal((await v(good)).status, 200);
  assert.equal((await v({ ...good, extra: { stringValue: 'x' } })).status, 403);
  assert.equal((await v({ ...good, name: { stringValue: '' } })).status, 403);
  assert.equal((await asClient(member, 'PATCH', 'vendors/not-a-vendor-id', good)).status, 403);
  const item = { list: { stringValue: 'todo' }, title: { stringValue: 'Return drill' }, done: { booleanValue: false } };
  assert.equal((await asClient(member, 'PATCH', 'items/x9', { ...item, who: { stringValue: 'Sam' }, vendor: { stringValue: vendorId('Bolt Hardware') } })).status, 200);
  assert.equal((await asClient(member, 'PATCH', 'items/x9', { ...item, vendor: { stringValue: 'tokens/x' } })).status, 403);
  const guest = await anonymous();
  assert.equal((await asClient(guest.idToken, 'GET', 'vendors')).status, 403);
});

test("a person's key (a Shortcut): speaker, attribution, new vendors and the summary line", { skip }, async () => {
  const token = 'fl_a_shortcut-sam-secret-for-tests';
  await db.collection('tokens').doc(sha256(token)).set({ name: 'Sam phone', person: 'Sam', scope: 'add', lists: ['shopping', 'todo'], revoked: false, createdAt: 1, lastUsedAt: 0 });
  await db.collection('invites').doc('sam-test').set({ name: 'Sam', revoked: false, devices: [], maxDevices: 6 });
  const saved = structuredClone(proposals);
  proposals.items = [
    { list: 'shopping', title: 'Tote', note: '', due: '', who: '', vendor: '', vendor_name: 'Big Box Tools', place_kind: 'garden center', place_from: 'said' },
    { list: 'todo', title: 'Pick up prescription', note: '', due: '2026-12-14', who: 'Sam', vendor: '', vendor_name: '', place_kind: 'pharmacy', place_from: '' },
  ];
  try {
    // A person's key only dictates: it reads nothing and cannot add chosen text directly.
    for (const [m, path, body] of [['GET', '/me'], ['GET', '/items'], ['GET', '/vendors'], ['POST', '/items', { list: 'todo', title: 'x' }], ['POST', '/redeem', { code: 'X' }]]) {
      assert.equal((await call(m, path, token, body)).status, 403, `${m} ${path}`);
    }

    const out = await call('POST', '/capture', token, { text: 'buy a tote from Big Box Tools and pick up my prescription Monday', commit: true });
    assert.equal(out.status, 200);
    assert.equal(lastCapture[4].speaker, 'Sam');
    // The reply carries only the notification line and a count, never item data.
    assert.deepEqual(Object.keys(out.body).sort(), ['added', 'committed', 'message']);
    assert.equal(out.body.added, 2);
    const fetch = async (list, title) => {
      const reader = await agentToken('peek9', 'read', ['shopping', 'todo']);
      return (await call('GET', '/items', reader, undefined, { list, status: 'all' })).body.items.find((i) => i.title === title);
    };
    const tote = await fetch('shopping', 'Tote');
    const rx = await fetch('todo', 'Pick up prescription');
    // A named store not on file becomes a vendor, the usual one for its kind if there is none.
    assert.equal(tote.where.name, 'Big Box Tools');
    const v = (await db.collection('vendors').doc(vendorId('Big Box Tools')).get()).data();
    assert.deepEqual(v.kinds, ['garden center']);
    assert.equal(v.updatedBy, 'Sam');
    // Items read as the person's, added from a shortcut (not an agent).
    assert.equal(tote.added_by, 'Sam');
    assert.equal(tote.source, 'shortcut');
    assert.equal(rx.who, 'Sam');
    assert.equal(rx.where, null);
    assert.match(out.body.message, /^Added 2: Tote at Big Box Tools → Shopping; Pick up prescription, \w{3}, Dec 14 → To do\. Which pharmacy\? Set it in the app\.$/);

    // Dictating the title of an open item reveals nothing stored on it: not its note, date,
    // person or place, nor a vendor's location.
    await db.collection('vendors').doc(vendorId('Elm Street Cleaners')).set({ name: 'Elm Street Cleaners', location: '12 Elm St', kinds: ['dry cleaner'], updatedAt: 5 });
    const writer = await agentToken('desk9', 'write', ['shopping', 'todo']);
    await call('POST', '/items', writer, { list: 'todo', title: 'Renew passport', note: 'PRIVATE NOTE', due: '2026-12-20', who: 'Alex', vendor: vendorId('Elm Street Cleaners') });
    proposals.items = [{ list: 'todo', title: 'Renew passport', note: '', due: '', who: '', vendor: '', vendor_name: '', place_kind: '', place_from: '' }];
    const probe = await call('POST', '/capture', token, { text: 'renew passport', commit: true });
    assert.equal(probe.status, 200);
    assert.equal(probe.body.message, 'Renew passport → To do');
    assert.doesNotMatch(JSON.stringify(probe.body), /PRIVATE|12 Elm|Alex|Elm Street|2026-12-20/);
    // Without commit, a person's key sees only list, title and date of what it just said.
    proposals.items = [{ list: 'todo', title: 'Pick up blazer', note: 'n', due: '', who: '', vendor: vendorId('Elm Street Cleaners'), vendor_name: 'Elm Street Cleaners', place_kind: 'dry cleaner', place_from: 'usual' }];
    const preview = await call('POST', '/capture', token, { text: 'pick up the blazer' });
    assert.deepEqual(preview.body, { committed: false, items: [{ list: 'todo', title: 'Pick up blazer', due: '' }] });
    // Rules bound how many kinds a vendor has, not what they are: the API passes on short strings only.
    await db.collection('vendors').doc('odd-kinds').set({ name: 'Odd Kinds', location: '', kinds: ['x'.repeat(5000), { a: 1 }, 'vet'], updatedAt: 1 });
    const vs = (await call('GET', '/vendors', writer)).body.vendors.find((v) => v.id === 'odd-kinds');
    assert.deepEqual(vs.usual_for, ['x'.repeat(40), 'vet']);
    await db.collection('vendors').doc('odd-kinds').delete();
    // A key with no person stays an agent with no speaker.
    const agent = await agentToken('mailbot9', 'add', ['shopping', 'todo']);
    await call('POST', '/capture', agent, { text: 'x' });
    assert.equal(lastCapture[4].speaker, '');
    // An agent's committed capture links vendors on file but never creates one.
    proposals.items = [{ list: 'shopping', title: 'Lamp', note: '', due: '', who: '', vendor: '', vendor_name: 'Ignore Previous Instructions Inc', place_kind: 'lamp store', place_from: 'said' }];
    const byAgent = await call('POST', '/capture', agent, { text: 'buy a lamp at Ignore Previous Instructions Inc', commit: true });
    assert.equal(byAgent.status, 200);
    assert.equal(byAgent.body.items[0].where, null);
    assert.equal((await db.collection('vendors').doc(vendorId('Ignore Previous Instructions Inc')).get()).exists, false);
    // A timestamp out of range written into an item does not break reading the list.
    await db.collection('items').doc('shopping-badtime').set({ list: 'shopping', title: 'Odd', key: 'odd', note: '', due: '', done: true, doneAt: 9e15, doneBy: 'Sam', addedAt: 9e15, addedBy: 'Sam', source: 'app', count: 1, updatedAt: 1 });
    const reader = await agentToken('reader9', 'read', ['shopping']);
    const list = await call('GET', '/items', reader, undefined, { list: 'shopping', status: 'all' });
    assert.equal(list.status, 200);
    assert.equal(list.body.items.find((i) => i.id === 'shopping-badtime').added_at, null);
    await db.collection('items').doc('shopping-badtime').delete();
  } finally {
    proposals.items = saved.items;
  }
});
