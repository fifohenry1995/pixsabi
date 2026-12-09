'use strict';
// Quiz categories. Players pick a category (History, Bible, Science, Football...) and play solo, start a code contest, or find an opponent.
//  * GET  /api/trivia                       the categories (with how many questions each has) and how many games I have left today
//  * GET  /api/trivia/:cat                  one category: my unfinished round, open contests, the top players of the last 7 days
//  * POST /api/trivia/:cat/solo             { count: 10|20 } start (or resume) my round (20 by default) -> { code }; play it at /api/quiz/:code/play
//  * POST /api/trivia/:cat/marathon         start (or resume) my marathon: questions keep coming until 3 are wrong -> { code }
//  * POST /api/trivia/:cat/contest          { count: 10|20, secs: 15|20|30, pub } start a code contest -> { code }
//  * POST /api/trivia/:cat/match            find an opponent: join a waiting match, or open one and wait -> { code, matched }
//  * admin: GET /api/admin/trivia, PUT /api/admin/trivia/settings, POST/PUT/DELETE categories, POST bulk questions, PUT/DELETE a question
// Each round is stored as a quiz row, so the play screen, timing, shuffled answers, scoring and leaderboard are the quiz ones.
// Nothing here touches global points, ranks or coins. The whole thing is locked until the owner opens it (the admin can still try it).
const { db, sql, avatarUrl } = require('../db');
const { HttpError } = require('../util');
const Quiz = require('../quiz');
const Trivia = require('../trivia');

const isAdmin = (u) => require('../routes/admin').isAdmin(u);
const nameOf = (id) => (db.users[id] ? db.users[id].username : 'Player');
const DAY = 86400000, MATCH_WAIT = 15 * 60000;

function guard(ctx) { if (!Trivia.isOpen() && !isAdmin(ctx.user)) throw new HttpError(404, 'Not found.'); }
function needAdmin(ctx) { if (!isAdmin(ctx.user)) throw new HttpError(404, 'Not found.'); }
function needCat(ctx) {
  guard(ctx);
  const cat = Trivia.catOf(ctx.params.cat);
  if (!cat || (cat.hidden && !isAdmin(ctx.user))) throw new HttpError(404, 'No such category.');
  return cat;
}
const fail = (r) => { if (r.error) throw new HttpError(r.status || 400, r.error); return r; };

// Games I started or joined today (rounds, contests and matches) count toward a daily limit, so nobody can farm the boards.
function usedToday(uid, now = Date.now()) {
  const made = sql.prepare("SELECT COUNT(*) n FROM quizzes WHERE kind != 'hosted' AND host_id = ? AND created_at > ?").get(uid, now - DAY).n;
  const joined = sql.prepare("SELECT COUNT(*) n FROM quiz_plays p JOIN quizzes q ON q.code = p.code WHERE q.kind = 'match' AND q.host_id != ? AND p.user_id = ? AND p.started_at > ?").get(uid, uid, now - DAY).n;
  return made + joined;
}
function needRoom(uid) { if (usedToday(uid) >= Trivia.L.perDay) throw new HttpError(429, `You have played ${Trivia.L.perDay} category games today. Come back tomorrow.`); }
function needReady(cat, n) {
  const have = Trivia.countIn(cat.id);
  if (have < Trivia.L.minToPlay) throw new HttpError(400, `${cat.name} does not have enough questions yet. Try another category.`);
  if (have < n) throw new HttpError(400, `${cat.name} has only ${have} questions so far. Choose ${Trivia.L.minToPlay}.`);
}

