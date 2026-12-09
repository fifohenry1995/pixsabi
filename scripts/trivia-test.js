'use strict';
// Run with: npm test (or: node scripts/trivia-test.js)
// Checks the quiz categories: locked by default, the starter bank, solo rounds (answers never sent early, resume, scoring),
// code contests, quick match pairing, the daily limit, the weekly category board, and the admin question bank.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-trivia-'));
process.env.ADMIN_USER = 'boss';
const { db, newUser, sql } = require('../src/db');
const Quiz = require('../src/quiz');
const Trivia = require('../src/trivia');

const handlers = {};
const reg = { route: (method, pattern, handler) => { handlers[`${method} ${pattern}`] = handler; } };
require('../src/routes/quiz')(reg);
require('../src/routes/trivia')(reg);
const user = (name) => { const u = newUser(name, 'x'); db.users[u.id] = u; return u; };
const call = async (key, u, { params = {}, body = {} } = {}) => handlers[key]({ user: u, params, body, query: {}, headers: {} });
async function fails(status, fn, text) {
  try { await fn(); } catch (e) { assert.strictEqual(e.status, status, `expected ${status}, got ${e.status}: ${e.message}`); if (text) assert.ok(e.message.includes(text), `message "${e.message}" should include "${text}"`); return; }
  assert.fail(`expected a ${status} error`);
}
let passed = 0;
const ok = (n) => { passed++; console.log('  ok  ' + n); };

// play a whole quiz row as a player: right answers for the first `right` questions, wrong after that
async function playAll(code, u, right = 99) {
  const row = Quiz.rowOf(code), qs = Quiz.parseQ(row);
  let last = null;
  for (let i = 0; i < qs.length; i++) {
    const q = await call('GET /api/quiz/:code/play', u, { params: { code } });
    assert.ok(!('answer' in q) && !('correctIndex' in q) && !JSON.stringify(q).includes('"explain"'), 'the question never carries its answer');
    const order = Quiz.orderFor(code, u.id, i, qs[i].options.length);
    const good = order.indexOf(qs[i].answer);
    const pick = i < right ? good : (good + 1) % qs[i].options.length;
    last = await call('POST /api/quiz/:code/answer', u, { params: { code }, body: { q: i, idx: pick } });
  }
  return last;
}

