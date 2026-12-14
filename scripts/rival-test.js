'use strict';
// Run with: npm test (or: node scripts/rival-test.js)
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-rival-'));
const { db, newUser, flush } = require('../src/db');
const Rival = require('../src/rival');
const handlers = {};
require('../src/routes/rival')({ route: (m, p, h) => { handlers[`${m} ${p}`] = h; } });
const user = (n, pts) => { const u = newUser(n, 'x'); u.points = pts; db.users[u.id] = u; db.users[u.id] = u; return u; };
let passed = 0; const ok = (n) => { passed++; console.log('  ok  ' + n); };
const call = (k, u) => handlers[k]({ user: u, params: {}, body: {}, query: {}, req: {} });

const a = user('ada', 820);
user('bola', 860); user('chi', 900); user('dayo', 700); user('eze', 2000);
flush();
let r = call('GET /api/rival', a).rival;
assert.ok(['bola'].includes(r.name), 'the rival is a little ahead, in the near window'); assert.strictEqual(r.gap, 40); assert.strictEqual(r.show, true);
ok('820 points gets a rival on 860 or more, with the gap worked out');
call('POST /api/rival/seen', a);
assert.strictEqual(call('GET /api/rival', a).rival.show, false);
assert.strictEqual(call('GET /api/rival', a).rival.name, r.name);
ok('the pop-up is counted when shown and the rival stays the same all day');
// the pop-up comes back later: not within 4 hours, then up to 3 times a day
const t0 = Date.now();
assert.strictEqual(Rival.view(a, t0 + 3600_000).show, false);
assert.strictEqual(Rival.view(a, t0 + 5 * 3600_000).show, true);
a.rival.shown = 3; a.rival.last = t0 - 9 * 3600_000;
assert.strictEqual(Rival.view(a, t0).show, false);
a.rival.shown = 1; a.rival.last = Date.now();
ok('the pop-up can come back 4 hours later, at most 3 times a day');
a.points = 900; flush();
r = call('GET /api/rival', a).rival; assert.strictEqual(r.passed, true); assert.strictEqual(r.name, 'bola');
ok('passing the rival is noticed');
const top = user('top', 99999); flush(); assert.strictEqual(call('GET /api/rival', top).rival, null);
ok('the top player has no rival');
const lone = user('far', 3000); flush(); assert.strictEqual(call('GET /api/rival', lone).rival.name, 'top'.length ? 'top' : '');
ok('with nobody close, the nearest player above is the rival');
// the morning phone alert: only players with a phone/browser device, once a day, from 8am Lagos time
(async () => {
  const { fcmTokens, inbox } = require('../src/db');
  const p = user('pam', 500); user('quin', 560); user('rex', 640); flush();
  const q2 = db.users['quin']; void q2;
  const morning = new Date(); const lagosHour = Number(morning.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', hour12: false })) % 24;
  const at = (h) => { const d = new Date(); d.setTime(d.getTime() + ((h - lagosHour) * 3600_000)); return d; };
  assert.strictEqual(await Rival.morningPush(at(6)), 0, 'before 8am nothing is sent');
  fcmTokens.put(p.id, 'tok-pam');
  const n = await Rival.morningPush(at(9));
  console.log('  sent', n);
  assert.strictEqual(n, 1);
  assert.ok(inbox.list(p.id, 5).some((x) => x.kind === 'rival' && /points behind!/.test(x.title)));
  assert.strictEqual(await Rival.morningPush(at(10)), 0, 'only once a day');
  ok('the morning rival alert goes once a day to players with a device');
})().then(() => {}).catch((e) => { console.error(e); process.exit(1); });
console.log(`\nrival-test: ${passed} checks passed`);
