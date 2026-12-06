'use strict';
// Run with: npm test (or: node scripts/treasures-test.js)
// Checks Treasures: the owner's upload, the unlock-with-points and buy-with-coins rules, hidden pictures until owned, the badge, and the file route.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-tre-'));
process.env.DATA_DIR = tmp;
process.env.TREASURES_DIR = path.join(tmp, 'treasures');
process.env.ADMIN_USER = 'boss';
const { db, newUser } = require('../src/db');
const handlers = {};
const route = (method, pattern, handler) => { handlers[`${method} ${pattern}`] = handler; };
require('../src/routes/treasures')({ route });
require('../src/routes/admin')({ route });
require('../src/routes/auth')({ route, sessionCookie: () => '', clearCookie: () => '' });
const T = require('../src/treasures');
const user = (name, coins = 500, points = 0) => { const u = newUser(name, 'x'); db.users[u.id] = u; u.coins = coins; u.points = points; return u; };
const call = async (key, u, { params = {}, body = {} } = {}) => handlers[key]({ user: u, params, body, query: {}, headers: {}, req: { headers: {} } });
async function fails(status, fn, text) {
  try { await fn(); } catch (e) { assert.strictEqual(e.status, status, `expected ${status}, got ${e.status}: ${e.message}`); if (text) assert.ok(e.message.includes(text), e.message); return; }
  assert.fail(`expected a ${status} error`);
}
let passed = 0;
const ok = (n) => { passed++; console.log('  ok  ' + n); };
// a tiny but real MP4 header and a real PNG header, enough for the file-type check
const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(400, 1)]);
const png = Buffer.concat([Buffer.from([0x89]), Buffer.from('PNG\r\n\x1a\n'), Buffer.alloc(400, 2)]);
const du = (mime, b) => `data:${mime};base64,${b.toString('base64')}`;

