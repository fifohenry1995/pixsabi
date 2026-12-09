'use strict';
// Quiz categories: a bank of questions sorted into categories (History, Bible, Science, Football...). Players pick a category and play a solo
// round, start a code contest or find an opponent. Every round or contest is stored as a quiz row (see quiz.js), so the play screen, timing,
// scoring and leaderboard are the same ones the hosted quizzes use.
// The bank lives in content/trivia.json (on the volume with the rest of the admin content, so backups cover it). Locked until the owner opens it.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { CONTENT_DIR } = require('./paths');
const Quiz = require('./quiz');

const FILE = path.join(CONTENT_DIR, 'trivia.json');
const L = { name: 24, emoji: 8, maxCats: 30, maxPerCat: 2000, minToPlay: 10, soloCount: 20, soloQuick: 10, soloSecs: 20, marathonMax: 100, marathonLives: 3, perDay: 20, contestMax: 20, bulk: 300 };
const COUNTS = [10, 20], SECS = [15, 20, 30];

let bank = null;
function load() {
  if (bank) return bank;
  try {
    const j = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    bank = { open: j.open === true, categories: Array.isArray(j.categories) ? j.categories : [], questions: Array.isArray(j.questions) ? j.questions : [] };
  } catch { bank = { open: false, categories: [], questions: [] }; }
  return bank;
}
function persist() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(bank));
  fs.renameSync(tmp, FILE);
}
const reload = () => { bank = null; return load(); };            // for tests

const isOpen = () => load().open;
function setOpen(on) { load().open = on === true; persist(); }

const countIn = (cat) => load().questions.reduce((n, q) => n + (q.cat === cat ? 1 : 0), 0);
const catOf = (id) => load().categories.find((c) => c.id === id) || null;
// What players see: visible categories, with how many questions each has (and whether it has enough to play).
function publicCategories() {
  return load().categories.filter((c) => !c.hidden).map((c) => { const n = countIn(c.id); return { id: c.id, name: c.name, emoji: c.emoji, count: n, ready: n >= L.minToPlay }; });
}

// ---- admin edits ----
const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24);
function cleanCat(b, existing) {
  const name = Quiz.clean(b.name, L.name);
  if (name.length < 2) return { error: 'Give the category a name of at least 2 letters.' };
  const emoji = Quiz.clean(b.emoji, L.emoji) || '❓';
  const clash = load().categories.find((c) => c.name.toLowerCase() === name.toLowerCase() && (!existing || c.id !== existing.id));
  if (clash) return { error: 'There is already a category with that name.' };
  return { name, emoji };
}
function addCategory(b) {
  const c = load();
  if (c.categories.length >= L.maxCats) return { error: `You can have up to ${L.maxCats} categories.` };
  const v = cleanCat(b); if (v.error) return v;
  let id = slug(v.name) || 'cat', n = 2;
  while (c.categories.some((x) => x.id === id)) id = `${slug(v.name) || 'cat'}-${n++}`;
  const cat = { id, name: v.name, emoji: v.emoji, hidden: false };
  c.categories.push(cat); persist();
  return { category: cat };
}
function updateCategory(id, b) {
  const cat = catOf(id); if (!cat) return { error: 'No such category.', status: 404 };
  const v = cleanCat({ name: b.name === undefined ? cat.name : b.name, emoji: b.emoji === undefined ? cat.emoji : b.emoji }, cat); if (v.error) return v;
  cat.name = v.name; cat.emoji = v.emoji; if (b.hidden !== undefined) cat.hidden = b.hidden === true;
  persist(); return { category: cat };
}
function deleteCategory(id) {
  const c = load(); const i = c.categories.findIndex((x) => x.id === id);
  if (i < 0) return { error: 'No such category.', status: 404 };
  c.categories.splice(i, 1); c.questions = c.questions.filter((q) => q.cat !== id); persist();
  return { ok: true };
}

