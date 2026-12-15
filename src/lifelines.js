'use strict';
// Quiz lifelines (solo rounds and marathons only): 50/50 removes two wrong answers (10 coins),
// Ask the room posts the question to the public chat where anybody can vote for 30 seconds (15 coins).
// Each lifeline can be used once per question, and at most 3 in one game. Quiz scores still never change coins, points or ranks;
// lifelines are only a place to spend coins.
const crypto = require('crypto');
const { sql, db, chat, save } = require('./db');

sql.exec(`
  CREATE TABLE IF NOT EXISTS quiz_lifelines (
    code TEXT NOT NULL, user_id TEXT NOT NULL, q INTEGER NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}', at INTEGER NOT NULL,
    PRIMARY KEY (code, user_id, q, kind)
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS quiz_polls (
    id TEXT PRIMARY KEY, asker TEXT NOT NULL, question TEXT NOT NULL, options TEXT NOT NULL, votes TEXT NOT NULL DEFAULT '{}',
    ends INTEGER NOT NULL, created_at INTEGER NOT NULL, chat_id INTEGER
  ) WITHOUT ROWID;
`);

const COST = { fifty: 10, ask: 15 };
const MAX_PER_GAME = 3;
const POLL_MS = 30_000;
const VOTE_COINS = 1;           // thank-you coin for voting
const VOTE_COINS_PER_DAY = 10;  // so nobody can farm votes
const ASK_GAP_MS = 120_000;
const POLL_MARK = '\u0002';      // starts the text of a chat row that is a poll card (players cannot type it)
const askedAt = new Map();       // player id -> ms of their last "ask the room"

const allowedKind = (row) => row.kind === 'solo' || row.kind === 'marathon';
const used = (code, uid) => sql.prepare('SELECT COUNT(*) n FROM quiz_lifelines WHERE code = ? AND user_id = ?').get(code, uid).n;
const get = (code, uid, q, kind) => {
  const r = sql.prepare('SELECT data FROM quiz_lifelines WHERE code = ? AND user_id = ? AND q = ? AND kind = ?').get(code, uid, q, kind);
  if (!r) return null;
  try { return JSON.parse(r.data); } catch { return {}; }
};
const put = (code, uid, q, kind, data) => sql.prepare('INSERT OR REPLACE INTO quiz_lifelines (code, user_id, q, kind, data, at) VALUES (?,?,?,?,?,?)').run(code, uid, q, kind, JSON.stringify(data), Date.now());

// Two wrong answers to remove (positions in the order the player sees), always the same two for the same question.
function pickFifty(code, uid, q, correctPos, n) {
  const wrong = [...Array(n).keys()].filter((i) => i !== correctPos);
  const seed = crypto.createHash('sha1').update(`fifty|${code}|${uid}|${q}`).digest();
  for (let i = wrong.length - 1; i > 0; i--) { const j = seed[i % seed.length] % (i + 1); [wrong[i], wrong[j]] = [wrong[j], wrong[i]]; }
  return wrong.slice(0, 2).sort((a, b) => a - b);
}

// What the quiz screen needs to draw the lifeline buttons for the current question.
function stateFor(row, uid, q) {
  if (!allowedKind(row)) return null;
  const f = get(row.code, uid, q, 'fifty'), a = get(row.code, uid, q, 'ask');
  const n = used(row.code, uid);
  const poll = a && a.id ? pollOf(a.id) : null;
  return { cost: COST, left: Math.max(0, MAX_PER_GAME - n), fifty: f ? f.remove : null, ask: poll ? { id: poll.id, ends: poll.ends } : null };
}

function pollOf(id) {
  const r = sql.prepare('SELECT * FROM quiz_polls WHERE id = ?').get(String(id));
  if (!r) return null;
  let options = [], votes = {};
  try { options = JSON.parse(r.options); } catch { /* keep empty */ }
  try { votes = JSON.parse(r.votes); } catch { /* keep empty */ }
  return { ...r, options, votes };
}

