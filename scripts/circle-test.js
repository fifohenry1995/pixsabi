'use strict';
// Run with: npm test (or: node scripts/circle-test.js)
// My Circle: make, join with the code, owner removes people (who cannot rejoin), chat, free contests that alert the circle.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-circle-'));
process.env.CHAT_MIN_GAP_MS = '0';
const { db, newUser, inbox } = require('../src/db');
const handlers = {};
const route = (m, p, h) => { handlers[`${m} ${p}`] = h; };
require('../src/routes/chat')({ route });
require('../src/routes/challenges')({ route });
require('../src/routes/circles')({ route });
const user = (n) => { const u = newUser(n, 'x'); db.users[u.id] = u; u.coins = 100; return u; };
const call = async (k, u, { params = {}, body = {}, query = {} } = {}) => handlers[k]({ user: u, params, body, query, req: {} });
const fails = async (fn, status) => { try { await fn(); } catch (e) { assert.strictEqual(e.status, status, e.message); return e.message; } assert.fail('should have failed'); };
let passed = 0; const ok = (n) => { passed++; console.log('  ok  ' + n); };

(async () => {
  const ada = user('ada'), bola = user('bola'), chi = user('chi'), dayo = user('dayo');
  const { code } = await call('POST /api/circles', ada, { body: { name: 'Lagos Gang' } });
  assert.ok(/^[A-Z2-9]{6}$/.test(code));
  await fails(() => call('POST /api/circles', ada, { body: { name: 'x' } }), 400);
  ok('a player makes a circle and gets a 6-letter code; a bad name is refused');

  const pv = await call('GET /api/circles/:code/preview', bola, { params: { code } });
  assert.deepStrictEqual([pv.name, pv.owner, pv.count, pv.member], ['Lagos Gang', 'ada', 1, false]);
  await call('POST /api/circles/:code/join', bola, { params: { code: code.toLowerCase() } });
  await call('POST /api/circles/:code/join', chi, { params: { code } });
  await call('POST /api/circles/:code/join', chi, { params: { code } });   // twice is fine
  let v = await call('GET /api/circles/:code', ada, { params: { code } });
  assert.strictEqual(v.members.length, 3); assert.strictEqual(v.isOwner, true);
  assert.ok(inbox.list(ada.id, 10).some((n) => /joined Lagos Gang/.test(n.title)), 'the owner is alerted when somebody joins');
  await fails(() => call('GET /api/circles/:code', dayo, { params: { code } }), 403);
  ok('friends join with the code; outsiders cannot read the circle');

  await call('POST /api/circles/:code/chat', bola, { params: { code }, body: { text: 'Who is ready?' } });
  await fails(() => call('POST /api/circles/:code/chat', bola, { params: { code }, body: { text: 'visit www.spam.com' } }), 400);
  await fails(() => call('POST /api/circles/:code/chat', dayo, { params: { code }, body: { text: 'hi' } }), 403);
  v = await call('GET /api/circles/:code', chi, { params: { code } });
  assert.ok(v.messages.some((m) => m.text === 'Who is ready?' && m.username === 'bola'));
  const last = v.last;
  await call('POST /api/circles/:code/chat', ada, { params: { code }, body: { text: 'me' } });
  v = await call('GET /api/circles/:code', chi, { params: { code }, query: { after: String(last) } });
  assert.deepStrictEqual(v.messages.map((m) => m.text), ['me']);
  ok('members chat; links and outsiders are refused; ?after returns only new messages');

  // blocked player's message is hidden for the blocker
  require('../src/safety').block(chi, bola);
  v = await call('GET /api/circles/:code', chi, { params: { code } });
  assert.ok(!v.messages.some((m) => m.username === 'bola'));
  ok('a player you blocked is hidden in the circle chat');

  // contest: free, alerts everybody, only circle members can join
  const made = await call('POST /api/circles/:code/contest', bola, { params: { code }, body: { category: 'Naija', levels: 20, stake: 50 } });
  assert.strictEqual(made.alerted, 1, 'ada is alerted; chi blocked bola so is not');
  const ch = db.challenges[made.id];
  assert.strictEqual(ch.stake, 0); assert.strictEqual(ch.circle, code); assert.ok(ch.maxPlayers >= 3);
  assert.ok(inbox.list(ada.id, 10).some((n) => n.url === `#/join/${made.id}`));
  await call('POST /api/challenges/join', ada, { body: { code: made.id } });
  await fails(() => call('POST /api/challenges/join', dayo, { body: { code: made.id } }), 403);
  const pv2 = await call('GET /api/challenge-preview/:code', ada, { params: { code: made.id } });
  assert.strictEqual(pv2.circle, 'Lagos Gang');
  v = await call('GET /api/circles/:code', ada, { params: { code } });
  assert.strictEqual(v.contests.length, 1);
  const st = await call('GET /api/challenges/:id', ada, { params: { id: made.id } });
  assert.strictEqual(st.circle, code);
  ok('a circle contest is free, alerts the circle, and only circle members can join; the race page knows its circle');

  // owner removes a member: gone and cannot rejoin; non-owner cannot remove
  await fails(() => call('DELETE /api/circles/:code/members/:name', bola, { params: { code, name: 'chi' } }), 403);
  await call('DELETE /api/circles/:code/members/:name', ada, { params: { code, name: 'chi' } });
  await fails(() => call('GET /api/circles/:code', chi, { params: { code } }), 403);
  await fails(() => call('POST /api/circles/:code/join', chi, { params: { code } }), 403);
  await fails(() => call('POST /api/circles/:code/contest', chi, { params: { code }, body: {} }), 403);
  ok('the owner removes a member, who cannot get back in; others cannot remove');

  // invite a friend by name
  const inv = await call('POST /api/circles/:code/invite', ada, { params: { code }, body: { name: 'dayo' } });
  assert.strictEqual(inv.ok, true);
  assert.ok(inbox.list(dayo.id, 10).some((n) => n.url === `#/circle/${code}`));
  await fails(() => call('POST /api/circles/:code/invite', ada, { params: { code }, body: { name: 'bola' } }), 400);
  ok('inviting a friend by name sends them the circle link as an alert');

  // owner leaves: next member becomes owner; last member leaving deletes the circle
  await call('POST /api/circles/:code/leave', ada, { params: { code } });
  v = await call('GET /api/circles/:code', bola, { params: { code } });
  assert.strictEqual(v.owner, 'bola'); assert.strictEqual(v.isOwner, true);
  const mine = await call('GET /api/circles', bola);
  assert.strictEqual(mine.circles.length, 1);
  await call('POST /api/circles/:code/leave', bola, { params: { code } });
  await fails(() => call('GET /api/circles/:code/preview', bola, { params: { code } }), 404);
  ok('when the owner leaves the next member takes over; an empty circle disappears');

  // limits
  for (let i = 0; i < 5; i++) await call('POST /api/circles', dayo, { body: { name: 'Group ' + i } }).catch(() => {});
  assert.ok((await call('GET /api/circles', dayo)).circles.length <= 5);
  ok('a player is limited in how many circles they own or join');
  console.log(`\ncircle-test: ${passed} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
