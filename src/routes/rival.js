'use strict';
// GET /api/rival       today's rival: { name, points, gap, passed, show } or { rival: null }
// POST /api/rival/seen the pop-up was shown, do not show it again today
const Rival = require('../rival');
module.exports = ({ route }) => {
  Rival.startMorningPush();
  route('GET', '/api/rival', (ctx) => ({ rival: Rival.view(ctx.user) }), { auth: true });
  route('POST', '/api/rival/seen', (ctx) => { Rival.markSeen(ctx.user); return { ok: true }; }, { auth: true });
};