function createPoll(asker, question, options) {
  const id = crypto.randomBytes(6).toString('hex');
  const now = Date.now();
  const chatId = chat.add(asker, POLL_MARK + id, null);
  sql.prepare('INSERT INTO quiz_polls (id, asker, question, options, ends, created_at, chat_id) VALUES (?,?,?,?,?,?,?)').run(id, asker.id, String(question).slice(0, 300), JSON.stringify(options.map((o) => String(o).slice(0, 120))), now + POLL_MS, now, chatId);
  return { id, chatId, ends: now + POLL_MS };
}

// Counts of votes per option, leaving out votes from players the asker blocked (or who blocked the asker).
function counts(poll, viewerForFilter) {
  const Safety = require('./safety');
  const c = poll.options.map(() => 0);
  const asker = db.users[poll.asker];
  for (const [uid, idx] of Object.entries(poll.votes)) {
    const v = db.users[uid];
    if (viewerForFilter && asker && v && Safety.eitherBlocked(asker, v)) continue;
    if (idx >= 0 && idx < c.length) c[idx]++;
  }
  return c;
}

const lagosDate = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
// 1 coin for a vote, up to 10 coins a day (Lagos time). Returns the coins given (0 once the day's limit is reached).
function rewardVoter(user, now = new Date()) {
  const today = lagosDate(now);
  if (!user.pollReward || user.pollReward.date !== today) user.pollReward = { date: today, n: 0 };
  if (user.pollReward.n >= VOTE_COINS_PER_DAY) return 0;
  user.pollReward.n++; user.coins = (user.coins | 0) + VOTE_COINS; save();
  return VOTE_COINS;
}

function vote(poll, user, idx, now = Date.now()) {
  const Safety = require('./safety');
  const asker = db.users[poll.asker];
  if (user.id === poll.asker) return { error: 'You asked this one. Wait for the room to vote.', status: 400 };
  if (now > poll.ends) return { error: 'Voting on this question has closed.', status: 409 };
  if (!Number.isInteger(idx) || idx < 0 || idx >= poll.options.length) return { error: 'Pick A, B, C or D.', status: 400 };
  if (poll.votes[user.id] != null) return { error: 'You already voted on this one.', status: 409 };
  if (asker && Safety.eitherBlocked(asker, user)) return { error: 'You cannot vote on this one.', status: 403 };
  poll.votes[user.id] = idx;
  sql.prepare('UPDATE quiz_polls SET votes = ? WHERE id = ?').run(JSON.stringify(poll.votes), poll.id);
  return { ok: true };
}

// The card shown in the chat room for a poll row.
function cardFor(row, me, now = Date.now()) {
  const poll = pollOf(String(row.text).slice(1));
  if (!poll) return null;
  const ended = now > poll.ends;
  const mine = poll.asker === me.id;
  const voted = poll.votes[me.id];
  const showCounts = ended || mine || voted != null;
  return { id: poll.id, question: poll.question, options: poll.options, ends: poll.ends, ended, mine, voted: voted == null ? null : voted, counts: showCounts ? counts(poll, true) : null };
}

function sweep(now = Date.now()) {   // polls older than a day are not needed
  sql.prepare('DELETE FROM quiz_polls WHERE created_at < ?').run(now - 86400_000);
  sql.prepare('DELETE FROM quiz_lifelines WHERE at < ?').run(now - 30 * 86400_000);
}
const t = setInterval(() => { try { sweep(); } catch { /* try later */ } }, 3600_000);
if (t.unref) t.unref();

module.exports = { VOTE_COINS, VOTE_COINS_PER_DAY, rewardVoter, COST, MAX_PER_GAME, POLL_MS, ASK_GAP_MS, POLL_MARK, askedAt, allowedKind, used, get, put, pickFifty, stateFor, pollOf, createPoll, counts, vote, cardFor, sweep };
