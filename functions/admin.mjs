#!/usr/bin/env node
// Owner's tool for invites (people) and tokens (agents). Runs on the owner's
// machine with Google application-default credentials; it is not deployed.
//
//   node functions/admin.mjs --project <id> invite Sam [--hours 24] [--max 3]
//   node functions/admin.mjs --project <id> invites
//   node functions/admin.mjs --project <id> revoke-invite Sam
//   node functions/admin.mjs --project <id> token briefing --scope read --lists shopping,todo
//   node functions/admin.mjs --project <id> token "Sam phone" --scope add --lists shopping,todo --for Sam
//   node functions/admin.mjs --project <id> tokens
//   node functions/admin.mjs --project <id> revoke-token briefing
//   node functions/admin.mjs --project <id> vendor "Elm Street Cleaners" --location "Elm St" --kind "dry cleaner"
//   node functions/admin.mjs --project <id> vendors
//   node functions/admin.mjs --project <id> forget-vendor "Elm Street Cleaners"
//
// Codes and tokens are printed once and stored only as SHA-256 hashes.

import { randomBytes, randomInt, createHash } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { vendorId, clean } from './lib/core.js';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return fallback;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const projectId = opt('project', process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT);
const scope = opt('scope', 'read');
const lists = opt('lists', 'shopping').split(',').map((s) => s.trim()).filter(Boolean);
const maxDevices = Number(opt('max', '3'));
const hours = Number(opt('hours', '24'));
const vendorLocation = clean(opt('location', ''), 200);
const vendorKinds = opt('kind', '').split(',').map((k) => clean(k, 40).toLowerCase()).filter(Boolean);
const person = opt('for', '');
const site = opt('site', projectId ? `https://${projectId}.web.app` : '');
const [cmd, name] = args;

