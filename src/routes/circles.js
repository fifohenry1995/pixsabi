'use strict';
// My Circle: friends who chat together and race together.
//  * GET    /api/circles                      my circles
//  * POST   /api/circles {name}               make a circle
//  * GET    /api/circles/:code/preview        name, owner and size (what the join page shows)
//  * POST   /api/circles/:code/join           join with the link or code
//  * GET    /api/circles/:code                members, contests that can still be joined, and recent chat (?after=<id> for only new messages)
//  * POST   /api/circles/:code/chat {text}    say something to the circle
//  * POST   /api/circles/:code/invite {name}  alert a friend with the circle link
//  * POST   /api/circles/:code/contest {...}  start a free race and alert everybody in the circle
//  * POST   /api/circles/:code/leave          leave (the next member becomes owner if the owner leaves)
//  * PUT    /api/circles/:code {name}         owner renames
//  * DELETE /api/circles/:code/members/:name  owner removes a member (they cannot rejoin)
//  * DELETE /api/circles/:code                owner deletes the circle
const { db, avatarUrl } = require('../db');
const { HttpError } = require('../util');
const Circles = require('../circles');
const Safety = require('../safety');
const { notify } = require('../notify');

const MAX_LEN = 300;
const lastPost = new Map();   // player id -> [ms]

const fail = (r) => { if (r.error) throw new HttpError(r.status || 400, r.error); return r; };
const nameOf = (id) => (db.users[id] ? db.users[id].username : 'Someone');

function need(ctx) {
  const c = Circles.get(ctx.params.code);
  if (!c) throw new HttpError(404, 'We could not find that circle. Check the link or code.');
  if (!c.members.includes(ctx.user.id)) throw new HttpError(403, 'Join this circle first.');
  return c;
}

function clean(raw) {
  return String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g, ' ').replace(/\s+/g, ' ').trim();
}

function openContests(c) {
  const out = [];
  for (const ch of Object.values(db.challenges)) {
    if (ch.circle !== c.code || !ch.race || ch.status !== 'waiting' || ch.startedAt) continue;
    out.push({ id: ch.id, host: nameOf(ch.createdBy), category: ch.category || 'Naija', rounds: ch.rounds, players: Object.keys(ch.players).length });
  }
  return out.slice(0, 5);
}

function view(c, me, after) {
  const msgs = c.msgs.filter((m) => m.id > after && (m.sys || !Safety.hasBlocked(me, m.u)))
    .map((m) => (m.sys
      ? { id: m.id, sys: true, text: m.t, at: m.at, contest: m.contest || null }
      : { id: m.id, username: nameOf(m.u), avatar: db.users[m.u] ? avatarUrl(db.users[m.u]) : null, text: m.t, at: m.at, mine: m.u === me.id }));
  return {
    code: c.code, name: c.name, owner: nameOf(c.owner), isOwner: c.owner === me.id,
    members: c.members.map((id) => ({ username: nameOf(id), avatar: db.users[id] ? avatarUrl(db.users[id]) : null, owner: id === c.owner, you: id === me.id })),
    max: Circles.MAX_MEMBERS, contests: openContests(c), messages: msgs.slice(-60), last: c.seq,
  };
}