(async () => {
  const boss = user('Boss'), ada = user('Ada'), bola = user('Bola'), chi = user('Chi');

  // locked by default, the bank comes with starter questions
  assert.strictEqual(Trivia.isOpen(), false);
  await fails(404, () => call('GET /api/trivia', ada));
  await fails(404, () => call('GET /api/trivia/:cat', ada, { params: { cat: 'history' } }));
  await fails(404, () => call('GET /api/admin/trivia', ada));
  const bossView = await call('GET /api/trivia', boss);
  assert.strictEqual(bossView.open, false);
  assert.deepStrictEqual(bossView.categories.map((c) => c.id), ['history', 'bible', 'science', 'football', 'food', 'politics', 'world', 'culture']);
  assert.ok(bossView.categories.every((c) => c.count >= 10 && c.ready), 'every starter category has at least 10 questions');
  const bank = (await call('GET /api/admin/trivia', boss)).questions;
  assert.ok(bank.every((q) => q.options.length === 4 && q.answer >= 0 && q.answer < 4 && new Set(q.options).size === 4 && q.explain), 'starter questions are well formed');
  assert.strictEqual(new Set(bank.map((q) => q.id)).size, bank.length);
  ok('locked by default; only the admin sees it; 8 starter categories with well formed questions');

  await call('PUT /api/admin/trivia/settings', boss, { body: { open: true } });
  const t = await call('GET /api/trivia', ada);
  assert.strictEqual(t.open, true); assert.strictEqual(t.categories.length, 8); assert.strictEqual(t.usedToday, 0);
  await fails(404, () => call('PUT /api/admin/trivia/settings', ada, { body: { open: false } }));
  ok('the admin opens it for players');

  // the hosted-quiz section stays locked on its own
  const hub = await call('GET /api/quiz', ada);
  assert.strictEqual(hub.quizOpen, false); assert.strictEqual(hub.canHost, false); assert.deepStrictEqual(hub.listed, []);
  await fails(404, () => call('POST /api/quiz', ada, { body: { title: 'My own quiz', questions: [] } }));
  ok('opening categories does not open the hosted quizzes');

  // solo round
  let cat = await call('GET /api/trivia/:cat', ada, { params: { cat: 'bible' } });
  assert.strictEqual(cat.category.name, 'Bible'); assert.strictEqual(cat.resume, null); assert.strictEqual(cat.left, 20);
  const s1 = await call('POST /api/trivia/:cat/solo', ada, { params: { cat: 'bible' } });
  assert.match(s1.code, /^[A-Z2-9]{6}$/); assert.strictEqual(s1.resumed, false);
  const row1 = Quiz.rowOf(s1.code);
  assert.strictEqual(row1.kind, 'solo'); assert.strictEqual(row1.category, 'bible'); assert.strictEqual(Quiz.parseQ(row1).length, 10);
  assert.strictEqual(new Set(Quiz.parseQ(row1).map((q) => q.q)).size, 10, 'ten different questions');
  assert.strictEqual((await call('POST /api/trivia/:cat/solo', ada, { params: { cat: 'bible' } })).code, s1.code, 'a round in progress is resumed, not duplicated');
  assert.strictEqual((await call('GET /api/trivia/:cat', ada, { params: { cat: 'bible' } })).resume, s1.code);
  await fails(403, () => call('GET /api/quiz/:code/play', bola, { params: { code: s1.code } }), 'another player');
  const before = ada.points;
  const end = await playAll(s1.code, ada, 7);
  assert.strictEqual(end.done, true); assert.strictEqual(end.correct, 7); assert.ok(end.score >= 700 && end.score <= 1050);
  assert.strictEqual(ada.points, before, 'category scores never touch global points');
  const s2 = await call('POST /api/trivia/:cat/solo', ada, { params: { cat: 'bible' } });
  assert.notStrictEqual(s2.code, s1.code); assert.strictEqual(s2.resumed, false);
  ok('solo rounds: ten different questions, never sent with answers, resumed, scored, private, no global points');

  // weekly category board
  const sb = await call('POST /api/trivia/:cat/solo', bola, { params: { cat: 'bible' } });
  await playAll(sb.code, bola, 10);
  cat = await call('GET /api/trivia/:cat', chi, { params: { cat: 'bible' } });
  assert.deepStrictEqual(cat.board.top.map((x) => x.name), ['Bola', 'Ada']); assert.strictEqual(cat.board.top[0].correct, 10); assert.strictEqual(cat.board.mine, null);
  const sci = await call('GET /api/trivia/:cat', chi, { params: { cat: 'science' } });
  assert.deepStrictEqual(sci.board.top, [], 'boards are per category');
  sql.prepare('UPDATE quiz_plays SET finished_at = ? WHERE code = ?').run(Date.now() - 8 * 86400000, sb.code);
  assert.deepStrictEqual((await call('GET /api/trivia/:cat', chi, { params: { cat: 'bible' } })).board.top.map((x) => x.name), ['Ada'], 'older than 7 days drops off');
  ok('each category has its own board for the last 7 days');

  // code contests
  await fails(400, () => call('POST /api/trivia/:cat/contest', ada, { params: { cat: 'football' }, body: { count: 15 } }), 'Choose 10 or 20');
  await fails(400, () => call('POST /api/trivia/:cat/contest', ada, { params: { cat: 'football' }, body: { count: 10, secs: 5 } }), 'seconds');
  await fails(400, () => call('POST /api/trivia/:cat/contest', ada, { params: { cat: 'football' }, body: { count: 20 } }), 'only 10 questions');
  const c1 = await call('POST /api/trivia/:cat/contest', ada, { params: { cat: 'football' }, body: { count: 10, secs: 15, pub: true } });
  const crow = Quiz.rowOf(c1.code);
  assert.strictEqual(crow.kind, 'contest'); assert.strictEqual(crow.secs, 15); assert.strictEqual(crow.listed, 1); assert.ok(crow.closes_at > Date.now());
  const fb = await call('GET /api/trivia/:cat', bola, { params: { cat: 'football' } });
  assert.strictEqual(fb.contests.length, 1); assert.strictEqual(fb.contests[0].code, c1.code); assert.strictEqual(fb.contests[0].host, 'Ada');
  const room = await call('GET /api/quiz/:code', bola, { params: { code: c1.code } });
  assert.strictEqual(room.kind, 'contest'); assert.strictEqual(room.category, 'Football'); assert.strictEqual(room.isHost, false); assert.ok(!('questions' in room), 'players never see the questions');
  await playAll(c1.code, ada, 9); await playAll(c1.code, bola, 10);
  const r2 = await call('GET /api/quiz/:code', ada, { params: { code: c1.code } });
  assert.deepStrictEqual(r2.leaderboard.map((x) => x.name), ['Bola', 'Ada']);
  assert.ok(!('questions' in r2), 'even the host cannot read a drawn contest');
  await fails(400, () => call('PUT /api/quiz/:code', ada, { params: { code: c1.code }, body: { title: 'Edited', questions: [] } }), 'cannot be edited');
  const priv = await call('POST /api/trivia/:cat/contest', ada, { params: { cat: 'football' }, body: { count: 10 } });
  assert.strictEqual(Quiz.rowOf(priv.code).listed, 0);
  assert.strictEqual((await call('GET /api/trivia/:cat', bola, { params: { cat: 'football' } })).contests.length, 1, 'private contests are not listed');
  // a contest takes at most 20 players
  const full = await call('POST /api/trivia/:cat/contest', chi, { params: { cat: 'food' }, body: { count: 10, pub: true } });
  for (let i = 0; i < 20; i++) sql.prepare('INSERT INTO quiz_plays (code, user_id, started_at) VALUES (?,?,?)').run(full.code, 'fake' + i, Date.now());
  await fails(403, () => call('GET /api/quiz/:code/play', bola, { params: { code: full.code } }), 'full');
  assert.strictEqual((await call('GET /api/trivia/:cat', bola, { params: { cat: 'food' } })).contests[0].full, true);
  ok('contests: choices checked, listed only when public, hidden answers, 20 player limit, no editing');

  // quick match
  const m1 = await call('POST /api/trivia/:cat/match', ada, { params: { cat: 'world' } });
  assert.strictEqual(m1.matched, false); assert.strictEqual(Quiz.rowOf(m1.code).kind, 'match');
  assert.strictEqual((await call('POST /api/trivia/:cat/match', ada, { params: { cat: 'world' } })).code, m1.code, 'waiting players go back to their own match');
  await call('GET /api/quiz/:code/play', ada, { params: { code: m1.code } });              // Ada starts playing, so the match is open for an opponent
  const m2 = await call('POST /api/trivia/:cat/match', bola, { params: { cat: 'world' } });
  assert.strictEqual(m2.matched, true); assert.strictEqual(m2.code, m1.code); assert.strictEqual(m2.opponent, 'Ada');
  await call('GET /api/quiz/:code/play', bola, { params: { code: m1.code } });
  const m3 = await call('POST /api/trivia/:cat/match', chi, { params: { cat: 'world' } });
  assert.strictEqual(m3.matched, false); assert.notStrictEqual(m3.code, m1.code, 'a third player does not join a full match');
  await fails(403, () => call('GET /api/quiz/:code/play', chi, { params: { code: m1.code } }), 'two players');
  await playAll(m1.code, ada, 6); await playAll(m1.code, bola, 8);
  assert.deepStrictEqual((await call('GET /api/quiz/:code', ada, { params: { code: m1.code } })).leaderboard.map((x) => x.name), ['Bola', 'Ada']);
  sql.prepare('UPDATE quizzes SET created_at = ? WHERE code = ?').run(Date.now() - 20 * 60000, m3.code);
  await call('GET /api/quiz/:code/play', chi, { params: { code: m3.code } });
  assert.strictEqual((await call('POST /api/trivia/:cat/match', bola, { params: { cat: 'world' } })).matched, false, 'a match nobody joined for 15 minutes is not offered');
  ok('quick match: pairs two players on the same questions, never a third, and stale matches are not offered');

  // the daily limit
  const dan = user('Dan');
  for (let i = 0; i < 20; i++) sql.prepare("INSERT INTO quizzes (code, host_id, title, topic, secs, questions, listed, status, closes_at, created_at, kind, category) VALUES (?,?,?,?,?,?,0,'open',0,?,'solo','science')").run('ZZ' + String(i).padStart(4, '0'), dan.id, 'x', 'Science', 20, '[]', Date.now() - 1000);
  await fails(429, () => call('POST /api/trivia/:cat/solo', dan, { params: { cat: 'history' } }), 'tomorrow');
  await fails(429, () => call('POST /api/trivia/:cat/contest', dan, { params: { cat: 'history' }, body: {} }), 'tomorrow');
  assert.strictEqual((await call('GET /api/trivia', dan)).usedToday, 20);
  ok('twenty category games a day, then come back tomorrow');

  // the admin question bank
  await fails(404, () => call('POST /api/admin/trivia/categories', ada, { body: { name: 'Music' } }));
  await fails(400, () => call('POST /api/admin/trivia/categories', boss, { body: { name: 'x' } }));
  await fails(400, () => call('POST /api/admin/trivia/categories', boss, { body: { name: 'history' } }), 'already');
  const mus = (await call('POST /api/admin/trivia/categories', boss, { body: { name: 'Music', emoji: '🎵' } })).category;
  assert.strictEqual(mus.id, 'music');
  const quick = (await call('GET /api/trivia', ada)).categories.find((c) => c.id === 'music');
  assert.deepStrictEqual([quick.count, quick.ready], [0, false]);
  await fails(400, () => call('POST /api/trivia/:cat/solo', ada, { params: { cat: 'music' } }), 'not have enough');
  const text = ['Who sang "Soro Soke"?', 'A) Burna Boy', 'B) Wizkid', 'C) Davido', 'D) Asake', 'Answer: A', 'Explain: Soro Soke was a 2020 hit.', '', 'Which instrument has black and white keys?', '- Drum', '- Piano *', '- Flute'].join('\n');
  let add = await call('POST /api/admin/trivia/categories/:id/questions', boss, { params: { id: 'music' }, body: { text } });
  assert.deepStrictEqual([add.added, add.skipped, add.problems.length], [2, 0, 0]);
  add = await call('POST /api/admin/trivia/categories/:id/questions', boss, { params: { id: 'music' }, body: { text } });
  assert.deepStrictEqual([add.added, add.skipped], [0, 2], 'the same question is not added twice');
  add = await call('POST /api/admin/trivia/categories/:id/questions', boss, { params: { id: 'music' }, body: { questions: [{ q: 'No answer marked?', options: ['a', 'b'], answer: -1 }, { q: 'Same answers?', options: ['a', 'A'], answer: 0 }] } });
  assert.strictEqual(add.added, 0); assert.strictEqual(add.problems.length, 2);
  const many = Array.from({ length: 10 }, (_, i) => ({ q: `Music question ${i}?`, options: ['one', 'two', 'three'], answer: i % 3, explain: '' }));
  assert.strictEqual((await call('POST /api/admin/trivia/categories/:id/questions', boss, { params: { id: 'music' }, body: { questions: many } })).added, 10);
  assert.strictEqual((await call('GET /api/trivia', ada)).categories.find((c) => c.id === 'music').ready, true);
  const ms = await call('POST /api/trivia/:cat/solo', ada, { params: { cat: 'music' } });
  assert.strictEqual(Quiz.parseQ(Quiz.rowOf(ms.code)).length, 12, 'a small category plays all the questions it has');
  const qid = (await call('GET /api/admin/trivia', boss)).questions.find((q) => q.q === 'Which instrument has black and white keys?');
  assert.strictEqual(qid.answer, 1);
  await call('PUT /api/admin/trivia/questions/:id', boss, { params: { id: qid.id }, body: { q: 'Which instrument has black and white keys?', options: ['Drum', 'Piano', 'Flute', 'Guitar'], answer: 1, explain: 'A piano.' } });
  assert.strictEqual((await call('GET /api/admin/trivia', boss)).questions.find((q) => q.id === qid.id).options.length, 4);
  await call('DELETE /api/admin/trivia/questions/:id', boss, { params: { id: qid.id } });
  await fails(404, () => call('DELETE /api/admin/trivia/questions/:id', boss, { params: { id: qid.id } }));
  await call('PUT /api/admin/trivia/categories/:id', boss, { params: { id: 'music' }, body: { hidden: true } });
  assert.ok(!(await call('GET /api/trivia', ada)).categories.some((c) => c.id === 'music'), 'hidden categories vanish for players');
  await fails(404, () => call('GET /api/trivia/:cat', ada, { params: { cat: 'music' } }));
  assert.strictEqual((await call('GET /api/trivia/:cat', boss, { params: { cat: 'music' } })).category.id, 'music');
  await call('PUT /api/admin/trivia/categories/:id', boss, { params: { id: 'music' }, body: { name: 'Naija Music', hidden: false } });
  assert.strictEqual(Trivia.catOf('music').name, 'Naija Music');
  await call('DELETE /api/admin/trivia/categories/:id', boss, { params: { id: 'music' } });
  assert.strictEqual(Trivia.countIn('music'), 0); assert.strictEqual(Trivia.catOf('music'), null);
  ok('admin: add categories, paste or send questions, duplicates skipped, bad ones explained, edit, delete, hide');

  // 20-question rounds by default, no repeats until the category is used up, and marathon
  {
    const eve = user('eve');
    await call('POST /api/admin/trivia/categories', boss, { body: { name: 'Mix', emoji: '🎲' } });
    const mix = Trivia.publicCategories().find((c) => c.name === 'Mix').id;
    const qs = Array.from({ length: 25 }, (_, i) => ({ q: `Mix question number ${i}?`, options: ['a', 'b', 'c'], answer: i % 3, explain: '' }));
    assert.strictEqual((await call('POST /api/admin/trivia/categories/:id/questions', boss, { params: { id: mix }, body: { questions: qs } })).added, 25);
    const before = (await call('GET /api/trivia/:cat', eve, { params: { cat: mix } })).left;
    const s20 = await call('POST /api/trivia/:cat/solo', eve, { params: { cat: mix } });
    assert.strictEqual(Quiz.parseQ(Quiz.rowOf(s20.code)).length, 20, 'solo is 20 questions by default');
    assert.strictEqual((await call('GET /api/trivia/:cat', eve, { params: { cat: mix } })).left, before - 1, 'a 20-question round is one game');
    // finish it, then a quick round must use the 5 unseen first
    await playAll(s20.code, eve, 5);
    await fails(400, () => call('POST /api/trivia/:cat/solo', eve, { params: { cat: mix }, body: { count: 15 } }), 'Choose');
    const first = new Set(Quiz.parseQ(Quiz.rowOf(s20.code)).map((x) => x.q));
    const q10 = await call('POST /api/trivia/:cat/solo', eve, { params: { cat: mix }, body: { count: 10 } });
    const second = Quiz.parseQ(Quiz.rowOf(q10.code)).map((x) => x.q);
    assert.strictEqual(second.length, 10);
    assert.strictEqual(second.filter((t) => !first.has(t)).length, 5, 'all five unseen questions come first, then repeats');
    assert.strictEqual(second.slice(0, 5).filter((t) => !first.has(t)).length, 5);
    ok('solo: 20 questions by default (10 on request), counts as one game, unseen questions come first');

    // marathon
    await playAll(q10.code, eve, 99);
    const weekBefore = (await call('GET /api/trivia/:cat', eve, { params: { cat: mix } })).board.mine;
    const m = await call('POST /api/trivia/:cat/marathon', eve, { params: { cat: mix } });
    assert.strictEqual((await call('POST /api/trivia/:cat/marathon', eve, { params: { cat: mix } })).code, m.code, 'a marathon in progress is resumed');
    const mrow = Quiz.rowOf(m.code), mq = Quiz.parseQ(mrow);
    assert.strictEqual(mrow.kind, 'marathon'); assert.strictEqual(mq.length, 25);
    const step = async (i, good) => {
      const order = Quiz.orderFor(m.code, eve.id, i, mq[i].options.length), g = order.indexOf(mq[i].answer);
      const v = await call('GET /api/quiz/:code/play', eve, { params: { code: m.code } });
      assert.strictEqual(v.marathon, true);
      return { v, a: await call('POST /api/quiz/:code/answer', eve, { params: { code: m.code }, body: { q: i, idx: good ? g : (g + 1) % mq[i].options.length } }) };
    };
    let r = await step(0, true); assert.strictEqual(r.v.lives, 3);
    r = await step(1, false); assert.strictEqual(r.a.done, false); assert.strictEqual(r.a.lives, 2);
    r = await step(2, true); assert.strictEqual(r.a.done, false);
    r = await step(3, false); assert.strictEqual(r.a.lives, 1); assert.strictEqual(r.a.done, false);
    r = await step(4, false); assert.strictEqual(r.a.done, true, 'the third wrong answer ends the marathon'); assert.strictEqual(r.a.lives, 0);
    assert.strictEqual(r.a.correct, 2);
    const wk = await call('GET /api/trivia/:cat', eve, { params: { cat: mix } });
    assert.deepStrictEqual(wk.board.mine && wk.board.mine.score, weekBefore && weekBefore.score, 'marathon points stay off the normal weekly board');
    assert.strictEqual(wk.marathon.top[0].correct, 2); assert.strictEqual(wk.resumeMarathon, null);
    await fails(403, () => call('GET /api/quiz/:code/play', user('fay'), { params: { code: m.code } }), 'another player');
    ok('marathon: three lives, resumes, ends on the third miss, own board, off the normal board, private');
  }

  // it all survives a restart
  Trivia.reload();
  assert.strictEqual(Trivia.isOpen(), true); assert.strictEqual(Trivia.catOf('bible').name, 'Bible'); assert.strictEqual(Trivia.catOf('music'), null);
  ok('the bank and the open switch are saved to disk');

  console.log(`\n${passed} trivia checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
