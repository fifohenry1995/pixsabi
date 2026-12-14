'use strict';
// Report and block (players), and the report list (admin).
//  * GET    /api/blocks                 the players I blocked
//  * POST   /api/blocks  { username }   block a player
//  * DELETE /api/blocks/:name           unblock
//  * POST   /api/report  { username, reason, messageId? }   tell the admin about a message or a player
//  * GET    /api/admin/reports          admin: newest reports
//  * POST   /api/admin/reports/:id/done admin: mark handled (or { done:false } to reopen)
const { db } = require('../db');
const { HttpError } = require('../util');
const S = require('../safety');
const { chat } = require('../db');

const userByName = (n) => db.users[String(n || '').toLowerCase()];

module.exports = ({ route }) => {
  route('GET', '/api/blocks', (ctx) => ({ blocked: S.listBlocked(ctx.user) }), { auth: true });

  route('POST', '/api/blocks', (ctx) => {
    const t = userByName(ctx.body.username);
    if (!t || t.id === ctx.user.id) throw new HttpError(404, 'No player has that username.');
    if (require('./admin').isAdmin(t)) throw new HttpError(400, 'You cannot block the PixSabi team. Use Report if something is wrong.');
    if (!S.block(ctx.user, t)) throw new HttpError(400, 'You have blocked too many players.');
    return { ok: true, blocked: S.listBlocked(ctx.user) };
  }, { auth: true });

  route('DELETE', '/api/blocks/:name', (ctx) => {
    const t = userByName(decodeURIComponent(ctx.params.name));
    if (t) S.unblock(ctx.user, t);
    return { ok: true, blocked: S.listBlocked(ctx.user) };
  }, { auth: true });

  route('POST', '/api/report', (ctx) => {
    const t = userByName(ctx.body.username);
    if (!t || t.id === ctx.user.id) throw new HttpError(404, 'No player has that username.');
    const reason = S.REASONS.includes(ctx.body.reason) ? ctx.body.reason : 'Other';
    let text = '', kind = 'player';
    const mid = Number.parseInt(ctx.body.messageId, 10);
    if (Number.isInteger(mid)) {
      const row = chat.get(mid);
      // only a message the reporter can see: from that player, in the room or in a private chat with the reporter
      const visible = row && row.user_id === t.id && (!row.to_id || row.to_id === ctx.user.id);
      if (visible) { text = row.text; kind = row.to_id ? 'private message' : 'room message'; }
    }
    if (!S.addReport({ by: ctx.user, about: t, reason, text, kind })) throw new HttpError(429, 'You have sent a lot of reports. Please wait a while.');
    console.log(`[report] ${ctx.user.username} reported ${t.username} (${kind}, ${reason})`);
    return { ok: true };
  }, { auth: true });

  const needAdmin = (ctx) => { if (!require('./admin').isAdmin(ctx.user)) throw new HttpError(404, 'Not found.'); };
  route('GET', '/api/admin/reports', (ctx) => { needAdmin(ctx); return { reports: S.listReports() }; }, { auth: true });
  route('POST', '/api/admin/reports/:id/done', (ctx) => {
    needAdmin(ctx);
    if (!S.markDone(String(ctx.params.id), ctx.body.done !== false)) throw new HttpError(404, 'That report is gone.');
    return { ok: true };
  }, { auth: true });
};
