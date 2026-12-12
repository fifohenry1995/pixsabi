'use strict';
// Run with: npm test (or: node scripts/adgate-test.js)
// Checks the between-levels advert rules (public/js/adgate.js) and the server switch.
const assert = require('assert');
const G = require('../public/js/adgate.js');
const R = G.RULES;
let passed = 0;
const ok = (n) => { passed++; console.log('  ok  ' + n); };
const MIN = 60000, DAY = '2026-12-12';
const ctx = (o) => ({ day: DAY, enabled: true, hidden: false, ...o });

// Play n levels, one a minute, starting 'start' ms after install. Returns { shows, state, times }.
function play(n, { start = 0, every = MIN, st = null, c = {} } = {}) {
  let state = G.init(st, 1_000_000), t = 1_000_000 + start, shows = [];
  for (let i = 1; i <= n; i++, t += every) {
    const d = G.decide(state, t, ctx(c)); state = d.state;
    if (d.show) { shows.push(i); state = G.shown(state, t, DAY); }
  }
  return { shows, state };
}

// 1. A new player sees nothing in their first half hour and first 5 levels.
let r = play(5, { every: 10 * MIN });
assert.deepStrictEqual(r.shows, [], 'first 5 levels');
r = play(20, { every: 1 * MIN });   // 20 levels in 20 minutes: still inside the first 30 minutes
assert.deepStrictEqual(r.shows, [], 'first half hour');
ok('no advert in a new player\'s first 5 levels or first 30 minutes');

// 2. Never more often than one in 3 levels, and never closer than 3 minutes.
r = play(60, { start: 2 * 60 * MIN, every: 1 * MIN });
for (let i = 1; i < r.shows.length; i++) assert.ok(r.shows[i] - r.shows[i - 1] >= R.every, 'gap in levels');
assert.ok(r.shows.length > 0 && r.shows.length <= 20);
r = play(30, { start: 2 * 60 * MIN, every: 20_000 });  // very fast play: 30 levels in 10 minutes
for (let i = 1; i < r.shows.length; i++) assert.ok((r.shows[i] - r.shows[i - 1]) * 20_000 >= R.minGapMs, 'time gap');
assert.ok(r.shows.length <= 4, 'fast play still capped: ' + r.shows);
ok('at most one advert every 3 levels and at least 3 minutes apart');

// 3. Daily limit.
r = play(400, { start: 2 * 60 * MIN, every: 5 * MIN });
assert.strictEqual(r.shows.length, R.perDay, 'daily limit is ' + R.perDay);
ok('no more than ' + R.perDay + ' adverts a day');

// 4. A new day starts again.
let s = r.state; assert.strictEqual(s.n, R.perDay);
let t = 1_000_000 + 99 * 60 * MIN, d;
for (let i = 0; i < 3; i++) d = G.decide(s, t + i * 5 * MIN, ctx({ day: '2026-12-13' })), s = d.state;
assert.ok(d.show && s.n === 0, 'new day resets the count');
ok('the daily count resets on a new day');

// 5. Not straight after a rewarded advert.
let st = G.init(null, 1_000_000); st.levels = 50; st.since = 5; st.first = 1;
st = G.rewarded(st, 5_000_000);
d = G.decide(st, 5_000_000 + MIN, ctx()); assert.ok(!d.show && /rewarded/.test(d.why), d.why);
d = G.decide(d.state, 5_000_000 + 4 * MIN, ctx()); assert.ok(d.show, 'allowed again after 3 minutes');
ok('no interstitial right after a rewarded advert');

// 6. Off switch, app in background, and a failed advert never counts.
st = G.init(null, 1_000_000); st.levels = 50; st.since = 5; st.first = 1;
assert.ok(!G.decide(st, 9e9, ctx({ enabled: false })).show, 'switched off');
assert.ok(!G.decide(st, 9e9, ctx({ hidden: true })).show, 'hidden');
d = G.decide(st, 9e9, ctx()); assert.ok(d.show);
assert.strictEqual(d.state.n, 0, 'decide alone records nothing');
assert.strictEqual(d.state.last, 0);
ok('off switch, background app and a failed advert are handled');

// 7. Garbage in saved state does not crash or show adverts early.
for (const bad of [null, undefined, 'x', 5, { levels: 'a', first: 'b' }, []]) { d = G.decide(bad, 1_000_000, ctx()); assert.ok(!d.show); }
ok('a damaged saved record is safe');

// 8. The page only calls it at level complete, and the server can switch it off.
const fs = require('fs'), path = require('path');
const app = fs.readFileSync(path.join(__dirname, '..', 'public/js/app.js'), 'utf8');
assert.ok(/function resultDialog\(opts\) \{\s*if \(!opts\.label\) return renderResult\(opts\);/.test(app), 'only level-complete screens');
assert.strictEqual((app.match(/showInterstitial\(\)/g) || []).length, 1, 'one place asks for an advert');
assert.ok(/ad-wait/.test(app), 'loading screen before the advert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(require('os').tmpdir(), 'pixsabi-adgate-'));
const { db, newUser } = require('../src/db');
const handlers = {};
require('../src/routes/rewards')({ route: (m, p, h) => { handlers[`${m} ${p}`] = h; } });
const u = newUser('ada', 'x'); db.users[u.id] = u;
const req = { headers: { 'user-agent': 'PixSabiApp' } };
assert.strictEqual(handlers['GET /api/reward']({ user: u, req }).interstitial, true);
process.env.INTERSTITIAL_ADS = 'off';
assert.strictEqual(handlers['GET /api/reward']({ user: u, req }).interstitial, false);
ok('page uses it only on level-complete screens; INTERSTITIAL_ADS=off switches it off');

console.log(`\nAll ${passed} between-levels advert checks passed.`);