// Questions this player has already answered in a category (by text), from their last 300 category games.
function seenBy(uid, catId) {
  const seen = new Set();
  const rows = sql.prepare("SELECT q.questions, p.cur FROM quiz_plays p JOIN quizzes q ON q.code = p.code WHERE p.user_id = ? AND q.category = ? AND q.kind != 'hosted' ORDER BY p.started_at DESC LIMIT 300").all(uid, catId);
  for (const r of rows) { try { JSON.parse(r.questions).slice(0, r.cur).forEach((x) => seen.add(x.q)); } catch { /* ignore a bad row */ } }
  return seen;
}
const openRound = (uid, catId, kind, now) => sql.prepare("SELECT q.code FROM quizzes q LEFT JOIN quiz_plays p ON p.code = q.code AND p.user_id = q.host_id WHERE q.kind = ? AND q.host_id = ? AND q.category = ? AND q.created_at > ? AND p.finished_at IS NULL ORDER BY q.created_at DESC LIMIT 1").get(kind, uid, catId, now - 12 * 3600000);

// The top players in a category over the last 7 days: the total score from every category game they finished.
function weekBoard(catId, uid, now = Date.now()) {
  const rows = sql.prepare("SELECT p.user_id id, SUM(p.score) score, SUM(p.correct) correct, COUNT(*) games FROM quiz_plays p JOIN quizzes q ON q.code = p.code WHERE q.category = ? AND q.kind IN ('solo','contest','match') AND p.finished_at IS NOT NULL AND p.finished_at > ? GROUP BY p.user_id ORDER BY score DESC, correct DESC LIMIT 200").all(catId, now - 7 * DAY);
  const shape = (r, i) => ({ rank: i + 1, id: r.id, name: nameOf(r.id), avatar: db.users[r.id] ? avatarUrl(db.users[r.id]) : null, score: r.score, correct: r.correct, games: r.games });
  const mineIdx = rows.findIndex((r) => r.id === uid);
  return { top: rows.slice(0, 10).map(shape), mine: mineIdx >= 0 ? shape(rows[mineIdx], mineIdx) : null };
}

// Marathon: each player's best run of the last 7 days (most right answers, then score).
function marathonBoard(catId, uid, now = Date.now()) {
  const rows = sql.prepare("SELECT p.user_id id, MAX(p.correct) correct, MAX(p.score) score FROM quiz_plays p JOIN quizzes q ON q.code = p.code WHERE q.category = ? AND q.kind = 'marathon' AND p.finished_at IS NOT NULL AND p.finished_at > ? GROUP BY p.user_id ORDER BY correct DESC, score DESC LIMIT 200").all(catId, now - 7 * DAY);
  const shape = (r, i) => ({ rank: i + 1, id: r.id, name: nameOf(r.id), avatar: db.users[r.id] ? avatarUrl(db.users[r.id]) : null, correct: r.correct, score: r.score });
  const mineIdx = rows.findIndex((r) => r.id === uid);
  return { top: rows.slice(0, 10).map(shape), mine: mineIdx >= 0 ? shape(rows[mineIdx], mineIdx) : null };
}

