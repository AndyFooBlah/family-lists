import test from 'node:test';
import assert from 'node:assert/strict';
import { clean, keyOf, itemId, normalizeInput, mergeAdd, naiveSplit, allowed, validDue, vendorId, kindKey, usualVendor } from '../lib/core.js';
import { sanitizeProposals, capture } from '../lib/capture.js';

test('clean removes hidden characters and caps length', () => {
  assert.equal(clean('  Milk​‮ \n 2%  ', 120), 'Milk 2%');
  assert.equal(clean('x'.repeat(300), 120).length, 120);
  assert.equal(clean(null, 10), '');
});

test('the same thing typed differently is one item', () => {
  assert.equal(itemId('shopping', 'Milk'), itemId('shopping', '  milk '));
  assert.equal(itemId('shopping', 'Crème fraîche'), itemId('shopping', 'creme fraiche'));
  assert.notEqual(itemId('shopping', 'Milk'), itemId('todo', 'Milk'));
  assert.notEqual(itemId('shopping', 'Milk'), itemId('shopping', 'Oat milk'));
  assert.ok(keyOf('🍎'));
});

test('normalizeInput rejects bad lists, empty titles and bad dates', () => {
  assert.ok(normalizeInput({ list: 'secrets', title: 'x' }).error);
  assert.ok(normalizeInput({ list: 'todo', title: '   ' }).error);
  assert.ok(normalizeInput({ list: 'todo', title: 'x', due: 'Friday' }).error);
  assert.ok(normalizeInput({ list: 'todo', title: 'x', due: '2026-02-30' }).error);
  assert.deepEqual(normalizeInput({ list: 'todo', title: ' Call  school ', due: '2026-12-11' }).value,
    { list: 'todo', title: 'Call school', note: '', due: '2026-12-11', who: '', vendor: '' });
  assert.ok(normalizeInput({ list: 'todo', title: 'x', vendor: '../tokens/abc' }).error);
  assert.equal(normalizeInput({ list: 'todo', title: 'x', vendor: 'v-abc12', who: ' Alex ' }).value.who, 'Alex');
  assert.ok(validDue('') && validDue('2028-02-29') && !validDue('2027-02-29'));
});

test('mergeAdd: new, already open, and re-opened', () => {
  const input = { list: 'shopping', title: 'Milk', note: '', due: '' };
  const first = mergeAdd(null, input, 1000, 'Sam', 'app');
  assert.equal(first.count, 1);
  assert.equal(first.done, false);

  const again = mergeAdd(first, { ...input, note: '2%' }, 2000, 'Alex', 'app');
  assert.equal(again.count, 1, 'adding an open item does not count twice');
  assert.equal(again.note, '2%');
  assert.equal(again.addedBy, 'Sam');

  const bought = { ...again, done: true, doneAt: 3000, doneBy: 'Alex' };
  const back = mergeAdd(bought, input, 4000, 'Alex', 'voice');
  assert.equal(back.done, false);
  assert.equal(back.count, 2);
  assert.equal(back.note, '2%', 'the usual note is kept');
  assert.equal(back.addedBy, 'Alex');
  assert.equal(back.source, 'voice');
});

test('naiveSplit', () => {
  assert.deepEqual(naiveSplit('milk, bread and some apples').map((i) => i.title), ['milk', 'bread', 'apples']);
});

test('scopes', () => {
  const reader = { scope: 'read', lists: ['shopping'] };
  assert.ok(allowed(reader, 'read', 'shopping'));
  assert.ok(!allowed(reader, 'read', 'todo'));
  assert.ok(!allowed(reader, 'add', 'shopping'));
  assert.ok(allowed({ scope: 'write', lists: ['shopping', 'todo'] }, 'add', 'todo'));
  assert.ok(!allowed({ scope: '', lists: [] }, 'read'));
  assert.ok(!allowed(null, 'read'));
});

