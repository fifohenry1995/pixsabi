'use strict';
// My Circle: a small group of friends. Anyone with the circle link or code can join; the owner can remove anybody.
// Members chat together (also while racing), and any member can start a free contest that alerts the whole circle.
// Kept in one small file (circles.json) on the data volume. Each circle keeps its newest 100 chat messages.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { db } = require('./db');

const FILE = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'circles.json');
const MAX_MEMBERS = 30;          // people in one circle
const MAX_CIRCLES_EACH = 5;      // circles one player can be in
const MAX_OWNED = 3;             // circles one player can own
const KEEP_MSGS = 100;
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

let data = null;                 // { circles: { CODE: {...} } }
let timer = null;

function load() {
  if (data) return data;
  try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); data = j && typeof j.circles === 'object' ? j : { circles: {} }; }
  catch { data = { circles: {} }; }
  return data;
}
function writeNow() {
  if (!data) return;
  try { const tmp = FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(data)); fs.renameSync(tmp, FILE); }
  catch (e) { console.error('[circles] could not save:', e.message); }
}
function save() {
  load();
  if (timer) return;
  timer = setTimeout(() => { timer = null; writeNow(); }, 1500);
  if (timer.unref) timer.unref();
}
function flush() { if (timer) { clearTimeout(timer); timer = null; } writeNow(); }
process.on('exit', flush);

const all = () => load().circles;
const get = (code) => all()[String(code || '').toUpperCase()] || null;
const isMember = (code, uid) => { const c = get(code); return !!c && c.members.includes(uid); };
const mineOf = (uid) => Object.values(all()).filter((c) => c.members.includes(uid));

function newCode() {
  for (let i = 0; i < 50; i++) {
    let s = '';
    const b = crypto.randomBytes(6);
    for (let k = 0; k < 6; k++) s += ALPHABET[b[k] % ALPHABET.length];
    if (!all()[s] && !db.challenges[s]) return s;
  }
  throw new Error('no free code');
}

function cleanName(raw) {
  return String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁩﻿]/g, ' ').replace(/\s+/g, ' ').trim();
}

function create(u, rawName) {
  const name = cleanName(rawName);
  if (name.length < 3 || name.length > 24) return { error: 'Give your circle a name of 3 to 24 letters.', status: 400 };
  if (require('./routes/chat').hasLink && require('./routes/chat').hasLink(name)) return { error: 'A circle name cannot be a link.', status: 400 };
  if (mineOf(u.id).length >= MAX_CIRCLES_EACH) return { error: `You are in ${MAX_CIRCLES_EACH} circles already. Leave one first.`, status: 400 };
  if (Object.values(all()).filter((c) => c.owner === u.id).length >= MAX_OWNED) return { error: `You can own ${MAX_OWNED} circles. Delete one first.`, status: 400 };
  const code = newCode();
  all()[code] = { code, name, owner: u.id, members: [u.id], removed: [], msgs: [], seq: 0, createdAt: Date.now() };
  save();
  return { circle: all()[code] };
}

function join(u, code) {
  const c = get(code);
  if (!c) return { error: 'We could not find that circle. Check the link or code.', status: 404 };
  if (c.members.includes(u.id)) return { circle: c, already: true };
  if (c.removed.includes(u.id)) return { error: 'The owner of this circle removed you, so you cannot join again.', status: 403 };
  if (c.members.length >= MAX_MEMBERS) return { error: `This circle is full (${MAX_MEMBERS} people).`, status: 409 };
  if (mineOf(u.id).length >= MAX_CIRCLES_EACH) return { error: `You are in ${MAX_CIRCLES_EACH} circles already. Leave one first.`, status: 400 };
  c.members.push(u.id);
  say(c, `${u.username} joined the circle.`);
  save();
  return { circle: c };
}

// A line from the circle itself (joined, left, started a contest). kind: 'info' or 'contest'.
function say(c, text, extra) {
  c.msgs.push({ id: ++c.seq, sys: true, t: String(text).slice(0, 200), at: Date.now(), ...(extra || {}) });
  if (c.msgs.length > KEEP_MSGS) c.msgs.splice(0, c.msgs.length - KEEP_MSGS);
}
function post(c, u, text) {
  const m = { id: ++c.seq, u: u.id, t: text, at: Date.now() };
  c.msgs.push(m);
  if (c.msgs.length > KEEP_MSGS) c.msgs.splice(0, c.msgs.length - KEEP_MSGS);
  save();
  return m;
}

function leave(u, code) {
  const c = get(code);
  if (!c || !c.members.includes(u.id)) return { error: 'You are not in this circle.', status: 404 };
  c.members = c.members.filter((id) => id !== u.id);
  if (!c.members.length) { delete all()[c.code]; save(); return { ok: true, gone: true }; }
  if (c.owner === u.id) { c.owner = c.members[0]; say(c, `${db.users[c.owner] ? db.users[c.owner].username : 'Someone'} is the new owner.`); }
  say(c, `${u.username} left the circle.`);
  save();
  return { ok: true };
}

function removeMember(owner, code, name) {
  const c = get(code);
  if (!c || !c.members.includes(owner.id)) return { error: 'You are not in this circle.', status: 404 };
  if (c.owner !== owner.id) return { error: 'Only the owner can remove people.', status: 403 };
  const t = db.users[String(name || '').toLowerCase()];
  if (!t || !c.members.includes(t.id)) return { error: 'That player is not in this circle.', status: 404 };
  if (t.id === owner.id) return { error: 'You are the owner. Delete the circle instead.', status: 400 };
  c.members = c.members.filter((id) => id !== t.id);
  if (!c.removed.includes(t.id)) c.removed.push(t.id);
  if (c.removed.length > 100) c.removed.shift();
  say(c, `${t.username} was removed from the circle.`);
  save();
  return { ok: true, target: t };
}

function destroy(owner, code) {
  const c = get(code);
  if (!c || c.owner !== owner.id) return { error: 'Only the owner can delete the circle.', status: 403 };
  delete all()[c.code]; save();
  return { ok: true, members: c.members };
}

function rename(owner, code, rawName) {
  const c = get(code);
  if (!c || c.owner !== owner.id) return { error: 'Only the owner can rename the circle.', status: 403 };
  const name = cleanName(rawName);
  if (name.length < 3 || name.length > 24) return { error: 'Give your circle a name of 3 to 24 letters.', status: 400 };
  c.name = name; save();
  return { ok: true };
}

module.exports = { MAX_MEMBERS, MAX_CIRCLES_EACH, KEEP_MSGS, get, isMember, mineOf, create, join, leave, removeMember, destroy, rename, post, say, save, flush, all };
