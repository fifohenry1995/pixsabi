'use strict';
// Treasures: animated collectibles (a short looping video, GIF or picture) that players unlock with points or buy with coins,
// then show next to their name. The owner adds them on the admin page. Every treasure is a known item with a fixed price:
// nothing is random and nothing is a prize draw.
// Files live in content/treasures/ (or TREASURES_DIR); the list is content/treasures/treasures.json. A backup includes them.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = process.env.TREASURES_DIR || path.join(require('./paths').CONTENT_DIR, 'treasures');
const META = path.join(DIR, 'treasures.json');
const MAX_ITEMS = 60;
const RARITIES = ['common', 'rare', 'epic', 'legendary'];
const MAX_PRICE = 100000;

const TYPES = {
  'image/jpeg': { kind: 'image', ext: 'jpg', max: 800_000, magic: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  'image/png': { kind: 'image', ext: 'png', max: 800_000, magic: (b) => b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG' },
  'image/gif': { kind: 'gif', ext: 'gif', max: 2_500_000, magic: (b) => /^GIF8[79]a/.test(b.toString('latin1', 0, 6)) },
  'video/mp4': { kind: 'video', ext: 'mp4', max: 3_000_000, magic: (b) => b.toString('latin1', 4, 8) === 'ftyp' },
  'video/webm': { kind: 'video', ext: 'webm', max: 3_000_000, magic: (b) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
};
const MIME_BY_EXT = Object.fromEntries(Object.entries(TYPES).map(([mime, t]) => [t.ext, mime]));

function read() {
  let m = {};
  try { m = JSON.parse(fs.readFileSync(META, 'utf8')); } catch { /* none yet */ }
  return { items: Array.isArray(m.items) ? m.items.filter((i) => i && i.id) : [] };
}
function write(m) {
  fs.mkdirSync(DIR, { recursive: true });
  const tmp = META + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(m, null, 1) + '\n');
  fs.renameSync(tmp, META);
}
const newId = () => crypto.randomBytes(5).toString('hex');
const fileOf = (i) => path.join(DIR, `${i.id}.${i.ext}`);
const urlOf = (i) => `/treasure/${i.id}`;
const hasFile = (i) => fs.existsSync(fileOf(i));
const find = (id) => read().items.find((i) => i.id === id) || null;

// A player's treasures: u.treasures = { id: when }, u.showcase = id of the one shown next to their name.
const owns = (u, id) => !!(u && u.treasures && u.treasures[id]);
function showcaseOf(u) {
  if (!u || !u.showcase || !owns(u, u.showcase)) return null;
  const i = find(u.showcase);
  return i && hasFile(i) ? { id: i.id, name: i.name, kind: i.kind, url: urlOf(i), rarity: i.rarity } : null;
}

// The treasures a player owns, for their profile (newest first).
function ownedList(u) {
  if (!u || !u.treasures) return [];
  return Object.entries(u.treasures).sort((a, b) => b[1] - a[1]).map(([id]) => find(id)).filter((i) => i && i.active && hasFile(i))
    .map((i) => ({ id: i.id, name: i.name, kind: i.kind, url: urlOf(i), rarity: i.rarity }));
}

module.exports = { ownedList, DIR, MAX_ITEMS, MAX_PRICE, RARITIES, TYPES, MIME_BY_EXT, read, write, newId, fileOf, urlOf, find, hasFile, owns, showcaseOf };
