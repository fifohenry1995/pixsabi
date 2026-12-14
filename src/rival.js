'use strict';
// Daily rival: every Lagos day each player gets one rival, a player a little ahead of them in points
// (for 820 points, somebody on 860 or more). The rival stays the same all day; the gap is worked out live.
const { db, sql, save, meta, fcmTokens, pushSubs } = require('./db');
const Safety = require('./safety');

const lagosDate = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
const MIN_GAP = 20;
const MAX_SHOWS = 3;                 // the pop-up can appear up to 3 times a day
const SHOW_EVERY_MS = 4 * 3600_000;  // at least 4 hours apart
const PUSH_HOUR = 8;                 // the morning alert goes out from 8am Lagos time
const hash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const near = sql.prepare('SELECT id FROM users WHERE points >= ? AND points <= ? AND id != ? ORDER BY points ASC LIMIT 40');
const next = sql.prepare('SELECT id FROM users WHERE points > ? AND id != ? ORDER BY points ASC LIMIT 20');

function pick(u, date) {
  const p = u.points | 0;
  const ok = (r) => { const t = db.users[r.id]; return t && !Safety.eitherBlocked(u, t) ? t : null; };
  let pool = near.all(p + MIN_GAP, p + Math.max(60, Math.ceil(p * 0.08)), u.id).map(ok).filter(Boolean);
  if (!pool.length) pool = next.all(p, u.id).map(ok).filter(Boolean);
  if (!pool.length) return null;
  return pool[hash(u.id + ':' + date) % pool.length];
}

function view(u, now = Date.now()) {
  const date = lagosDate();
  let r = u.rival && u.rival.date === date ? u.rival : null;
  let t = r && db.users[r.id];
  if (!t) {
    t = pick(u, date);
    if (!t) return null;
    r = u.rival = { date, id: t.id, shown: 0, last: 0 };
    save();
  }
  const gap = (t.points | 0) - (u.points | 0);
  const shown = r.shown != null ? r.shown : (r.seen ? 1 : 0);
  const again = shown === 0 || (shown < MAX_SHOWS && now - (r.last || 0) >= SHOW_EVERY_MS);
  return { name: t.username, points: t.points | 0, gap, passed: gap <= 0, show: gap > 0 && again };
}

// The pop-up was shown: count it, so it comes back later (up to 3 times a day, 4 hours apart).
function markSeen(u, now = Date.now()) {
  if (!u.rival || u.rival.date !== lagosDate()) return;
  u.rival.shown = (u.rival.shown != null ? u.rival.shown : (u.rival.seen ? 1 : 0)) + 1;
  u.rival.last = now; save();
}

// Every morning (from 8am Lagos) each player with the phone app or browser alerts switched on is told who today's rival is.
// Done once a day (remembered in the database), in small batches so the game stays responsive.
function morningPush(now = new Date()) {
  const date = lagosDate(now);
  const hour = Number(now.toLocaleString('en-GB', { timeZone: 'Africa/Lagos', hour: '2-digit', hour12: false })) % 24;
  if (hour < PUSH_HOUR || meta.get('rival_push') === date) return Promise.resolve(0);
  meta.set('rival_push', date);
  const { notify } = require('./notify');
  const { q } = require('./db');
  const ids = q.allUserIds();
  let i = 0, sent = 0;
  return new Promise((resolve) => {
    const step = () => {
      for (const end = Math.min(i + 100, ids.length); i < end; i++) {
        try {
          const u = db.users[ids[i]];
          if (!u || u.alertsOff || u.rivalPushDate === date) continue;
          if (!fcmTokens.of(u.id).length && !pushSubs.of(u.id).length) continue;
          const v = view(u, now.getTime());
          if (!v || !v.show) continue;
          u.rivalPushDate = date;
          if (notify(u.id, { kind: 'rival', title: `${v.gap} point${v.gap === 1 ? '' : 's'} behind!`, body: `${v.name} is your rival today. Play now to improve your points.`, url: '#/play' })) sent++;
        } catch (e) { console.error('[rival push]', e.message); }
      }
      if (i < ids.length) setImmediate(step); else { save(); resolve(sent); }
    };
    step();
  });
}
function startMorningPush() {
  const t = setInterval(() => { morningPush().catch((e) => console.error('[rival push]', e.message)); }, 10 * 60_000);
  if (t.unref) t.unref();
}

module.exports = { view, markSeen, pick, morningPush, startMorningPush, MAX_SHOWS, SHOW_EVERY_MS };