function cleanQuestion(r) {
  const q = Quiz.clean(r && r.q, Quiz.LIMITS.question);
  if (!q) return { error: 'The question is empty.' };
  const opts = (Array.isArray(r.options) ? r.options : []).map((o) => Quiz.clean(o, Quiz.LIMITS.option));
  if (opts.length < 2 || opts.length > 4) return { error: 'A question needs 2 to 4 answers.' };
  if (opts.some((o) => !o)) return { error: 'An answer is empty.' };
  if (new Set(opts.map((o) => o.toLowerCase())).size !== opts.length) return { error: 'Two answers are the same.' };
  const answer = Number(r.answer);
  if (!Number.isInteger(answer) || answer < 0 || answer >= opts.length) return { error: 'Mark the right answer.' };
  return { q, options: opts, answer, explain: Quiz.clean(r.explain, Quiz.LIMITS.explain) };
}
const qid = () => 'q' + crypto.randomBytes(4).toString('hex');
// Add many questions to one category. Same-question duplicates (ignoring capitals) are skipped. Returns how many went in and what was wrong.
function addQuestions(cat, list) {
  const c = load();
  if (!catOf(cat)) return { error: 'No such category.', status: 404 };
  if (!Array.isArray(list) || !list.length) return { error: 'Add at least one question.' };
  if (list.length > L.bulk) return { error: `Add at most ${L.bulk} questions at a time.` };
  const have = new Set(c.questions.filter((q) => q.cat === cat).map((q) => q.q.toLowerCase()));
  let added = 0, skipped = 0; const problems = [];
  list.forEach((r, i) => {
    const v = cleanQuestion(r);
    if (v.error) { problems.push(`Question ${i + 1}: ${v.error}`); return; }
    if (have.has(v.q.toLowerCase())) { skipped++; return; }
    if (countIn(cat) >= L.maxPerCat) { problems.push(`Question ${i + 1}: this category is full (${L.maxPerCat}).`); return; }
    have.add(v.q.toLowerCase()); c.questions.push({ id: qid(), cat, ...v }); added++;
  });
  if (added) persist();
  return { added, skipped, problems };
}
function updateQuestion(id, r) {
  const c = load(); const q = c.questions.find((x) => x.id === id);
  if (!q) return { error: 'No such question.', status: 404 };
  const v = cleanQuestion(r); if (v.error) return v;
  if (c.questions.some((x) => x.id !== id && x.cat === q.cat && x.q.toLowerCase() === v.q.toLowerCase())) return { error: 'That question is already in this category.' };
  Object.assign(q, v); persist(); return { question: q };
}
function deleteQuestion(id) {
  const c = load(); const i = c.questions.findIndex((x) => x.id === id);
  if (i < 0) return { error: 'No such question.', status: 404 };
  c.questions.splice(i, 1); persist(); return { ok: true };
}

// Turn pasted text into questions: a question line, then answer lines; the right one ends with * or (correct). Optional "Explain: ..." line.
function parseText(text) {
  const out = []; let cur = null;
  const push = () => { if (cur && cur.q) out.push(cur); cur = null; };
  for (let line of String(text || '').split(/\r?\n/)) {
    line = line.trim(); if (!line) continue;
    const opt = line.match(/^(?:[-•]|\(?[A-Da-d][).:])\s+(.*)$/);
    if (opt && cur) {
      let t = opt[1].trim(), right = false;
      if (/(\*|\(correct\))\s*$/i.test(t)) { right = true; t = t.replace(/\s*(\*|\(correct\))\s*$/i, '').trim(); }
      if (right) cur.answer = cur.options.length;
      cur.options.push(t);
    } else if (/^(answer|explain|explanation)\s*:/i.test(line) && cur) {
      if (/^answer/i.test(line)) { const m = line.match(/:\s*([A-Da-d])\b/); if (m) cur.answer = m[1].toUpperCase().charCodeAt(0) - 65; } else cur.explain = line.replace(/^[^:]*:\s*/, '');
    } else { push(); cur = { q: line.replace(/^\d+[).:]\s*/, ''), options: [], answer: -1, explain: '' }; }
  }
  push();
  return out;
}

// Pick n different questions at random from a category (copies, ready to store in a quiz row).
// `seen` (a Set of question texts this player has already met) makes the unseen ones come first, so nobody
// gets repeats until they have been through the whole category; after that the old ones are used again.
function draw(cat, n, seen) {
  const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  const pool = load().questions.filter((q) => q.cat === cat);
  const fresh = seen ? pool.filter((q) => !seen.has(q.q)) : pool, old = seen ? pool.filter((q) => seen.has(q.q)) : [];
  return shuffle(fresh).concat(shuffle(old)).slice(0, n).map((q) => ({ q: q.q, options: [...q.options], answer: q.answer, explain: q.explain || '' }));
}

const adminView = () => ({ open: load().open, limits: L, categories: load().categories.map((c) => ({ ...c, count: countIn(c.id) })), questions: load().questions });

module.exports = { L, COUNTS, SECS, FILE, isOpen, setOpen, publicCategories, catOf, countIn, addCategory, updateCategory, deleteCategory, addQuestions, updateQuestion, deleteQuestion, parseText, draw, adminView, reload };
