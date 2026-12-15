'use strict';
// Quiz lifelines.
//  * POST /api/quiz/:code/lifeline  { kind: 'fifty' | 'ask' }  buy a lifeline for the question I am on (solo rounds and marathons only)
//  * GET  /api/quizpoll/:id         the votes so far (the asker, or anybody who voted, or once it has closed)
//  * POST /api/quizpoll/:id/vote    { idx }  anybody in the chat room can vote once, for 30 seconds (1 thank-you coin a vote, up to 10 a day)
const { db, sql, save } = require('../db');
const { HttpError } = require('../util');
const Quiz = require('../quiz');
const Trivia = require('../trivia');
const LL = require('../lifelines');
const ChatLock = require('../chatlock');

const isAdmin = (u) => require('./admin').isAdmin(u);

module.exports = ({ route }) => {
  route('POST', '/api/quiz/:code/lifeline', (ctx) => {
    const u = ctx.user, now = Date.now();
    const kind = String((ctx.body || {}).kind || '');
    if (!LL.COST[kind]) throw new HttpError(400, 'Pick 50/50 or Ask the room.');
    const row = Quiz.rowOf(ctx.params.code);
    if (!row || (!isAdmin(u) && !Trivia.isOpen())) throw new HttpError(404, 'Not found.');
    if (!LL.allowedKind(row) || row.host_id !== u.id) throw new HttpError(400, 'Lifelines work in your own solo rounds and marathons.');
    const p = sql.prepare('SELECT * FROM quiz_plays WHERE code = ? AND user_id = ?').get(row.code, u.id);
    if (!p || p.finished_at || !p.served_at) throw new HttpError(409, 'There is no question waiting for you.');
    const qs = Quiz.parseQ(row);
    const item = qs[p.cur];
    if (!item) throw new HttpError(409, 'There is no question waiting for you.');
    if (now - p.served_at > row.secs * 1000) throw new HttpError(409, 'Time is up for this question.');
    const order = Quiz.orderFor(row.code, u.id, p.cur, item.options.length);
    const shown = order.map((k) => item.options[k]);

    // already bought for this question: show it again, no charge
    const had = LL.get(row.code, u.id, p.cur, kind);
    if (had) {
      if (kind === 'fifty') return { kind, remove: had.remove, coins: u.coins };
      const poll = LL.pollOf(had.id);
      return { kind, id: had.id, ends: poll ? poll.ends : 0, coins: u.coins };
    }
    if (LL.used(row.code, u.id) >= LL.MAX_PER_GAME) throw new HttpError(400, `You can use ${LL.MAX_PER_GAME} lifelines in one game.`);
    const cost = LL.COST[kind];
    if ((u.coins | 0) < cost) throw new HttpError(402, `You need ${cost} coins for this lifeline.`);

    if (kind === 'ask') {
      const l = ChatLock.current();
      if (l.locked && !isAdmin(u)) throw new HttpError(403, 'The chat room is paused, so you cannot ask it right now.');
      if ((u.chatMutedUntil || 0) > now) throw new HttpError(403, 'You cannot post in the chat room right now.');
      if (now - (LL.askedAt.get(u.id) || 0) < LL.ASK_GAP_MS) throw new HttpError(429, 'You asked the room a moment ago. Wait a little before you ask again.');
      u.coins -= cost; save();
      LL.askedAt.set(u.id, now);
      const poll = LL.createPoll(u, item.q, shown);
      LL.put(row.code, u.id, p.cur, 'ask', { id: poll.id });
      try { require('./chat').touchedEdit && require('./chat').touchedEdit(poll.chatId); } catch { /* the chat will pick it up anyway */ }
      return { kind, id: poll.id, ends: poll.ends, coins: u.coins };
    }
    const remove = LL.pickFifty(row.code, u.id, p.cur, order.indexOf(item.answer), item.options.length);
    u.coins -= cost; save();
    LL.put(row.code, u.id, p.cur, 'fifty', { remove });
    return { kind, remove, coins: u.coins };
  }, { auth: true });

  route('GET', '/api/quizpoll/:id', (ctx) => {
    const poll = LL.pollOf(ctx.params.id);
    if (!poll) throw new HttpError(404, 'That question is gone.');
    const now = Date.now(), ended = now > poll.ends;
    const mine = poll.asker === ctx.user.id, voted = poll.votes[ctx.user.id];
    const show = ended || mine || voted != null;
    const c = show ? LL.counts(poll, true) : null;
    return { id: poll.id, options: poll.options, ends: poll.ends, ended, mine, voted: voted == null ? null : voted, counts: c, total: c ? c.reduce((a, b) => a + b, 0) : null };
  }, { auth: true });

  route('POST', '/api/quizpoll/:id/vote', (ctx) => {
    const poll = LL.pollOf(ctx.params.id);
    if (!poll) throw new HttpError(404, 'That question is gone.');
    const r = LL.vote(poll, ctx.user, Number((ctx.body || {}).idx));
    if (r.error) throw new HttpError(r.status || 400, r.error);
    try { require('./chat').touchedEdit && require('./chat').touchedEdit(poll.chat_id); } catch { /* ignore */ }
    const c = LL.counts(LL.pollOf(poll.id), true);
    const reward = LL.rewardVoter(ctx.user);
    return { ok: true, counts: c, voted: Number(ctx.body.idx), reward, coins: ctx.user.coins };
  }, { auth: true });
};