if (!projectId || !cmd) {
  console.error('usage: admin.mjs --project <id> <invite|invites|revoke-invite|token|tokens|revoke-token|vendor|vendors|forget-vendor> [name] [--scope read|add|check|write] [--lists shopping,todo] [--hours 24] [--max 3]');
  process.exit(2);
}
// The Auth API bills quota to a project; without this it uses whichever one gcloud was last set to.
process.env.GOOGLE_CLOUD_QUOTA_PROJECT ||= projectId;
initializeApp({ projectId });
const db = getFirestore();
const auth = getAuth();
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const when = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16) + 'Z' : 'never');
const needName = () => { if (!name || !/^[A-Za-z0-9 _-]{1,40}$/.test(name)) { console.error('Give a name (letters, digits, space, - or _; at most 40).'); process.exit(2); } };

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no I, L, O, 0, 1
const newCode = () => Array.from({ length: 12 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');

switch (cmd) {
  case 'invite': {
    needName();
    if (!Number.isInteger(maxDevices) || maxDevices < 1 || maxDevices > 20) { console.error('--max must be a whole number from 1 to 20'); process.exit(2); }
    if (!(hours > 0 && hours <= 720)) { console.error('--hours must be more than 0 and at most 720'); process.exit(2); }
    const code = newCode();
    const expiresAt = Date.now() + hours * 3600_000;
    await db.collection('invites').doc(sha256(code)).set({ name, devices: [], maxDevices, revoked: false, createdAt: Date.now(), expiresAt });
    const pretty = code.match(/.{4}/g).join('-');
    console.log(`Invite for ${name} (up to ${maxDevices} uses, until ${new Date(expiresAt).toLocaleString()}). Shown once:\n\n  code: ${pretty}\n  link: ${site}/#code=${code}\n`);
    console.log('On the iPhone: open the link in Safari, Share, Add to Home Screen, open the new icon, and enter the code if asked. Safari and the icon each take one use.');
    break;
  }
  case 'invites': {
    const snap = await db.collection('invites').get();
    for (const d of snap.docs) {
      const v = d.data();
      console.log(`${v.revoked ? 'REVOKED ' : ''}${v.name}: ${v.devices?.length || 0}/${v.maxDevices} devices, created ${when(v.createdAt)}, ${Date.now() < v.expiresAt ? `open until ${when(v.expiresAt)}` : 'closed to new devices'}, last used ${when(v.lastRedeemedAt)}`);
    }
    if (snap.empty) console.log('No invites.');
    break;
  }
  case 'revoke-invite': {
    needName();
    const snap = await db.collection('invites').where('name', '==', name).get();
    let devices = 0;
    let stillIn = 0;
    for (const d of snap.docs) {
      const failed = [];
      for (const uid of d.data().devices || []) {
        let ok = true;
        for (const step of [() => auth.setCustomUserClaims(uid, null), () => auth.revokeRefreshTokens(uid), () => auth.deleteUser(uid)]) {
          await step().catch((e) => { if (e?.code !== 'auth/user-not-found') { ok = false; console.error(`device ${uid}: ${e?.message || e}`); } });
        }
        if (ok) devices++; else failed.push(uid);
      }
      // A device that could not be signed out stays on record, so that running this again retries it.
      stillIn += failed.length;
      await d.ref.update({ revoked: true, devices: failed, revokedAt: Date.now() });
    }
    // The person's keys (their Shortcuts) go with the invite.
    const keys = await db.collection('tokens').where('person', '==', name).where('revoked', '==', false).get();
    for (const k of keys.docs) await k.ref.update({ revoked: true, revokedAt: Date.now() });
    console.log(`Revoked ${snap.size} invite(s), ${devices} device(s) and ${keys.size} key(s)${keys.size ? ` (${keys.docs.map((k) => `"${k.data().name}"`).join(', ')})` : ''} for ${name}. A signed-in device can keep working for up to one hour.`);
    if (stillIn) { console.error(`FAILED: ${stillIn} device(s) are still signed in. Fix the error above and run this again.`); process.exitCode = 1; }
    break;
  }
  case 'token': {
    needName();
    if (!['read', 'add', 'check', 'write'].includes(scope)) { console.error('--scope must be read, add, check or write'); process.exit(2); }
    if (!lists.length || lists.some((l) => !['shopping', 'todo'].includes(l))) { console.error('--lists must be shopping, todo or shopping,todo'); process.exit(2); }
    const existing = await db.collection('tokens').where('name', '==', name).where('revoked', '==', false).get();
    if (!existing.empty) { console.error(`A live token named "${name}" exists. Revoke it first or pick another name.`); process.exit(1); }
    // --for <invite name>: a person's key (an iOS Shortcut). Its items read as that person's.
    if (person) {
      if (scope !== 'add') { console.error('A person\'s key (--for) is always --scope add; it can only add items by voice.'); process.exit(2); }
      const inv = await db.collection('invites').where('name', '==', person).where('revoked', '==', false).get();
      if (inv.empty) { console.error(`No live invite named "${person}"; --for takes a family member's invite name.`); process.exit(2); }
    }
    const token = `fl_${scope[0]}_${randomBytes(32).toString('base64url')}`;
    await db.collection('tokens').doc(sha256(token)).set({ name, scope, lists, ...(person ? { person } : {}), revoked: false, createdAt: Date.now(), lastUsedAt: 0 });
    console.log(`Token "${name}" (${scope}; lists: ${lists.join(', ')}${person ? `; for ${person}` : ''}). Shown once; store it in a secret manager:\n\n  ${token}\n`);
    break;
  }
  case 'tokens': {
    const snap = await db.collection('tokens').get();
    for (const d of snap.docs) {
      const v = d.data();
      console.log(`${v.revoked ? 'REVOKED ' : ''}${v.name}${v.person ? ` (for ${v.person})` : ''}: ${v.scope} on ${v.lists.join(', ')}, created ${when(v.createdAt)}, last used ${when(v.lastUsedAt)}`);
    }
    if (snap.empty) console.log('No tokens.');
    break;
  }
  case 'revoke-token': {
    needName();
    const snap = await db.collection('tokens').where('name', '==', name).get();
    for (const d of snap.docs) await d.ref.update({ revoked: true, revokedAt: Date.now() });
    console.log(`Revoked ${snap.size} token(s) named ${name}. Effective immediately.`);
    break;
  }
  case 'vendor': {
    // vendor "Elm Street Cleaners" --location "12 Elm St" --kind "dry cleaner"
    const vname = clean(name, 80);
    if (!vname) { console.error('usage: vendor "<name>" [--location "<where>"] [--kind "<kind>[,<kind>]"]'); process.exit(2); }
    const ref = db.collection('vendors').doc(vendorId(vname));
    const old = (await ref.get()).data() || {};
    const kinds = [...new Set([...(old.kinds || []), ...vendorKinds])].slice(0, 10);
    await ref.set({ name: vname, location: vendorLocation || old.location || '', kinds, updatedAt: Date.now(), updatedBy: 'owner' });
    console.log(`${vname}${vendorLocation || old.location ? ` (${vendorLocation || old.location})` : ''}${kinds.length ? `: usual for ${kinds.join(', ')}` : ''}`);
    break;
  }
  case 'vendors': {
    const snap = await db.collection('vendors').get();
    for (const d of snap.docs) { const v = d.data(); console.log(`${v.name}${v.location ? ` (${v.location})` : ''}${v.kinds?.length ? `: usual for ${v.kinds.join(', ')}` : ''}`); }
    if (snap.empty) console.log('No vendors.');
    break;
  }
  case 'forget-vendor': {
    await db.collection('vendors').doc(vendorId(clean(name, 80))).delete();
    console.log(`Removed vendor ${name}. Items that linked to it show no place.`);
    break;
  }
  default:
    console.error(`Unknown command: ${cmd}`);
    process.exit(2);
}