module.exports = ({ route }) => {
  route('GET', '/api/circles', (ctx) => ({
    circles: Circles.mineOf(ctx.user.id).map((c) => ({ code: c.code, name: c.name, count: c.members.length, owner: c.owner === ctx.user.id, contests: openContests(c).length })),
    max: Circles.MAX_CIRCLES_EACH,
  }), { auth: true });

  route('POST', '/api/circles', (ctx) => {
    const r = fail(Circles.create(ctx.user, (ctx.body || {}).name));
    return { code: r.circle.code };
  }, { auth: true });

  route('GET', '/api/circles/:code/preview', (ctx) => {
    const c = Circles.get(ctx.params.code);
    if (!c) throw new HttpError(404, 'We could not find that circle. Check the link or code.');
    return { code: c.code, name: c.name, owner: nameOf(c.owner), count: c.members.length, max: Circles.MAX_MEMBERS, member: c.members.includes(ctx.user.id) };
  }, { auth: true });

  route('POST', '/api/circles/:code/join', (ctx) => {
    const r = fail(Circles.join(ctx.user, ctx.params.code));
    if (!r.already) notify(r.circle.owner, { kind: 'circle', from: ctx.user.id, title: `${ctx.user.username} joined ${r.circle.name}`, body: 'New member in your circle', url: `#/circle/${r.circle.code}` });
    return { code: r.circle.code };
  }, { auth: true });

  route('GET', '/api/circles/:code', (ctx) => {
    const c = need(ctx);
    const after = Number.parseInt(ctx.query.after, 10);
    return view(c, ctx.user, Number.isInteger(after) && after > 0 ? after : 0);
  }, { auth: true });

  route('POST', '/api/circles/:code/chat', (ctx) => {
    const c = need(ctx), u = ctx.user;
    if ((u.chatMutedUntil || 0) > Date.now()) throw new HttpError(403, 'You cannot send messages right now. A moderator has muted you for a while.');
    const text = clean((ctx.body || {}).text);
    if (!text) throw new HttpError(400, 'Type a message first.');
    if (text.length > MAX_LEN) throw new HttpError(400, `Keep messages to ${MAX_LEN} letters or fewer.`);
    const chat = require('./chat');
    if (chat.hasLink && chat.hasLink(text)) throw new HttpError(400, 'Links are not allowed in chat.');
    const now = Date.now();
    const times = (lastPost.get(u.id) || []).filter((t) => now - t < 60_000);
    if (times.length && now - times[times.length - 1] < (process.env.CHAT_MIN_GAP_MS != null ? Number(process.env.CHAT_MIN_GAP_MS) : 1000)) throw new HttpError(429, 'Slow down a little.');
    if (times.length >= 20) throw new HttpError(429, 'You are sending messages too fast. Wait a moment.');
    times.push(now); lastPost.set(u.id, times);
    const m = Circles.post(c, u, text);
    return { id: m.id };
  }, { auth: true });

  route('POST', '/api/circles/:code/invite', (ctx) => {
    const c = need(ctx), u = ctx.user;
    const t = db.users[String((ctx.body || {}).name || '').trim().toLowerCase()];
    if (!t) throw new HttpError(404, 'No player has that username.');
    if (t.id === u.id) throw new HttpError(400, 'You are already in your own circle.');
    if (c.members.includes(t.id)) throw new HttpError(400, `${t.username} is already in this circle.`);
    if (Safety.eitherBlocked(u, t)) throw new HttpError(403, 'You cannot invite this player.');
    const sent = notify(t.id, { kind: 'circle', from: u.id, title: `${u.username} invited you to ${c.name}`, body: 'Tap to join their circle', url: `#/circle/${c.code}` });
    return { ok: true, sent };
  }, { auth: true });

  route('POST', '/api/circles/:code/contest', (ctx) => {
    const c = need(ctx), u = ctx.user;
    const body = { ...(ctx.body || {}), maxPlayers: Math.min(20, Math.max(2, c.members.length)), opponent: '', sponsor: null };
    delete body.stake; delete body.entryFee;
    const Ch = require('./challenges');
    const made = Ch.createRace({ user: u, body });
    const ch = db.challenges[made.id];
    ch.circle = c.code;
    require('../db').save();
    const cat = ch.category || 'Naija';
    Circles.say(c, `${u.username} started a free ${cat} race. Join it!`, { contest: ch.id });
    Circles.save();
    let sent = 0;
    for (const id of c.members) {
      if (id === u.id) continue;
      if (notify(id, { kind: 'circle-contest', from: u.id, title: `${u.username} started a contest in ${c.name}`, body: `${cat} race, ${ch.rounds} levels. Free to join.`, url: `#/join/${ch.id}` })) sent++;
    }
    return { id: ch.id, alerted: sent };
  }, { auth: true });

  route('POST', '/api/circles/:code/leave', (ctx) => { fail(Circles.leave(ctx.user, ctx.params.code)); return { ok: true }; }, { auth: true });

  route('PUT', '/api/circles/:code', (ctx) => { fail(Circles.rename(ctx.user, ctx.params.code, (ctx.body || {}).name)); return { ok: true }; }, { auth: true });

  route('DELETE', '/api/circles/:code/members/:name', (ctx) => {
    const r = fail(Circles.removeMember(ctx.user, ctx.params.code, ctx.params.name));
    return { ok: true };
  }, { auth: true });

  route('DELETE', '/api/circles/:code', (ctx) => { fail(Circles.destroy(ctx.user, ctx.params.code)); return { ok: true }; }, { auth: true });
};
