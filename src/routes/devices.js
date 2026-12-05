'use strict';
//  * POST /api/device           a player's phone or computer says what it is: { standalone, installed, touch }
//  * GET  /api/admin/devices    admin: how many players use each kind of device, and how many installed the app
const { db, save } = require('../db');
const { HttpError } = require('../util');
const Devices = require('../devices');
const needAdmin = (ctx) => { if (!require('./admin').isAdmin(ctx.user)) throw new HttpError(404, 'Not found.'); };

module.exports = ({ route }) => {
  route('POST', '/api/device', (ctx) => {
    const b = ctx.body || {};
    if (Devices.record(ctx.user, ctx.req && ctx.req.headers ? ctx.req.headers['user-agent'] : '', { standalone: b.standalone === true, installed: b.installed === true, touch: b.touch === true })) save();
    return { ok: true };
  }, { auth: true });
  route('GET', '/api/admin/devices', (ctx) => { needAdmin(ctx); return Devices.report(Object.values(db.users)); }, { auth: true });
};
