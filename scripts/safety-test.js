'use strict';
// Run with: npm test (or: node scripts/safety-test.js)
// Checks report and block: blocking hides messages and stops private messages and alerts both ways, unblocking brings it back,
// reports are stored for the admin (with the message text), spam limits, and the admin cannot be blocked.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-safety-'));
process.env.ADMIN_USER = 'boss';
process.env.CHAT_MIN_GAP_MS = '0';

const { db, newUser, inbox } = require('../src/db');
const Notify = require('../src/notify');
const handlers = {};
const reg = { route: (m, p, h) => { handlers[`${m} ${p}`] = h; } };
require('../src/routes/chat')(reg);
require('../src/routes/safety')(reg);
const user = (name) => { const u = newUser(name, 'x'); db.users[u.id] = u; db.users[name.toLowerCase()] = u; return u; };
const call = async (key, u, o = {}) => handlers[key]({ user: u, params: o.params || {}, body: o.body || {}, query: o.query || {}, req: {} });
async function fails(status, fn) { try { await fn(); } catch (e) { assert.strictEqual(e.status, status, e.message); return; } assert.fail('expected ' + status); }
let passed = 0; const ok = (n) => { passed++; console.log('  ok  ' + n); };

(async () => {
  const boss = user('boss'), ada = user('ada'), bola = user('bola'), chi = user('chi');
  const m1 = (await call('POST /api/chat', bola, { body: { text: 'hello room' } })).message;
  const seen = async (u) => (await call('GET /api/chat', u)).messages.map((m) => m.text);
  assert.ok((await seen(ada)).includes('hello room'));

  // block hides the room messages for the blocker only
  await call('POST /api/blocks', ada, { body: { username: 'bola' } });
  assert.ok(!(await seen(ada)).includes('hello room'), 'blocked player is hidden');
  assert.ok((await seen(chi)).includes('hello room'), 'others still see it');
  assert.deepStrictEqual((await call('GET /api/blocks', ada)).blocked, [{ username: 'bola' }]);
  ok('blocking hides that player\'s room messages for the blocker only');

  // private messages stop both ways
  await fails(403, () => call('POST /api/chat', ada, { body: { to: 'bola', text: 'hi' } }));
  await fails(403, () => call('POST /api/chat', bola, { body: { to: 'ada', text: 'hi' } }));
  ok('private messages are refused both ways');

  // alerts from the blocked player are not delivered
  assert.strictEqual(Notify.notify(ada.id, { kind: 'challenge', from: bola.id, title: 'x', body: 'y', url: '#/' }), false);
  assert.strictEqual(Notify.notify(ada.id, { kind: 'challenge', from: chi.id, title: 'x', body: 'y', url: '#/' }), true);
  ok('alerts from a blocked player are dropped, others still arrive');

  // cannot block yourself or the admin; unknown player
  await fails(404, () => call('POST /api/blocks', ada, { body: { username: 'ada' } }));
  await fails(400, () => call('POST /api/blocks', ada, { body: { username: 'boss' } }));
  await fails(404, () => call('POST /api/blocks', ada, { body: { username: 'nobody' } }));
  ok('you cannot block yourself, the admin or a missing player');

  // unblock brings everything back
  await call('DELETE /api/blocks/:name', ada, { params: { name: 'bola' } });
  assert.ok((await seen(ada)).includes('hello room'));
  await call('POST /api/chat', ada, { body: { to: 'bola', text: 'hi again' } });
  ok('unblocking brings messages back');

  // reports
  await call('POST /api/report', ada, { body: { username: 'bola', reason: 'Spam', messageId: m1.id } });
  await call('POST /api/report', ada, { body: { username: 'chi', reason: 'not a real reason' } });
  const list = (await call('GET /api/admin/reports', boss)).reports;
  assert.strictEqual(list.length, 2);
  const r = list.find((x) => x.about === 'bola');
  assert.deepStrictEqual([r.by, r.reason, r.kind, r.text, r.done], ['ada', 'Spam', 'room message', 'hello room', false]);
  assert.strictEqual(list.find((x) => x.about === 'chi').reason, 'Other');
  await fails(404, () => call('GET /api/admin/reports', ada));
  await call('POST /api/admin/reports/:id/done', boss, { params: { id: r.id }, body: {} });
  assert.strictEqual((await call('GET /api/admin/reports', boss)).reports.find((x) => x.id === r.id).done, true);
  ok('reports are saved with the message text, only the admin can read them, and they can be marked handled');

  // a message from somebody else cannot be attached to a report about another player
  await call('POST /api/report', chi, { body: { username: 'ada', reason: 'Spam', messageId: m1.id } });
  assert.strictEqual((await call('GET /api/admin/reports', boss)).reports[0].text, '', 'message must belong to the reported player');
  // a private message between two other players cannot be copied into a report
  const dm = (await call('POST /api/chat', bola, { body: { to: 'chi', text: 'secret' } })).message;
  await call('POST /api/report', ada, { body: { username: 'bola', reason: 'Spam', messageId: dm.id } });
  assert.strictEqual((await call('GET /api/admin/reports', boss)).reports[0].text, '', 'private messages are only attached by the person who received them');
  ok('a report can only quote messages the reporter could see');

  // spam limit: 8 an hour
  for (let i = 0; i < 12; i++) { try { await call('POST /api/report', bola, { body: { username: 'chi', reason: 'Spam' } }); } catch (e) { assert.strictEqual(e.status, 429); passed += 0; } }
  const mine = (await call('GET /api/admin/reports', boss)).reports.filter((x) => x.by === 'bola');
  assert.ok(mine.length <= 8, 'limited to 8 an hour');
  ok('one player cannot flood the admin with reports');

  console.log(`\n${passed} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
