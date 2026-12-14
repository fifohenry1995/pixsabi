'use strict';
// Run with: npm test (or: node scripts/dailyfive-test.js)
// Daily Five: five tasks a day, 10 coins each, 50 coins bonus for all of them, once per task, new every Lagos day,
// and one try a day at the Naija Culture question.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-d5-'));
const { db, newUser } = require('../src/db');
const Trivia = require('../src/trivia');
const D5 = require('../src/dailyfive');
const handlers = {};
require('../src/routes/dailyfive')({ route: (m, p, h) => { handlers[`${m} ${p}`] = h; } });
const user = (n) => { const u = newUser(n, 'x'); db.users[u.id] = u; u.coins = 0; return u; };
const call = async (k, u, body = {}) => handlers[k]({ user: u, params: {}, body, query: {}, req: {} });
let passed = 0; const ok = (n) => { passed++; console.log('  ok  ' + n); };

(async () => {
  // the quiz is locked by default: four tasks, no quiz card
  const a = user('ada');
  let v = await call('GET /api/daily5', a);
  assert.strictEqual(v.tasks.length, 5); assert.strictEqual(v.total, 4); assert.strictEqual(v.quiz, null);
  assert.strictEqual(v.tasks.find((t) => t.id === 'quiz').available, false);
  ok('while the quiz section is locked, Daily Five has four tasks and no quiz card');

  Trivia.setOpen(true);
  v = await call('GET /api/daily5', a);
  assert.strictEqual(v.total, 5); assert.ok(v.quiz && v.quiz.options.length === 4); assert.strictEqual(v.quiz.answer, undefined, 'the answer is not sent before the try');
  assert.deepStrictEqual([v.coins, v.bonusCoins], [10, 50]);
  ok('with the quiz open there are five tasks, 10 coins each and a 50 coin bonus; the answer stays hidden');

  // each task pays once
  const r1 = D5.complete(a, 'naija');
  assert.deepStrictEqual([r1.coins, r1.bonus, r1.count, r1.total, a.coins], [10, 0, 1, 5, 10]);
  assert.strictEqual(D5.complete(a, 'naija'), null); assert.strictEqual(a.coins, 10);
  assert.strictEqual(D5.complete(a, 'nonsense'), null);
  ok('a task pays 10 coins once a day, repeats pay nothing');

  // all five: the bonus comes once, on the last task
  D5.complete(a, 'universal'); D5.complete(a, 'wordsearch'); D5.complete(a, 'slide');
  assert.strictEqual(a.coins, 40);
  const q = D5.questionFor();
  const right = await call('POST /api/daily5/quiz', a, { choice: q.answer });
  assert.strictEqual(right.dailyFive.bonus, 50); assert.strictEqual(a.coins, 40 + 10 + 50);
  assert.strictEqual(right.bonusEarned, true); assert.strictEqual(right.quiz.correct, true); assert.strictEqual(right.coinsNow, 100);
  const again = await call('POST /api/daily5/quiz', a, { choice: q.answer });
  assert.strictEqual(a.coins, 100, 'no second payment'); assert.strictEqual(again.dailyFive, null);
  ok('finishing all five pays the 50 coin bonus once');

  // wrong answer: one try, nothing paid
  const b = user('bola');
  const wrong = await call('POST /api/daily5/quiz', b, { choice: (q.answer + 1) % 4 });
  assert.strictEqual(wrong.quiz.correct, false); assert.strictEqual(wrong.quiz.answer, q.answer); assert.strictEqual(b.coins, 0);
  await call('POST /api/daily5/quiz', b, { choice: q.answer });
  assert.strictEqual(b.coins, 0, 'a second try the same day is ignored'); assert.strictEqual((await call('GET /api/daily5', b)).tasks.find((t) => t.id === 'quiz').done, false);
  try { await call('POST /api/daily5/quiz', user('chi'), { choice: 9 }); assert.fail('bad choice'); } catch (e) { assert.strictEqual(e.status, 400); }
  ok('the quiz question has one try a day; a wrong answer pays nothing and shows the right one');

  // the bonus counts the tasks that exist: with the quiz locked, four tasks are enough
  Trivia.setOpen(false);
  const c = user('chi2');
  ['naija', 'universal', 'wordsearch'].forEach((t) => D5.complete(c, t));
  const last = D5.complete(c, 'slide');
  assert.deepStrictEqual([last.total, last.bonus, c.coins], [4, 50, 90]);
  ok('with the quiz locked, the four other tasks earn the bonus');

  // a new Lagos day starts again
  a.d5.date = '2000-01-01';
  v = await call('GET /api/daily5', a);
  assert.strictEqual(v.count, 0); assert.strictEqual(v.bonusEarned, false);
  ok('a new day starts the five tasks again');

  console.log(`\n${passed} Daily Five checks passed`);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