test('model output is sanitized before anyone sees it', () => {
  const out = sanitizeProposals({
    transcript: 'x',
    items: [
      { list: 'shopping', title: ' Milk ' },
      { list: 'shopping', title: 'milk' },
      { list: 'admin', title: 'nope' },
      { list: 'todo', title: 'Check shoe size', note: 'kids 2?', due: 'soon' },
      { list: 'todo', title: '' },
    ],
  });
  const blank = { who: '', vendor: '', vendor_name: '', place_kind: '', place_from: '' };
  assert.deepEqual(out.items, [
    { list: 'shopping', title: 'Milk', note: '', due: '', ...blank },
    { list: 'todo', title: 'Check shoe size', note: 'kids 2?', due: '', ...blank },
  ]);
});

test('vendors: ids by name, kinds in any plural, the usual one for a kind', () => {
  assert.equal(vendorId('Elm Street Cleaners'), vendorId(' elm street  cleaners'));
  assert.match(vendorId('Elm Street Cleaners'), /^v-[a-z0-9]+$/);
  assert.equal(kindKey('Dry cleaners'), kindKey('dry cleaner'));
  assert.equal(kindKey('pharmacies'), kindKey('Pharmacy'));
  const vendors = [
    { id: 'v-old', name: 'Old Cleaners', kinds: ['dry cleaner'], updatedAt: 1 },
    { id: 'v-elm', name: 'Elm Street Cleaners', kinds: ['dry cleaners'], updatedAt: 2 },
    { id: 'v-hw', name: 'Bolt Hardware', kinds: ['hardware store'], updatedAt: 3 },
  ];
  assert.equal(usualVendor(vendors, 'Dry cleaner').id, 'v-elm', 'the most recently chosen one');
  assert.equal(usualVendor(vendors, 'pharmacy'), null);
});

test('proposals are linked to vendors and family members', () => {
  const ctx = {
    vendors: [{ id: 'v-elm', name: 'Elm Street Cleaners', location: 'Elm St', kinds: ['dry cleaner'], updatedAt: 2 },
      { id: 'v-hw', name: 'Bolt Hardware', location: '', kinds: [], updatedAt: 1 }],
    family: ['Sam', 'Alex'], speaker: 'Sam',
  };
  const out = sanitizeProposals({ transcript: 'x', items: [
    { list: 'todo', title: 'Pick up blazer', due: '2026-12-16', place_kind: 'Dry Cleaners', place: '' },
    { list: 'todo', title: 'Return drill', place: 'bolt hardware', who: 'me' },
    { list: 'todo', title: 'Fill prescription', place_kind: 'pharmacy', who: 'alex' },
    { list: 'todo', title: 'Hem trousers', place: 'Stitch Shop', place_kind: 'tailor', who: 'Mallory' },
  ] }, ctx);
  const [blazer, drill, rx, hem] = out.items;
  assert.deepEqual([blazer.vendor, blazer.vendor_name, blazer.place_kind, blazer.place_from, blazer.due],
    ['v-elm', 'Elm Street Cleaners', 'dry cleaner', 'usual', '2026-12-16']);
  assert.deepEqual([drill.vendor, drill.vendor_name, drill.place_from, drill.who], ['v-hw', 'Bolt Hardware', 'said', 'Sam']);
  assert.deepEqual([rx.vendor, rx.vendor_name, rx.place_kind, rx.who], ['', '', 'pharmacy', 'Alex'], 'unknown kind: the phone asks');
  assert.deepEqual([hem.vendor, hem.vendor_name, hem.who], ['', 'Stitch Shop', ''], 'a new business, and no stranger as who');
});

test('capture falls back to splitting text when the model fails, and fails for audio', async () => {
  const boom = async () => { throw new Error('down'); };
  const out = await capture({ text: 'eggs, flour' }, 'today', 'shopping', boom);
  assert.equal(out.engine, 'fallback');
  assert.deepEqual(out.items.map((i) => i.title), ['eggs', 'flour']);
  await assert.rejects(capture({ audio: 'AAAA', mime: 'audio/m4a' }, 'today', 'shopping', boom));
});
