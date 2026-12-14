'use strict';
// Player safety for the app stores: players can REPORT a message or a player and BLOCK a player.
//  * Blocks live on the player's own record (u.blocked = list of ids). A blocked player's room messages are hidden from the
//    blocker, they cannot message each other, and alerts from the blocked player are not sent.
//  * Reports are kept in a small file next to the other data (newest 300) for the admin to read on the Admin page.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db, save } = require('./db');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'reports.json');
const MAX_BLOCKS = 200;
const MAX_REPORTS = 300;
const REASONS = ['Spam', 'Abuse or harassment', 'Inappropriate content', 'Other'];

const blockedIds = (u) => (u && Array.isArray(u.blocked) ? u.blocked : []);
// true when `me` has blocked `otherId`
const hasBlocked = (me, otherId) => !!me && blockedIds(me).includes(otherId);
// true when either player has blocked the other
const eitherBlocked = (a, b) => !!a && !!b && (hasBlocked(a, b.id) || hasBlocked(b, a.id));

function block(me, target) {
  if (!target || target.id === me.id) return false;
  if (!Array.isArray(me.blocked)) me.blocked = [];
  if (me.blocked.includes(target.id)) return true;
  if (me.blocked.length >= MAX_BLOCKS) return false;
  me.blocked.push(target.id); save();
  return true;
}
function unblock(me, target) {
  if (!target || !Array.isArray(me.blocked)) return false;
  const n = me.blocked.length;
  me.blocked = me.blocked.filter((id) => id !== target.id);
  if (me.blocked.length !== n) save();
  return true;
}
const listBlocked = (me) => blockedIds(me).map((id) => db.users[id]).filter(Boolean).map((u) => ({ username: u.username }));

function read() { try { const a = JSON.parse(fs.readFileSync(FILE, 'utf8')); return Array.isArray(a) ? a : []; } catch { return []; } }
function write(list) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(list));
  fs.renameSync(tmp, FILE);
}
const recent = new Map(); // reporter id -> [ms]
function addReport({ by, about, reason, text, kind }) {
  const now = Date.now();
  const times = (recent.get(by.id) || []).filter((t) => now - t < 3600_000);
  if (times.length >= 8) return null;           // at most 8 reports an hour from one player
  times.push(now); recent.set(by.id, times);
  const list = read();
  const r = { id: crypto.randomBytes(5).toString('hex'), at: now, by: by.username, about: about.username, kind, reason, text: String(text || '').slice(0, 300), done: false };
  list.unshift(r);
  write(list.slice(0, MAX_REPORTS));
  return r;
}
const listReports = () => read();
function markDone(id, done) {
  const list = read(); const r = list.find((x) => x.id === id);
  if (!r) return false;
  r.done = done !== false; write(list); return true;
}
module.exports = { REASONS, hasBlocked, eitherBlocked, block, unblock, listBlocked, addReport, listReports, markDone };