(async () => {
  const boss = user('boss'), ada = user('Ada', 500, 100), bola = user('Bola', 30, 5000);
  // ---- the owner adds treasures ----
  await fails(404, () => call('GET /api/admin/treasures', ada));
  await fails(404, () => call('POST /api/admin/treasures', ada, { body: { file: du('video/mp4', mp4), name: 'x', price: 10 } }));
  await fails(400, () => call('POST /api/admin/treasures', boss, { body: { file: du('video/mp4', mp4), name: '', price: 10 } }), 'name');
  await fails(400, () => call('POST /api/admin/treasures', boss, { body: { file: du('video/mp4', mp4), name: 'Zeus', price: 0, unlockPoints: 0 } }), 'neither');
  await fails(400, () => call('POST /api/admin/treasures', boss, { body: { file: du('video/mp4', png), name: 'Fake', price: 5 } }), 'not a real MP4');
  await fails(400, () => call('POST /api/admin/treasures', boss, { body: { file: du('application/pdf', png), name: 'Fake', price: 5 } }), 'JPG, PNG, GIF, MP4 or WEBM');
  let a = await call('POST /api/admin/treasures', boss, { body: { file: du('video/mp4', mp4), name: 'Zeus', blurb: 'God of thunder', rarity: 'legendary', price: 200, unlockPoints: 3000 } });
  await call('POST /api/admin/treasures', boss, { body: { file: du('image/png', png), name: 'Kente Crown', rarity: 'bogus', price: 50 } });
  await call('POST /api/admin/treasures', boss, { body: { file: du('image/png', png), name: 'Hidden', price: 0, unlockPoints: 0, active: false } });
  a = await call('GET /api/admin/treasures', boss);
  assert.strictEqual(a.items.length, 3);
  const zeus = a.items.find((i) => i.name === 'Zeus'), crown = a.items.find((i) => i.name === 'Kente Crown');
  assert.strictEqual(crown.rarity, 'common', 'an unknown rarity becomes common');
  assert.ok(fs.existsSync(T.fileOf(zeus)));
  ok('the owner adds treasures; fake or empty files and missing prices are refused; only the owner can');

  // ---- what players see ----
  let l = await call('GET /api/treasures', ada);
  assert.strictEqual(l.items.length, 2, 'inactive treasures are hidden');
  const lz = l.items.find((i) => i.name === 'Zeus');
  assert.strictEqual(lz.owned, false); assert.ok(lz.url.startsWith('/treasure/'), 'locked treasures still show their picture so players see what they are getting');
  assert.strictEqual(lz.canBuy, true); assert.strictEqual(lz.canUnlockFree, false);
  assert.strictEqual((await call('GET /api/treasures', bola)).items.find((i) => i.name === 'Zeus').canUnlockFree, true);
  ok('players see active treasures only; locked ones still show their picture; rules shown per player');

  // ---- buying ----
  await fails(402, () => call('POST /api/treasures/:id/get', bola, { params: { id: crown.id } }), 'You need 50 coins');
  // Bola has 5000 points but the crown has no points unlock and costs 50 coins; she has 30
  l = await call('POST /api/treasures/:id/get', ada, { params: { id: crown.id } });
  assert.strictEqual(ada.coins, 450); assert.strictEqual(l.how, 'bought');
  assert.strictEqual(l.items.find((i) => i.id === crown.id).owned, true);
  assert.ok(l.items.find((i) => i.id === crown.id).url.startsWith('/treasure/'));
  assert.strictEqual(ada.showcase, crown.id, 'the first treasure is shown by default');
  await fails(409, () => call('POST /api/treasures/:id/get', ada, { params: { id: crown.id } }), 'already');
  assert.strictEqual(ada.coins, 450, 'never charged twice');
  ok('buying takes the coins once, shows the treasure and makes it the badge');

  // ---- unlocking with points ----
  const z = await call('POST /api/treasures/:id/get', bola, { params: { id: zeus.id } });
  assert.strictEqual(z.how, 'unlocked'); assert.strictEqual(bola.coins, 30, 'unlocking with points costs no coins');
  ok('enough points unlocks a treasure free');

  // ---- showcase ----
  await fails(403, () => call('POST /api/treasures/showcase', ada, { body: { id: zeus.id } }), 'do not have');
  await call('POST /api/treasures/:id/get', ada, { params: { id: zeus.id } });   // 200 coins
  assert.strictEqual(ada.coins, 250);
  const s = await call('POST /api/treasures/showcase', ada, { body: { id: zeus.id } });
  assert.strictEqual(s.showcase.name, 'Zeus');
  const off = await call('POST /api/treasures/showcase', ada, { body: { id: null } });
  assert.strictEqual(off.showcase, null);
  ok('only owned treasures can be shown; the badge can be switched off');

  // ---- unavailable ----
  const free = (await call('POST /api/admin/treasures', boss, { body: { file: du('image/png', png), name: 'Points only', price: 0, unlockPoints: 99999 } })).items.find((i) => i.name === 'Points only');
  await fails(403, () => call('POST /api/treasures/:id/get', ada, { params: { id: free.id } }), 'Reach 99999 points');
  ok('a points-only treasure cannot be bought with coins');

  // ---- edit and delete ----
  const e = await call('PUT /api/admin/treasures/:id', boss, { params: { id: crown.id }, body: { name: 'Kente Crown', rarity: 'epic', price: 75, unlockPoints: 0 } });
  assert.strictEqual(e.items.find((i) => i.id === crown.id).price, 75);
  await call('DELETE /api/admin/treasures/:id', boss, { params: { id: crown.id } });
  assert.ok(!fs.existsSync(T.fileOf(crown)));
  assert.strictEqual(T.showcaseOf(Object.assign({}, ada, { showcase: crown.id })), null, 'a deleted treasure is no longer shown');
  const pv = require('../src/treasures').ownedList(ada);
  assert.deepStrictEqual(pv.map((x) => x.name).sort(), ['Zeus']);
  ok('the owner can edit prices and delete a treasure (its file goes too)');

  console.log(`\n${passed} treasure checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
