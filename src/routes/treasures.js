'use strict';
// Treasures: the player's collection page, unlock / buy, and choosing the one to show; plus the owner's upload and edit pages.
const fs = require('fs');
const { save } = require('../db');
const { HttpError } = require('../util');
const T = require('../treasures');

const clean = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
const whole = (v, max) => { const n = Number(v === '' || v == null ? 0 : v); if (!Number.isInteger(n) || n < 0 || n > max) return null; return n; };

module.exports = ({ route }) => {
  const isAdmin = (u) => require('./admin').isAdmin(u);
  const needAdmin = (ctx) => { if (!isAdmin(ctx.user)) throw new HttpError(404, 'Not found.'); };

  // What a player sees. The picture or video address is only given for treasures they own, so a locked one stays a surprise.
  const playerItem = (u, i) => {
    const owned = T.owns(u, i.id);
    const free = i.unlockPoints > 0 && u.points >= i.unlockPoints;
    return {
      id: i.id, name: i.name, blurb: i.blurb || '', rarity: i.rarity, kind: i.kind, price: i.price || 0, unlockPoints: i.unlockPoints || 0,
      owned, canUnlockFree: !owned && free, canBuy: !owned && !free && i.price > 0,
      url: owned ? T.urlOf(i) : '', showing: owned && u.showcase === i.id,
    };
  };
  const listFor = (u) => {
    const items = T.read().items.filter((i) => i.active && T.hasFile(i)).map((i) => playerItem(u, i));
    items.sort((a, b) => Number(b.owned) - Number(a.owned) || T.RARITIES.indexOf(a.rarity) - T.RARITIES.indexOf(b.rarity));
    return { items, coins: u.coins, points: u.points, showcase: T.showcaseOf(u), owned: items.filter((x) => x.owned).length };
  };

  route('GET', '/api/treasures', (ctx) => listFor(ctx.user), { auth: true });

  // Unlock (enough points: free) or buy (coins). Same treasure can only be had once.
  route('POST', '/api/treasures/:id/get', (ctx) => {
    const u = ctx.user;
    const i = T.find(String(ctx.params.id));
    if (!i || !i.active || !T.hasFile(i)) throw new HttpError(404, 'That treasure is not available.');
    if (T.owns(u, i.id)) throw new HttpError(409, 'You already have this treasure.');
    let how;
    if (i.unlockPoints > 0 && u.points >= i.unlockPoints) how = 'unlocked';
    else if (i.price > 0) {
      if (u.coins < i.price) throw new HttpError(402, `You need ${i.price} coins for this treasure. You have ${u.coins}.`);
      u.coins -= i.price;
      how = 'bought';
    } else throw new HttpError(403, i.unlockPoints > 0 ? `Reach ${i.unlockPoints} points to unlock this treasure. You have ${u.points}.` : 'This treasure is not available yet.');
    u.treasures = { ...(u.treasures || {}), [i.id]: Date.now() };
    if (!u.showcase) u.showcase = i.id;   // the first one you get is shown by itself; change it any time
    i.got = (i.got || 0) + 1;
    const m = T.read(); const mi = m.items.find((x) => x.id === i.id); if (mi) { mi.got = i.got; T.write(m); }
    save();
    console.log(`[treasures] ${u.username} ${how} "${i.name}"`);
    return { how, ...listFor(u) };
  }, { auth: true, strict: true });

  route('POST', '/api/treasures/showcase', (ctx) => {
    const u = ctx.user;
    const id = ctx.body.id == null || ctx.body.id === '' ? null : String(ctx.body.id);
    if (id && !T.owns(u, id)) throw new HttpError(403, 'You do not have that treasure yet.');
    u.showcase = id;
    save();
    return listFor(u);
  }, { auth: true, strict: true });

  // ---------- the owner ----------
  const adminView = () => ({
    max: T.MAX_ITEMS, rarities: T.RARITIES,
    items: T.read().items.map((i) => ({ ...i, url: T.urlOf(i), missing: !T.hasFile(i) })),
  });
  route('GET', '/api/admin/treasures', (ctx) => { needAdmin(ctx); return adminView(); }, { auth: true });

  const readFields = (b, cur) => {
    const name = clean(b.name, 40);
    if (!name) throw new HttpError(400, 'Give the treasure a name.');
    const rarity = T.RARITIES.includes(b.rarity) ? b.rarity : 'common';
    const price = whole(b.price, T.MAX_PRICE); const unlockPoints = whole(b.unlockPoints, 10_000_000);
    if (price == null) throw new HttpError(400, `The coin price must be a whole number from 0 to ${T.MAX_PRICE}.`);
    if (unlockPoints == null) throw new HttpError(400, 'The unlock points must be a whole number (0 for none).');
    if (price === 0 && unlockPoints === 0 && b.active !== false) throw new HttpError(400, 'Give it a coin price, unlock points, or both. With neither, nobody could get it. (Untick Active to keep it hidden.)');
    return { name, blurb: clean(b.blurb, 140), rarity, price, unlockPoints, active: b.active !== false, ...(cur || {}) };
  };

  route('POST', '/api/admin/treasures', (ctx) => {
    needAdmin(ctx);
    const m = T.read();
    if (m.items.length >= T.MAX_ITEMS) throw new HttpError(400, `You can keep up to ${T.MAX_ITEMS} treasures. Delete one first.`);
    const raw = String(ctx.body.file || '');
    const comma = raw.indexOf(',');
    const mime = /^data:([a-z0-9.+/-]+);base64$/.exec(raw.slice(0, comma));
    const type = mime && T.TYPES[mime[1]];
    if (!type) throw new HttpError(400, 'Use a JPG, PNG, GIF, MP4 or WEBM file.');
    const buf = Buffer.from(raw.slice(comma + 1), 'base64');
    if (buf.length < 200) throw new HttpError(400, 'That file looks empty.');
    if (buf.length > type.max) throw new HttpError(413, `That file is too big. Limit: ${Math.round(type.max / 100000) / 10} MB for ${type.kind === 'video' ? 'videos' : type.kind === 'gif' ? 'GIFs' : 'pictures'}. Make it smaller or shorter.`);
    if (!type.magic(buf)) throw new HttpError(400, 'That file is not a real ' + mime[1].split('/')[1].toUpperCase() + ' file.');
    const f = readFields(ctx.body);
    const item = { id: T.newId(), kind: type.kind, ext: type.ext, bytes: buf.length, ...f, got: 0, createdAt: Date.now() };
    fs.mkdirSync(T.DIR, { recursive: true });
    fs.writeFileSync(T.fileOf(item), buf);
    m.items.push(item);
    T.write(m);
    console.log(`[admin] ${ctx.user.username} added the treasure "${item.name}"`);
    return adminView();
  }, { auth: true, maxBody: 5_000_000 });

  route('PUT', '/api/admin/treasures/:id', (ctx) => {
    needAdmin(ctx);
    const m = T.read();
    const i = m.items.find((x) => x.id === String(ctx.params.id));
    if (!i) throw new HttpError(404, 'No such treasure.');
    Object.assign(i, readFields(ctx.body));
    T.write(m);
    return adminView();
  }, { auth: true });

  route('DELETE', '/api/admin/treasures/:id', (ctx) => {
    needAdmin(ctx);
    const m = T.read();
    const i = m.items.find((x) => x.id === String(ctx.params.id));
    if (!i) throw new HttpError(404, 'No such treasure.');
    m.items = m.items.filter((x) => x !== i);
    T.write(m);
    try { fs.unlinkSync(T.fileOf(i)); } catch { /* already gone */ }
    console.log(`[admin] ${ctx.user.username} deleted the treasure "${i.name}"`);
    return adminView();
  }, { auth: true });
};
