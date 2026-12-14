'use strict';
// Run with: npm test (or: node scripts/entryfee-test.js)
// Checks that races are free (an entry fee is ignored; old waiting races are refunded), plus the device and install counts.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-fee-'));
process.env.ADMIN_USER = 'boss';
const dbm = require('../src/db');
const { db, newUser } = dbm;
const handlers = {};
const route = (method, pattern, handler) => { handlers[`${method} ${pattern}`] = handler; };
require('../src/routes/challenges')({ route });
require('../src/routes/admin')({ route });
require('../src/routes/devices')({ route });
const R = require('../src/routes/challenges');
const EntryFee = require('../src/entryfee');
const Devices = require('../src/devices');
const user = (name, coins = 500) => { const u = newUser(name, 'x'); db.users[u.id] = u; u.coins = coins; return u; };
const call = async (key, u, { params = {}, body = {}, query = {}, headers = {} } = {}) => handlers[key]({ user: u, params, body, query, headers: {}, req: { headers } });
async function fails(status, fn, text) {
  try { await fn(); } catch (e) { assert.strictEqual(e.status, status, `expected ${status}, got ${e.status}: ${e.message}`); if (text) assert.ok(e.message.includes(text), e.message); return; }
  assert.fail(`expected a ${status} error`);
}
let passed = 0;
const ok = (n) => { passed++; console.log('  ok  ' + n); };
const base = { category: 'Naija', levels: 20, maxPlayers: 4 };

(async () => {
  const boss = user('boss'), host = user('Hosty'), ada = user('Ada'), bola = user('Bola', 500);

  // ---- races are free: an entry fee in the request is ignored and nothing is taken ----
  const cyd = user('Cyd');
  const withFee = await call('POST /api/challenges', host, { body: { ...base, stake: 50, entryFee: 50 } });
  assert.strictEqual(db.challenges[withFee.id].stake, 0, 'the race is free');
  assert.strictEqual(host.coins, 500, 'no coins are taken');
  await call('POST /api/challenges/join', ada, { body: { code: withFee.id } });
  assert.strictEqual(ada.coins, 500, 'joining is free');
  const pv = await call('GET /api/challenges/preview/:code', ada, { params: { code: withFee.id } }).catch(() => null);
  if (pv) assert.strictEqual(pv.stake, 0);
  ok('a race is always free: an entry fee in the request is ignored, and creating or joining takes no coins');

  // ---- a waiting race that still had an entry fee is refunded once and becomes free ----
  const old = await call('POST /api/challenges', host, { body: base });
  const och = db.challenges[old.id];
  await call('POST /api/challenges/join', bola, { body: { code: old.id } });
  // make it look like a race created before this change: both players paid 50
  host.coins -= 50; bola.coins -= 50; och.stake = 50; och.pot = 100; och.players[host.id].staked = 50; och.players[bola.id].staked = 50;
  const hostBefore = host.coins, bolaBefore = bola.coins;
  assert.strictEqual(R.freeLegacyRaces(), 1);
  assert.strictEqual(host.coins, hostBefore + 50); assert.strictEqual(bola.coins, bolaBefore + 50);
  assert.deepStrictEqual([och.stake, och.pot, och.players[host.id].staked], [0, 0, 0]);
  assert.strictEqual(R.freeLegacyRaces(), 0, 'only once');
  assert.strictEqual(host.coins, hostBefore + 50, 'no second refund');
  ok('a waiting race that still had an entry fee is refunded once and becomes free');

  // ---- the owner no longer has an entry fee switch ----
  assert.strictEqual(handlers['GET /api/admin/entryfee'], undefined);
  assert.strictEqual(handlers['PUT /api/admin/entryfee/settings'], undefined);
  ok('the admin entry fee switch is gone');

  // ---- devices and installs ----
  assert.strictEqual(Devices.typeOf('Mozilla/5.0 (Linux; Android 13; SM-A135F) Chrome/120 Mobile', false), 'android');
  assert.strictEqual(Devices.typeOf('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari', false), 'ios');
  assert.strictEqual(Devices.typeOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari', true), 'ios', 'an iPad that looks like a Mac');
  assert.strictEqual(Devices.typeOf('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari', false), 'laptop');
  assert.strictEqual(Devices.typeOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome', false), 'laptop');
  assert.strictEqual(Devices.typeOf('', false), 'other');
  const ANDROID = 'Mozilla/5.0 (Linux; Android 13) Chrome/120 Mobile', IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', WIN = 'Mozilla/5.0 (Windows NT 10.0) Chrome/120';
  await call('POST /api/device', ada, { body: { standalone: false }, headers: { 'user-agent': ANDROID } });
  await call('POST /api/device', host, { body: { standalone: true }, headers: { 'user-agent': IPHONE } });
  await call('POST /api/device', bola, { body: { standalone: false }, headers: { 'user-agent': WIN } });
  await call('POST /api/device', bola, { body: { installed: true }, headers: { 'user-agent': WIN } });
  await call('POST /api/device', cyd, { body: { standalone: false, installed: false }, headers: { 'user-agent': ANDROID } });
  await fails(404, () => call('GET /api/admin/devices', host));
  const rep = await call('GET /api/admin/devices', boss);
  assert.deepStrictEqual([rep.players.android, rep.players.ios, rep.players.laptop], [2, 1, 1]);
  assert.deepStrictEqual([rep.installed.ios, rep.installed.laptop, rep.installed.android], [1, 1, 0]);
  assert.strictEqual(rep.installedTotal, 2);
  assert.strictEqual(rep.players.unknown, 1, 'the owner has not opened the game on a device yet');
  assert.strictEqual(rep.all, 5);
  await call('POST /api/device', host, { body: { standalone: false }, headers: { 'user-agent': IPHONE } });
  assert.strictEqual(host.installedAt > 0, true, 'once installed, always counted');
  ok('devices: Android, iPhone/iPad, laptops counted once each; installs counted from the install event or the home screen icon; admin only');

  console.log(`\n${passed} free race and device checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
