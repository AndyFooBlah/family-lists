import { onRequest } from 'firebase-functions/v2/https';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { makeApi } from './lib/api.js';

initializeApp();
const handle = makeApi({ db: getFirestore(), auth: getAuth() });

// The app reaches it through Firebase Hosting's /api/** rewrite (same origin). It is also
// reachable at its own run.app address; every route checks a token or sign-in either way.
// No CORS headers are sent, so other websites cannot call it from a browser.
export const api = onRequest(
  { region: 'us-central1', serviceAccount: 'lists-api@', memory: '512MiB', maxInstances: 3, concurrency: 40, timeoutSeconds: 60 },
  handle,
);