module.exports = ({ route }) => {
  route('GET', '/api/trivia', (ctx) => {
    guard(ctx);
    return { open: Trivia.isOpen(), categories: Trivia.publicCategories(), counts: Trivia.COUNTS, secs: Trivia.SECS, perDay: Trivia.L.perDay, usedToday: usedToday(ctx.user.id), soloCount: Trivia.L.soloCount, contestMax: Trivia.L.contestMax };
  }, { auth: true });

  route('GET', '/api/trivia/:cat', (ctx) => {
    const cat = needCat(ctx), uid = ctx.user.id, now = Date.now();
    const n = Trivia.countIn(cat.id);
    const resume = openRound(uid, cat.id, 'solo', now), resumeMarathon = openRound(uid, cat.id, 'marathon', now);
    const contests = sql.prepare("SELECT * FROM quizzes WHERE kind = 'contest' AND category = ? AND listed = 1 AND status = 'open' AND closes_at > ? ORDER BY created_at DESC LIMIT 10").all(cat.id, now)
      .map((r) => { const c = sql.prepare('SELECT COUNT(*) n FROM quiz_plays WHERE code = ?').get(r.code).n; return { code: r.code, title: r.title, host: nameOf(r.host_id), count: Quiz.parseQ(r).length, secs: r.secs, players: c, full: c >= Trivia.L.contestMax, closesAt: r.closes_at }; });
    return { category: { id: cat.id, name: cat.name, emoji: cat.emoji, count: n, ready: n >= Trivia.L.minToPlay, canTwenty: n >= 20 }, resume: resume ? resume.code : null, resumeMarathon: resumeMarathon ? resumeMarathon.code : null, contests, board: weekBoard(cat.id, uid), marathon: marathonBoard(cat.id, uid), left: Math.max(0, Trivia.L.perDay - usedToday(uid)),
      counts: Trivia.COUNTS, secs: Trivia.SECS, soloCount: Math.min(Trivia.L.soloCount, n), soloQuick: Trivia.L.soloQuick, lives: Trivia.L.marathonLives };
  }, { auth: true });

  route('POST', '/api/trivia/:cat/solo', (ctx) => {
    const cat = needCat(ctx), uid = ctx.user.id, now = Date.now(), b = ctx.body || {};
    const resume = openRound(uid, cat.id, 'solo', now);
    if (resume) return { code: resume.code, resumed: true };
    const want = b.count === undefined ? Trivia.L.soloCount : Number(b.count);
    if (![Trivia.L.soloQuick, Trivia.L.soloCount].includes(want)) throw new HttpError(400, `Choose ${Trivia.L.soloQuick} or ${Trivia.L.soloCount} questions.`);
    needRoom(uid); needReady(cat, Trivia.L.minToPlay);
    const count = Math.min(want, Trivia.countIn(cat.id)); // a small category plays all it has
    const code = Quiz.createRow({ host: uid, title: `${cat.name} round`, topic: cat.name, secs: Trivia.L.soloSecs, questions: Trivia.draw(cat.id, count, seenBy(uid, cat.id)), kind: 'solo', category: cat.id });
    return { code, resumed: false };
  }, { auth: true });

  // Marathon: a long line of questions (unseen ones first). The run ends on the 3rd wrong answer or timeout, or when the questions run out.
  route('POST', '/api/trivia/:cat/marathon', (ctx) => {
    const cat = needCat(ctx), uid = ctx.user.id, now = Date.now();
    const resume = openRound(uid, cat.id, 'marathon', now);
    if (resume) return { code: resume.code, resumed: true };
    needRoom(uid); needReady(cat, Trivia.L.minToPlay);
    const code = Quiz.createRow({ host: uid, title: `${cat.name} marathon`, topic: cat.name, secs: Trivia.L.soloSecs, questions: Trivia.draw(cat.id, Trivia.L.marathonMax, seenBy(uid, cat.id)), kind: 'marathon', category: cat.id });
    return { code, resumed: false };
  }, { auth: true });

  route('POST', '/api/trivia/:cat/contest', (ctx) => {
    const cat = needCat(ctx), uid = ctx.user.id, now = Date.now(), b = ctx.body || {};
    const count = b.count === undefined ? 10 : Number(b.count), secs = b.secs === undefined ? 20 : Number(b.secs);
    if (!Trivia.COUNTS.includes(count)) throw new HttpError(400, 'Choose 10 or 20 questions.');
    if (!Trivia.SECS.includes(secs)) throw new HttpError(400, 'Choose 15, 20 or 30 seconds per question.');
    needRoom(uid); needReady(cat, count);
    const code = Quiz.createRow({ host: uid, title: `${cat.name} contest`, topic: cat.name, secs, questions: Trivia.draw(cat.id, count, seenBy(uid, cat.id)), listed: b.pub === true, kind: 'contest', category: cat.id, closesAt: now + DAY });
    return { code };
  }, { auth: true });

  route('POST', '/api/trivia/:cat/match', (ctx) => {
    const cat = needCat(ctx), uid = ctx.user.id, now = Date.now();
    // already waiting for an opponent here? go back to that match instead of opening another
    const mine = sql.prepare("SELECT q.code, (SELECT COUNT(*) FROM quiz_plays x WHERE x.code = q.code) players FROM quizzes q WHERE q.kind = 'match' AND q.host_id = ? AND q.category = ? AND q.created_at > ? AND q.status = 'open' ORDER BY q.created_at DESC LIMIT 1").get(uid, cat.id, now - MATCH_WAIT);
    if (mine && mine.players < 2) {
      const done = sql.prepare('SELECT finished_at FROM quiz_plays WHERE code = ? AND user_id = ?').get(mine.code, uid);
      if (!done || !done.finished_at) return { code: mine.code, matched: false, resumed: true };
    }
    const theirs = sql.prepare("SELECT q.* FROM quizzes q WHERE q.kind = 'match' AND q.category = ? AND q.host_id != ? AND q.status = 'open' AND q.created_at > ? AND (SELECT COUNT(*) FROM quiz_plays x WHERE x.code = q.code) = 1 AND NOT EXISTS (SELECT 1 FROM quiz_plays x WHERE x.code = q.code AND x.user_id = ?) ORDER BY q.created_at ASC LIMIT 1").get(cat.id, uid, now - MATCH_WAIT, uid);
    needRoom(uid);
    if (theirs) return { code: theirs.code, matched: true, opponent: nameOf(theirs.host_id) };
    needReady(cat, Trivia.L.minToPlay);
    const code = Quiz.createRow({ host: uid, title: `${cat.name} match`, topic: cat.name, secs: Trivia.L.soloSecs, questions: Trivia.draw(cat.id, Math.min(Trivia.L.soloQuick, Trivia.countIn(cat.id)), seenBy(uid, cat.id)), kind: 'match', category: cat.id, closesAt: now + 2 * 3600000 });
    return { code, matched: false };
  }, { auth: true });

  // ---- owner / admin: the question bank ----
  route('GET', '/api/admin/trivia', (ctx) => { needAdmin(ctx); return Trivia.adminView(); }, { auth: true });

  route('PUT', '/api/admin/trivia/settings', (ctx) => {
    needAdmin(ctx);
    Trivia.setOpen(ctx.body && ctx.body.open === true);
    console.log(`[admin] ${ctx.user.username} quiz categories ${Trivia.isOpen() ? 'opened' : 'locked'}`);
    return { open: Trivia.isOpen() };
  }, { auth: true });

  route('POST', '/api/admin/trivia/categories', (ctx) => { needAdmin(ctx); return fail(Trivia.addCategory(ctx.body || {})); }, { auth: true });
  route('PUT', '/api/admin/trivia/categories/:id', (ctx) => { needAdmin(ctx); return fail(Trivia.updateCategory(ctx.params.id, ctx.body || {})); }, { auth: true });
  route('DELETE', '/api/admin/trivia/categories/:id', (ctx) => { needAdmin(ctx); return fail(Trivia.deleteCategory(ctx.params.id)); }, { auth: true });

  // body: { questions: [{q, options, answer, explain}] } or { text: "pasted questions" }
  route('POST', '/api/admin/trivia/categories/:id/questions', (ctx) => {
    needAdmin(ctx);
    const b = ctx.body || {};
    const list = b.text !== undefined ? Trivia.parseText(b.text) : b.questions;
    const r = fail(Trivia.addQuestions(ctx.params.id, list));
    return r;
  }, { auth: true, maxBody: 300 * 1024 });

  route('PUT', '/api/admin/trivia/questions/:id', (ctx) => { needAdmin(ctx); return fail(Trivia.updateQuestion(ctx.params.id, ctx.body || {})); }, { auth: true });
  route('DELETE', '/api/admin/trivia/questions/:id', (ctx) => { needAdmin(ctx); return fail(Trivia.deleteQuestion(ctx.params.id)); }, { auth: true });
};
