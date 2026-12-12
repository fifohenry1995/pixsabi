'use strict';
// Run with: npm test (or: node scripts/fcm-test.js)
// Checks phone notifications for the Android app: the Google sign-in and send calls, dead tokens being removed,
// the token routes (app only), alerts reaching phones, the daily cap and the admin status line.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert'), crypto = require('crypto');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-fcm-'));
process.env.ADMIN_USER = 'boss';
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicKey = crypto.createPublicKey(privateKey);
process.env.FCM_SERVICE_ACCOUNT = Buffer.from(JSON.stringify({ project_id: 'pixsabi-test', client_email: 'svc@pixsabi-test.iam.gserviceaccount.com', private_key: pem })).toString('base64');

const { db, newUser, fcmTokens, inbox } = require('../src/db');
const Fcm = require('../src/fcm');
const Notify = require('../src/notify');
const handlers = {};
const reg = { route: (m, p, h) => { handlers[`${m} ${p}`] = h; } };
require('../src/routes/alerts')(reg);
require('../src/routes/announce')(reg);
const user = (name) => { const u = newUser(name, 'x'); db.users[u.id] = u; return u; };
const APP = { headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile PixSabiApp' } };
const WEB = { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120' } };
const call = async (key, u, req, body = {}) => handlers[key]({ user: u, params: {}, body, query: {}, req });
async function fails(status, fn) { try { await fn(); } catch (e) { assert.strictEqual(e.status, status, e.message); return; } assert.fail('expected ' + status); }
const tok = (c) => c.repeat(120);
let passed = 0; const ok = (n) => { passed++; console.log('  ok  ' + n); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A pretend Google.
const log = []; let dead = new Set(), signIns = 0;
Fcm.setTransport(async (url, headers, body) => {
  log.push({ url, headers, body });
  if (url === 'https://oauth2.googleapis.com/token') {
    signIns++;
    const jwt = new URLSearchParams(body).get('assertion').split('.');
    assert.ok(crypto.verify('RSA-SHA256', Buffer.from(jwt[0] + '.' + jwt[1]), publicKey, Buffer.from(jwt[2], 'base64url')), 'sign-in is signed with the service key');
    const claim = JSON.parse(Buffer.from(jwt[1], 'base64url').toString());
    assert.strictEqual(claim.iss, 'svc@pixsabi-test.iam.gserviceaccount.com');
    assert.strictEqual(claim.scope, 'https://www.googleapis.com/auth/firebase.messaging');
    return { status: 200, json: { access_token: 'tok-' + signIns, expires_in: 3600 } };
  }
  const m = JSON.parse(body).message;
  if (dead.has(m.token)) return { status: 404, json: { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } } };
  return { status: 200, json: { name: 'projects/pixsabi-test/messages/1' } };
});

(async () => {
  assert.ok(Fcm.configured());
  // 1. sending
  assert.strictEqual(await Fcm.send(tok('a'), { title: 'Hi', body: 'There', url: '#/news' }), 'ok');
  const sent = log.find((l) => l.url.includes('/messages:send'));
  assert.strictEqual(sent.url, 'https://fcm.googleapis.com/v1/projects/pixsabi-test/messages:send');
  assert.strictEqual(sent.headers.Authorization, 'Bearer tok-1');
  const msg = JSON.parse(sent.body).message;
  assert.deepStrictEqual([msg.notification.title, msg.notification.body, msg.data.url], ['Hi', 'There', '#/news']);
  await Fcm.send(tok('b'), { title: 't', body: 'b' });
  assert.strictEqual(signIns, 1, 'the access token is reused');
  ok('sends with a signed Google sign-in and reuses the access token');

  // 2. a dead token
  dead.add(tok('d'));
  assert.strictEqual(await Fcm.send(tok('d'), { title: 't', body: 'b' }), 'gone');
  assert.strictEqual(await Fcm.send('short', { title: 't', body: 'b' }), 'gone');
  ok('dead or invalid tokens are reported as gone');

  // 3. token routes: app only
  const a = user('ada'), b = user('bola'), boss = user('boss');
  await fails(403, () => call('POST /api/push/app-token', a, WEB, { token: tok('a') }));
  await fails(400, () => call('POST /api/push/app-token', a, APP, { token: 'nope' }));
  await fails(400, () => call('POST /api/push/app-token', a, APP, { token: 'x'.repeat(60) + ' <script>' }));
  assert.strictEqual((await call('POST /api/push/app-token', a, APP, { token: tok('a') })).phone, true);
  assert.deepStrictEqual(fcmTokens.of(a.id), [tok('a')]);
  await call('POST /api/push/app-token', b, APP, { token: tok('a') });   // the phone changes owner
  assert.deepStrictEqual(fcmTokens.of(a.id), []); assert.deepStrictEqual(fcmTokens.of(b.id), [tok('a')]);
  for (const c of 'efghijk') await call('POST /api/push/app-token', a, APP, { token: tok(c) });
  assert.ok(fcmTokens.count(a.id) <= 5, 'at most 5 phones per player');
  ok('tokens are saved from the app only, validated, moved with the phone and capped at 5');

  // 4. alerts reach phones; dead tokens are deleted; alerts-off players are skipped
  fcmTokens.removeAll(a.id); fcmTokens.removeAll(b.id);
  fcmTokens.put(a.id, tok('a')); fcmTokens.put(a.id, tok('d')); fcmTokens.put(b.id, tok('b'));
  b.alertsOff = true;
  log.length = 0;
  const n = await Notify.broadcast({ kind: 'announce', title: 'Admin: Hello', body: 'Contest tonight', url: '#/news', from: boss.id });
  await wait(300);
  const phones = log.filter((l) => l.url.includes('/messages:send')).map((l) => JSON.parse(l.body).message.token);
  assert.ok(phones.includes(tok('a')) && phones.includes(tok('d')), 'ada\'s phones got it');
  assert.ok(!phones.includes(tok('b')), 'bola switched alerts off');
  assert.deepStrictEqual(fcmTokens.of(a.id), [tok('a')], 'the dead token was deleted');
  assert.ok(n >= 1);
  ok('an alert to everyone reaches phones, skips players who switched alerts off, and clears dead tokens');

  // 5. remove on logout
  assert.strictEqual((await call('POST /api/push/app-token/remove', a, APP, { token: tok('a') })).phone, false);
  ok('a phone token is forgotten when the player logs out');

  // 6. not set up: nothing breaks
  delete process.env.FCM_SERVICE_ACCOUNT; Fcm.reset();
  assert.ok(!Fcm.configured());
  assert.strictEqual(await Fcm.send(tok('a'), { title: 't', body: 'b' }), 'failed');
  log.length = 0; fcmTokens.put(a.id, tok('a'));
  await Notify.broadcast({ kind: 'announce', title: 'x', body: 'y', url: '#/', from: boss.id });
  assert.strictEqual(log.length, 0);
  ok('without FCM_SERVICE_ACCOUNT nothing is sent and nothing breaks');

  // 7. admin: status and the daily cap
  await fails(404, () => call('GET /api/admin/push-status', a, WEB));
  const st = await call('GET /api/admin/push-status', boss, WEB);
  assert.strictEqual(st.phones, false); assert.strictEqual(st.perDay, 5);
  let okCount = 0;
  for (let i = 0; i < 6; i++) {
    try { await call('POST /api/admin/announcements', boss, WEB, { title: 'T' + i, body: 'B', alert: true }); okCount++; } catch (e) { assert.strictEqual(e.status, 429); }
  }
  assert.strictEqual(okCount, 5, 'five alerts to everyone a day');
  await call('POST /api/admin/announcements', boss, WEB, { title: 'No alert', body: 'B' });   // plain posts are not capped
  ok('admin status line works and alerts to everyone are capped at 5 a day (plain posts are not)');

  // 8. the admin test button says what Google answered
  process.env.FCM_SERVICE_ACCOUNT = Buffer.from(JSON.stringify({ project_id: 'pixsabi-test', client_email: 'svc@pixsabi-test.iam.gserviceaccount.com', private_key: pem })).toString('base64'); Fcm.reset();
  await fails(404, () => call('POST /api/admin/push-test', a, WEB));
  let t = await call('POST /api/admin/push-test', boss, WEB); assert.strictEqual(t.devices, 0);
  fcmTokens.put(boss.id, tok('t'));
  t = await call('POST /api/admin/push-test', boss, WEB); assert.strictEqual(t.devices, 1); assert.strictEqual(t.results[0].result, 'ok');
  const keep = Fcm.setTransport; let denied = true;
  Fcm.setTransport(async (url) => url.includes('oauth2') ? { status: 200, json: { access_token: 'x', expires_in: 3600 } } : { status: 403, json: { error: { status: 'PERMISSION_DENIED', message: 'Firebase Cloud Messaging API has not been used in project 123 before or it is disabled.' } } });
  Fcm.reset(); process.env.FCM_SERVICE_ACCOUNT = Buffer.from(JSON.stringify({ project_id: 'pixsabi-test', client_email: 'svc@pixsabi-test.iam.gserviceaccount.com', private_key: pem })).toString('base64');
  t = await call('POST /api/admin/push-test', boss, WEB);
  assert.strictEqual(t.results[0].result, 'failed'); assert.strictEqual(t.results[0].status, 403); assert.ok(/disabled/.test(t.results[0].message));
  ok('the admin test button reports "sent OK" or the exact reason Google gave');

  console.log(`\n${passed} checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
