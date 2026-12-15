'use strict';
// Run with: npm test (or: node scripts/lifeline-test.js)
// Quiz lifelines: 50/50 (10 coins) and Ask the room (15 coins) in solo rounds and marathons.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-ll-'));
process.env.CHAT_MIN_GAP_MS = '0';
const { db, newUser, sql } = require('../src/db');
const Trivia = require('../src/trivia');
const Quiz = require('../src/quiz');
const H = {};
const route = (m, p, h) => { H[`${m} ${p}`] = h; };
require('../src/routes/chat')({ route });
require('../src/routes/quiz')({ route });
require('../src/routes/lifelines')({ route });
Trivia.setOpen(true);
const user = (n, coins = 100) => { const u = newUser(n, 'x'); db.users[u.id] = u; u.coins = coins; return u; };
const call = async (k, u, { params = {}, body = {}, query = {} } = {}) => H[k]({ user: u, params, body, query, req: {} });
const fails = async (fn, status) => { try { await fn(); } catch (e) { assert.strictEqual(e.status, status, e.message); return e.message; } assert.fail('should have failed'); };
let passed = 0; const ok = (n) => { passed++; console.log('  ok  ' + n); };
const qs = Array.from({ length: 6 }, (_, i) => ({ q: `Question ${i}?`, options: ['one', 'two', 'three', 'four'], answer: i % 4, explain: '' }));
const startRound = async (u, kind = 'solo') => {
  const code = Quiz.createRow({ host: u.id, title: 'Round', topic: 'Naija', secs: 20, questions: qs, kind, category: 'culture' });
  const v = await call('GET /api/quiz/:code/play', u, { params: { code } });
  return { code, v };
};

