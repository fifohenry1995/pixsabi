'use strict';
// Run with: npm test (or: node scripts/entryfee-test.js)
// Checks the race entry fee: paused by default with a clear message, the owner's switch, who pays what, refunds, the winner's 70%
// reward and the game's 30%, plus the device and install counts.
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
  const boss = user('boss'), host = user('Hosty'), ada = user('Ada'), bola = user('Bola', 20);

  // ---- paused by default ----
  assert.strictEqual(EntryFee.isOpen(), false);
  await fails(403, () => call('POST /api/challenges', host, { body: { ...base, stake: 50 } }), 'This feature is not available currently.');
  assert.strictEqual(host.coins, 500, 'no coins taken');
  const free = await call('POST /api/challenges', host, { body: base });
  assert.strictEqual(db.challenges[free.id].stake, 0);
  ok('paused by default: a race with an entry fee says "This feature is not available currently." and takes nothing; free races still work');

  // ---- the owner's switch ----
  await fails(404, () => call('GET /api/admin/entryfee', host));
  await fails(404, () => call('PUT /api/admin/entryfee/settings', host, { body: { open: true } }));
  let info = await call('GET /api/admin/entryfee', boss);
  assert.deepStrictEqual([info.open, info.percent], [false, 70]);
  await call('PUT /api/admin/entryfee/settings', boss, { body: { open: true } });
  assert.strictEqual((await call('GET /api/admin/entryfee', boss)).open, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'entryfee.json'), 'utf8')).open, true, 'the switch is saved');
  ok('only the owner sees and flips the switch, and it is saved');

  // ---- creating and joining ----
  for (const bad of [5, 2000, 12.5, -10, 'abc']) await fails(400, () => call('POST /api/challenges', host, { body: { ...base, stake: bad } }));
  const made = await call('POST /api/challenges', host, { body: { ...base, stake: 50 } });
  const id = made.id; const ch = db.challenges[id];
  assert.deepStrictEqual([host.coins, ch.stake, ch.pot], [450, 50, 50]);
  const pv = await call('GET /api/challenge-preview/:code', ada, { params: { code: id } });
  assert.deepStrictEqual([pv.stake, pv.winnerPercent], [50, 70]);
  await call('POST /api/challenges/join', ada, { body: { code: id } });
  assert.deepStrictEqual([ada.coins, ch.pot], [450, 100]);
  await fails(402, () => call('POST /api/challenges/join', bola, { body: { code: id } }), 'entry fee');
  assert.strictEqual(bola.coins, 20);
  ok('fees must be 10 to 1000 whole coins; host and joiners pay once; a player who cannot afford it is turned away');

  // ---- paused again: nobody new can join, coins already paid stay safe ----
  const cyd = user('Cyd');
  await call('PUT /api/admin/entryfee/settings', boss, { body: { open: false } });
  await fails(403, () => call('POST /api/challenges/join', cyd, { body: { code: id } }), 'This feature is not available currently.');
  assert.strictEqual(cyd.coins, 500);
  await fails(403, () => call('POST /api/challenges', cyd, { body: { ...base, stake: 20 } }), 'not available');
  await call('PUT /api/admin/entryfee/settings', boss, { body: { open: true } });
  ok('while paused nobody can join or create a race with a fee, and nothing is taken');

  // ---- winner reward: 70%, the game keeps 30% ----
  await call('POST /api/challenges/:id/start', host, { params: { id } });
  ch.players[ada.id].solved = 3; ch.players[host.id].solved = 1;
  const adaBefore = ada.coins;
  ch.startedAt -= 24 * 3600 * 1000 * 4; dbm.flush();
  R.endTimedRaces(); R.sweepStale && R.sweepStale();
  if (ch.status !== 'finished') { ch.timeLimitMin = 5; ch.startedAt = Date.now() - 6 * 60000; R.endTimedRaces(); }
  assert.strictEqual(ch.status, 'finished');
  assert.strictEqual(ch.winner, ada.id);
  assert.strictEqual(ada.coins, adaBefore + 70, 'the winner receives 70 of the 100 coins');
  assert.strictEqual(ch.kept, 30);
  const t = EntryFee.totals();
  assert.deepStrictEqual([t.races, t.fees, t.paid, t.kept], [1, 100, 70, 30]);
  assert.strictEqual(EntryFee.winnerShare(101), 70, 'an odd coin stays with the game');
  const seen = await call('GET /api/challenges/:id', ada, { params: { id } });
  assert.strictEqual(seen.prize, 70);
  const words = []; JSON.stringify(seen, (k, v) => { if (typeof v === 'string') words.push(v); return v; });
  assert.ok(!/stake|\bpot\b|\bbet\b|gambl/i.test(words.join(' ')), 'no gambling wording in what players are sent');
  info = await call('GET /api/admin/entryfee', boss);
  assert.deepStrictEqual([info.totals.fees, info.totals.paid, info.totals.kept], [100, 70, 30]);
  ok('the winner receives 70% of the entry fees, the game keeps 30%, and the owner sees the totals');

  // ---- refunds: cancelled lobby ----
  const m2 = await call('POST /api/challenges', host, { body: { ...base, stake: 40 } });
  const hb = host.coins;
  await call('POST /api/challenges/join', ada, { body: { code: m2.id } });
  await call('POST /api/challenges/:id/cancel', host, { params: { id: m2.id } });
  assert.strictEqual(host.coins, hb + 40); assert.strictEqual(ada.coins, adaBefore + 70);
  assert.deepStrictEqual(EntryFee.totals().fees, 100, 'refunded fees are not counted as income');
  ok('a cancelled race gives every entry fee back');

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

  console.log(`\n${passed} entry fee checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
