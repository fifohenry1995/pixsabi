'use strict';
// Daily Five: five small tasks every Lagos day.
//   Naija puzzle, Universal puzzle, Word search, Sliding picture (each: solve one level today), and one Naija Culture quiz question.
// Each task pays COINS once a day; finishing every task that is available pays BONUS on top.
// The state is kept on the player (u.d5) and starts again every day.
const { save } = require('./db');
const { hashStr } = require('./util');
const Trivia = require('./trivia');

const COINS = 10;
const BONUS = 50;
const TASKS = [
  { id: 'naija', name: 'Naija puzzle', hint: 'Solve one picture puzzle in the Naija section', link: '#/' },
  { id: 'universal', name: 'Universal puzzle', hint: 'Solve one picture puzzle in the Universal section', link: '#/' },
  { id: 'wordsearch', name: 'Word search', hint: 'Finish one word search', link: '#/' },
  { id: 'slide', name: 'Sliding picture', hint: 'Finish one sliding picture puzzle', link: '#/' },
  { id: 'quiz', name: 'Naija vibe quiz', hint: "Answer today's Naija Culture question correctly", link: '#/daily' },
];
const lagosDate = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });

// The Naija Culture category, found by name so the owner can rename its id; null when it has no questions or the quiz is locked.
function cultureCategory() {
  if (!Trivia.isOpen()) return null;
  const cat = Trivia.publicCategories().find((c) => /naija|culture/i.test(c.name) && c.count > 0);
  return cat || null;
}
// Everybody gets the same question on the same day.
function questionFor(date = lagosDate()) {
  const cat = cultureCategory();
  if (!cat) return null;
  const pool = Trivia.adminView().questions.filter((q) => q.cat === cat.id).sort((a, b) => String(a.id).localeCompare(String(b.id)));
  if (!pool.length) return null;
  return pool[hashStr('daily5:' + date) % pool.length];
}
const available = (id) => (id === 'quiz' ? !!questionFor() : true);

function stateOf(u, today = lagosDate()) {
  if (!u.d5 || u.d5.date !== today) u.d5 = { date: today, done: {}, bonus: false, quiz: null };
  return u.d5;
}
// Called when the player solves something. Returns { task, coins, bonus, count, total } the first time that task is done today, else null.
function complete(u, id) {
  if (!TASKS.some((t) => t.id === id) || !available(id)) return null;
  const s = stateOf(u);
  if (s.done[id]) return null;
  s.done[id] = true;
  u.coins += COINS;
  let bonus = 0;
  const open = TASKS.filter((t) => available(t.id));
  if (!s.bonus && open.every((t) => s.done[t.id])) { s.bonus = true; bonus = BONUS; u.coins += BONUS; }
  save();
  return { task: id, name: TASKS.find((t) => t.id === id).name, coins: COINS, bonus, count: open.filter((t) => s.done[t.id]).length, total: open.length };
}
function view(u) {
  const s = stateOf(u);
  const tasks = TASKS.map((t) => ({ id: t.id, name: t.name, hint: t.hint, link: t.link, done: !!s.done[t.id], available: available(t.id) }));
  const open = tasks.filter((t) => t.available);
  const q = questionFor();
  const out = {
    date: s.date, coins: COINS, bonusCoins: BONUS, tasks,
    count: open.filter((t) => t.done).length, total: open.length, bonusEarned: !!s.bonus,
    quiz: null,
  };
  if (q) out.quiz = { q: q.q, options: q.options, tried: !!s.quiz, ...(s.quiz ? { correct: s.quiz.correct, answer: q.answer, explain: q.explain || '', choice: s.quiz.choice } : {}) };
  return out;
}
// One try a day at the quiz question.
function answerQuiz(u, choice) {
  const q = questionFor();
  if (!q) return { error: 'There is no quiz question today.' };
  const s = stateOf(u);
  if (!s.quiz) {
    const c = Number(choice);
    if (!Number.isInteger(c) || c < 0 || c >= q.options.length) return { error: 'Pick one of the answers.' };
    s.quiz = { choice: c, correct: c === q.answer };
    save();
    if (s.quiz.correct) return { done: complete(u, 'quiz'), view: view(u) };
  }
  return { done: null, view: view(u) };
}
module.exports = { COINS, BONUS, TASKS, complete, view, answerQuiz, questionFor, stateOf, lagosDate };