(async () => {
  const ada = user('ada'), bola = user('bola'), chi = user('chi'), dayo = user('dayo');
  const { code, v } = await startRound(ada);
  assert.deepStrictEqual(v.lifelines.cost, { fifty: 10, ask: 15 }); assert.strictEqual(v.lifelines.left, 3); assert.strictEqual(v.lifelines.fifty, null);
  ok('a solo round shows the lifelines with their prices and how many are left');

  // 50/50
  const f = await call('POST /api/quiz/:code/lifeline', ada, { params: { code }, body: { kind: 'fifty' } });
  assert.strictEqual(f.remove.length, 2); assert.strictEqual(ada.coins, 90);
  const order = Quiz.orderFor(code, ada.id, 0, 4); const correctPos = order.indexOf(qs[0].answer);
  assert.ok(!f.remove.includes(correctPos), 'the right answer is never removed');
  const again = await call('POST /api/quiz/:code/lifeline', ada, { params: { code }, body: { kind: 'fifty' } });
  assert.deepStrictEqual(again.remove, f.remove); assert.strictEqual(ada.coins, 90, 'no second charge for the same question');
  const reload = await call('GET /api/quiz/:code/play', ada, { params: { code } });
  assert.deepStrictEqual(reload.lifelines.fifty, f.remove);
  ok('50/50 costs 10 coins, never removes the right answer, and is not charged twice for one question');

  // ask the room
  const a = await call('POST /api/quiz/:code/lifeline', ada, { params: { code }, body: { kind: 'ask' } });
  assert.strictEqual(ada.coins, 75); assert.ok(a.id);
  let room = await call('GET /api/chat', bola);
  const card = room.messages.find((m) => m.poll);
  assert.ok(card, 'the question appears in the chat room'); assert.strictEqual(card.poll.question, 'Question 0?'); assert.strictEqual(card.poll.counts, null);
  assert.ok(!JSON.stringify(card).includes('answer'), 'no answer is sent');
  assert.strictEqual(card.username, 'ada');
  ok('Ask the room costs 15 coins and posts the question to the chat room without any answer');

  const bolaBefore = bola.coins;
  const vr = await call('POST /api/quizpoll/:id/vote', bola, { params: { id: a.id }, body: { idx: 2 } });
  assert.strictEqual(vr.reward, 1); assert.strictEqual(bola.coins, bolaBefore + 1);
  await call('POST /api/quizpoll/:id/vote', chi, { params: { id: a.id }, body: { idx: 2 } });
  await fails(() => call('POST /api/quizpoll/:id/vote', bola, { params: { id: a.id }, body: { idx: 1 } }), 409);
  await fails(() => call('POST /api/quizpoll/:id/vote', ada, { params: { id: a.id }, body: { idx: 1 } }), 400);
  await fails(() => call('POST /api/quizpoll/:id/vote', dayo, { params: { id: a.id }, body: { idx: 9 } }), 400);
  const res = await call('GET /api/quizpoll/:id', ada, { params: { id: a.id } });
  assert.deepStrictEqual(res.counts, [0, 0, 2, 0]); assert.strictEqual(res.total, 2);
  const hidden = await call('GET /api/quizpoll/:id', dayo, { params: { id: a.id } });
  assert.strictEqual(hidden.counts, null, 'you only see the votes after you vote');
  room = await call('GET /api/chat', bola);
  assert.deepStrictEqual(room.messages.find((m) => m.poll).poll.counts, [0, 0, 2, 0]);
  ok('voters get 1 coin for a vote; everybody can vote once; the asker sees the tally; others see it after they vote; no self-votes');

  // voting closes after 30 seconds
  sql.prepare('UPDATE quiz_polls SET ends = ?').run(Date.now() - 1000);
  await fails(() => call('POST /api/quizpoll/:id/vote', dayo, { params: { id: a.id }, body: { idx: 0 } }), 409);
  assert.deepStrictEqual((await call('GET /api/quizpoll/:id', dayo, { params: { id: a.id } })).counts, [0, 0, 2, 0]);
  ok('voting closes after the time and then everybody sees the result');

  // block: votes of a blocked player are ignored by the asker
  require('../src/safety').block(ada, chi);
  assert.deepStrictEqual((await call('GET /api/quizpoll/:id', ada, { params: { id: a.id } })).counts, [0, 0, 1, 0]);
  ok('votes from a player the asker blocked are not counted');

  // limits: 3 per game, one ask every 2 minutes, enough coins, solo/marathon only
  const b = await startRound(bola); bola.coins = 100;
  await call('POST /api/quiz/:code/lifeline', bola, { params: { code: b.code }, body: { kind: 'fifty' } });
  await call('POST /api/quiz/:code/lifeline', bola, { params: { code: b.code }, body: { kind: 'ask' } });
  await fails(() => call('POST /api/quiz/:code/lifeline', ada, { params: { code: b.code }, body: { kind: 'fifty' } }), 400);   // not her round
  const ans = await call('POST /api/quiz/:code/answer', bola, { params: { code: b.code }, body: { q: 0, idx: 0 } });
  assert.ok('ok' in ans);
  await call('GET /api/quiz/:code/play', bola, { params: { code: b.code } });
  await call('POST /api/quiz/:code/lifeline', bola, { params: { code: b.code }, body: { kind: 'fifty' } });
  await fails(() => call('POST /api/quiz/:code/lifeline', bola, { params: { code: b.code }, body: { kind: 'ask' } }), 400);   // that would be a 4th
  assert.strictEqual(bola.coins, 100 - 10 - 15 - 10, 'a refused lifeline costs nothing');
  const eve = user('eve'); const e1 = await startRound(eve); const e2 = await startRound(eve);
  await call('POST /api/quiz/:code/lifeline', eve, { params: { code: e1.code }, body: { kind: 'ask' } });
  await fails(() => call('POST /api/quiz/:code/lifeline', eve, { params: { code: e2.code }, body: { kind: 'ask' } }), 429);
  assert.strictEqual(eve.coins, 85);
  const c2 = await startRound(chi); chi.coins = 5;
  await fails(() => call('POST /api/quiz/:code/lifeline', chi, { params: { code: c2.code }, body: { kind: 'fifty' } }), 402);
  assert.strictEqual(chi.coins, 5);
  ok('refused lifelines cost nothing: not enough coins, ask too soon, or not your round');

  const d = await startRound(dayo); dayo.coins = 200;
  for (let i = 0; i < 3; i++) {
    await call('POST /api/quiz/:code/lifeline', dayo, { params: { code: d.code }, body: { kind: 'fifty' } });
    await call('POST /api/quiz/:code/answer', dayo, { params: { code: d.code }, body: { q: i, idx: 0 } });
    await call('GET /api/quiz/:code/play', dayo, { params: { code: d.code } });
  }
  await fails(() => call('POST /api/quiz/:code/lifeline', dayo, { params: { code: d.code }, body: { kind: 'fifty' } }), 400);
  const ct = await startRound(dayo, 'contest');
  await fails(() => call('POST /api/quiz/:code/lifeline', dayo, { params: { code: ct.code }, body: { kind: 'fifty' } }), 400);
  assert.strictEqual(ct.v.lifelines, null);
  ok('at most 3 lifelines a game, and none in contests or matches');
  // the daily limit: 10 coins a day, the vote still counts after that
  const voter = user('vera', 0);
  const LL = require('../src/lifelines');
  let got = 0; for (let i = 0; i < 12; i++) got += LL.rewardVoter(voter);
  assert.strictEqual(got, 10); assert.strictEqual(voter.coins, 10);
  ok('a voter can earn at most 10 thank-you coins a day');
  console.log(`\nlifeline-test: ${passed} checks passed`);
})().catch((e) => { console.error(e); process.exit(1); });
