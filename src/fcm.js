'use strict';
// Phone notifications for the Android app, sent through Google's Firebase Cloud Messaging (FCM). Nothing to install:
// only Node's built-in crypto and fetch.
//  * Switched on by one secret on the server: FCM_SERVICE_ACCOUNT = the whole service-account JSON file from Firebase
//    (pasted as it is, or as base64). Without it nothing is sent and nothing breaks.
//  * The server signs a short-lived sign-in (RS256) with that key, trades it at Google for an access token, and sends
//    each message to each phone's token with the FCM "HTTP v1" API.
//  * Only Google's own addresses are ever called. A token Google says is dead (UNREGISTERED) is deleted.
//  * Messages go out a few at a time so a big announcement cannot flood the server.
const crypto = require('crypto');

const TOKEN_HOST = 'oauth2.googleapis.com';
const SEND_HOST = 'fcm.googleapis.com';
const CONCURRENCY = 8;

let account;                // undefined = not read yet, null = not set up
function readAccount() {
  if (account !== undefined) return account;
  account = null;
  let raw = String(process.env.FCM_SERVICE_ACCOUNT || '').trim();
  if (!raw) return account;
  try {
    if (!raw.startsWith('{')) raw = Buffer.from(raw, 'base64').toString('utf8');
    const j = JSON.parse(raw);
    if (j.project_id && j.client_email && j.private_key) {
      const key = crypto.createPrivateKey(j.private_key);
      account = { project: String(j.project_id), email: String(j.client_email), key };
    }
  } catch (e) { console.error('[fcm] FCM_SERVICE_ACCOUNT could not be read:', e.message); }
  return account;
}
const configured = () => !!readAccount();
const reset = () => { account = undefined; tokenCache = null; };

// ---------- access token ----------
let tokenCache = null;   // { value, exp }
const b64u = (x) => Buffer.from(x).toString('base64url');
function signedJwt(a, now) {
  const head = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64u(JSON.stringify({ iss: a.email, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: `https://${TOKEN_HOST}/token`, iat: now, exp: now + 3600 }));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(head + '.' + claim), a.key).toString('base64url');
  return `${head}.${claim}.${sig}`;
}

// The only network call. Tests swap it with setTransport. Returns { status, json }.
let transport = async (url, headers, body) => {
  const u = new URL(url);
  if (u.protocol !== 'https:' || ![TOKEN_HOST, SEND_HOST].includes(u.hostname)) throw new Error('blocked host');
  const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};
const setTransport = (fn) => { transport = fn; };

async function accessToken() {
  const a = readAccount();
  if (!a) throw new Error('not set up');
  const now = Math.floor(Date.now() / 1000);
  if (tokenCache && tokenCache.exp - 60 > now) return tokenCache.value;
  const body = 'grant_type=' + encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer') + '&assertion=' + signedJwt(a, now);
  const r = await transport(`https://${TOKEN_HOST}/token`, { 'Content-Type': 'application/x-www-form-urlencoded' }, body);
  if (r.status !== 200 || !r.json.access_token) throw new Error('Google sign-in failed (' + r.status + ')');
  tokenCache = { value: r.json.access_token, exp: now + Math.min(Number(r.json.expires_in) || 3000, 3500) };
  return tokenCache.value;
}

// ---------- sending ----------
const tokenOk = (t) => typeof t === 'string' && t.length >= 50 && t.length <= 400 && /^[\w:.-]+$/.test(t);

// Sends one message to one phone. Resolves 'ok', 'gone' (delete this token) or 'failed'.
let lastLog = 0;
function why(info, status, message) {
  info.status = status; info.message = String(message || '').slice(0, 300);
  if (Date.now() - lastLog > 60000) { lastLog = Date.now(); console.log(`[fcm] send failed (${status}): ${info.message}`); }
}
// info (optional) is filled with { status, message } when a send does not work, so the admin test button can say why.
async function send(token, m, info) {
  info = info || {};
  const a = readAccount();
  if (!a) { why(info, 0, 'FCM_SERVICE_ACCOUNT is not set'); return 'failed'; }
  if (!tokenOk(token)) { why(info, 0, 'the phone token is not valid'); return 'gone'; }
  try {
    const message = {
      token,
      // Data only: the app's own small service shows the notification, so it also works on Android 12+ with Target SDK 35.
      data: { title: String(m.title).slice(0, 80), body: String(m.body).slice(0, 140), url: String(m.url || '#/').slice(0, 100), tag: String(m.tag || 'pixsabi').slice(0, 60) },
      android: { priority: 'HIGH', ttl: '86400s' },
    };
    const run = async (retry) => {
      const r = await transport(`https://${SEND_HOST}/v1/projects/${encodeURIComponent(a.project)}/messages:send`,
        { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' }, JSON.stringify({ message }));
      if (r.status === 200) return 'ok';
      if (r.status === 401 && retry) { tokenCache = null; return run(false); }
      const err = (r.json && r.json.error) || {};
      const codes = JSON.stringify(err.details || '') + String(err.status || '');
      why(info, r.status, (err.status ? err.status + ': ' : '') + (err.message || 'no details'));
      if (r.status === 404 || /UNREGISTERED/.test(codes)) return 'gone';
      if (r.status === 400 && /registration token/i.test(String(err.message || ''))) return 'gone';
      return 'failed';
    };
    return await run(true);
  } catch (e) { why(info, 0, e.message); return 'failed'; }
}

// A small queue so a broadcast to thousands of phones goes out a few at a time.
const queue = [];
let running = 0;
function pump() {
  while (running < CONCURRENCY && queue.length) {
    const job = queue.shift();
    running++;
    send(job.token, job.m).then(job.done, () => job.done('failed')).finally(() => { running--; pump(); });
  }
}
function enqueue(token, m, done) { queue.push({ token, m, done: done || (() => {}) }); pump(); }

module.exports = { configured, send, enqueue, tokenOk, setTransport, reset, signedJwt: (now) => signedJwt(readAccount(), now) };
