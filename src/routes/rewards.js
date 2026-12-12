'use strict';
// Coins for watching an advert, only inside the PixSabi Android app.
// The app (Sketchware + AdMob) shows a rewarded ad, then tells the page it finished. To keep it fair the server hands out
// a one-time code, waits a few seconds, allows a limited number of ads a day and then pays out the coins.
//   GET  /api/reward        -> { app, enabled, coins, left, perDay, interstitial }
//   POST /api/reward/start  -> { nonce }   (app only)
//   POST /api/reward/claim  { nonce } -> { earned, coins, left }
// Set REWARD_ADS=off on the server to switch it off. Set INTERSTITIAL_ADS=off to switch the app's between-level adverts off
// (the rules for those live in public/js/adgate.js).
const crypto = require('crypto');
const { save } = require('../db');
const { HttpError } = require('../util');
const Verify = require('../verify');

const COINS = 10;            // coins for one ad
const PER_DAY = 10;          // ads that pay per player per Lagos day
const MIN_WAIT_MS = 10_000;  // an ad cannot finish faster than this after it started
const MAX_WAIT_MS = 15 * 60_000;

const lagosDate = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Africa/Lagos' });
const enabled = () => String(process.env.REWARD_ADS || '').toLowerCase() !== 'off';
const interstitialOn = () => String(process.env.INTERSTITIAL_ADS || '').toLowerCase() !== 'off';
const inApp = (ctx) => /PixSabiApp/.test(String((ctx.req && ctx.req.headers && ctx.req.headers['user-agent']) || ''));
const pending = new Map(); // userId -> { nonce, at }

function used(u) {
  if (!u.adCoins || u.adCoins.day !== lagosDate()) u.adCoins = { day: lagosDate(), n: 0 };
  return u.adCoins.n;
}
const left = (u) => Math.max(0, PER_DAY - used(u));

module.exports = ({ route }) => {
  route('GET', '/api/reward', (ctx) => ({ app: inApp(ctx), enabled: enabled(), coins: COINS, left: left(ctx.user), perDay: PER_DAY, interstitial: interstitialOn() }), { auth: true });

  route('POST', '/api/reward/start', (ctx) => {
    if (!enabled()) throw new HttpError(503, 'Coins from adverts are not available right now.');
    if (!inApp(ctx)) throw new HttpError(403, 'Watch an advert in the PixSabi app to get coins.');
    if (Verify.pending(ctx.user)) throw new HttpError(403, 'Confirm your email first (open the link we sent you) to earn coins from adverts.');
    if (left(ctx.user) <= 0) throw new HttpError(429, `You have used all ${PER_DAY} adverts for today. Come back tomorrow.`);
    const nonce = crypto.randomBytes(12).toString('hex');
    pending.set(ctx.user.id, { nonce, at: Date.now() });
    return { nonce };
  }, { auth: true });

  route('POST', '/api/reward/claim', (ctx) => {
    if (!enabled()) throw new HttpError(503, 'Coins from adverts are not available right now.');
    if (!inApp(ctx)) throw new HttpError(403, 'Watch an advert in the PixSabi app to get coins.');
    const u = ctx.user, p = pending.get(u.id), now = Date.now();
    if (!p || p.nonce !== String((ctx.body || {}).nonce || '')) throw new HttpError(400, 'That advert was not started. Please try again.');
    if (now - p.at > MAX_WAIT_MS) { pending.delete(u.id); throw new HttpError(400, 'That advert took too long. Please try again.'); }
    if (now - p.at < MIN_WAIT_MS) throw new HttpError(400, 'That was too quick. Please watch the whole advert.');
    pending.delete(u.id);                      // one code, one payout
    if (left(u) <= 0) throw new HttpError(429, `You have used all ${PER_DAY} adverts for today. Come back tomorrow.`);
    u.adCoins.n += 1;
    u.coins += COINS;
    save();
    return { earned: COINS, coins: u.coins, left: left(u) };
  }, { auth: true });
};
module.exports.inApp = inApp;
