'use strict';
// Run with: npm test (or: node scripts/rewards-test.js)
// Checks coins for watching adverts in the Android app: app only, one-time codes, a wait, a daily limit,
// and that buying coins or Premium is refused inside the app.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-rewards-'));
const { db, newUser } = require('../src/db');

const handlers = {};
const reg = { route: (method, pattern, handler) => { handlers[`${method} ${pattern}`] = handler; } };
require('../src/routes/rewards')(reg);
require('../src/routes/coins')(reg);
const user = (name) => { const u = newUser(name, 'x'); db.users[u.id] = u; return u; };
const APP = { headers: { 'user-agent': 'Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile PixSabiApp' } };
const WEB = { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120' } };
const call = async (key, u, req, body = {}) => handlers[key]({ user: u, params: {}, body, query: {}, req });
async function fails(status, fn, text) {
  try { await fn(); } catch (e) { assert.strictEqual(e.status, status, `expected ${status}, got ${e.status}: ${e.message}`); if (text) assert.ok(e.message.includes(text), e.message); return; }
  assert.fail(`expected a ${status} error`);
}
let passed = 0;
const ok = (n) => { passed++; console.log('  ok  ' + n); };

(async () => {
  const a = user('ada');
  const info = await call('GET /api/reward', a, APP);
  assert.deepStrictEqual([info.app, info.enabled, info.coins, info.left, info.perDay], [true, true, 10, 10, 10]);
  assert.strictEqual((await call('GET /api/reward', a, WEB)).app, false);
  ok('the app is recognised from its browser name; the website is not');

  await fails(403, () => call('POST /api/reward/start', a, WEB), 'app');
  await fails(403, () => call('POST /api/reward/claim', a, WEB, { nonce: 'x' }), 'app');
  ok('the website cannot start or claim an advert reward');

  const s = await call('POST /api/reward/start', a, APP);
  assert.ok(/^[0-9a-f]{24}$/.test(s.nonce));
  await fails(400, () => call('POST /api/reward/claim', a, APP, { nonce: s.nonce }), 'too quick');
  await fails(400, () => call('POST /api/reward/claim', a, APP, { nonce: 'wrong' }), 'not started');
  ok('claiming at once, or with a wrong code, pays nothing');

  // pretend the advert took 12 seconds: move the start time back by editing the clock
  const realNow = Date.now; Date.now = () => realNow() + 12000;
  const before = a.coins;
  const r = await call('POST /api/reward/claim', a, APP, { nonce: s.nonce });
  assert.strictEqual(r.earned, 10); assert.strictEqual(a.coins, before + 10); assert.strictEqual(r.left, 9);
  await fails(400, () => call('POST /api/reward/claim', a, APP, { nonce: s.nonce }), 'not started');
  ok('after the wait the code pays 10 coins once; the same code cannot be used again');

  // use up the day
  for (let i = 0; i < 9; i++) {
    const n = await call('POST /api/reward/start', a, APP);
    Date.now = () => realNow() + 30000 + i * 1000;           // always later than the start by >10s
    const x = await call('POST /api/reward/claim', a, APP, { nonce: n.nonce });
    assert.strictEqual(x.left, 8 - i);
    Date.now = () => realNow() + 12000;
  }
  Date.now = realNow;
  assert.strictEqual((await call('GET /api/reward', a, APP)).left, 0);
  await fails(429, () => call('POST /api/reward/start', a, APP), 'tomorrow');
  ok('10 adverts a day, then it stops until tomorrow');

  const b = user('bola');
  await fails(403, () => call('POST /api/coins/buy', b, APP, { pack: 'c200', email: 'b@example.com' }), 'cannot be bought in the app');
  await fails(403, () => call('POST /api/premium/buy', b, APP, { email: 'b@example.com' }), 'cannot be bought in the app');
  ok('buying coins or Premium is refused inside the app');

  process.env.REWARD_ADS = 'off';
  await fails(503, () => call('POST /api/reward/start', b, APP), 'not available');
  delete process.env.REWARD_ADS;
  ok('REWARD_ADS=off switches it off');

  console.log(`\n${passed} checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
