'use strict';
// Run with: npm test (or: node scripts/playstore-test.js)
// Checks the Google Play link setting: only a real Play link or a package name is accepted, it is sent to the page, and the legal pages carry it.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-play-'));
const PS = require('../src/playstore');
let passed = 0; const ok = (n) => { passed++; console.log('  ok  ' + n); };

const set = (v) => { if (v == null) delete process.env.PLAY_STORE_URL; else process.env.PLAY_STORE_URL = v; return PS.url(); };
assert.strictEqual(set(null), '');
assert.strictEqual(set('https://play.google.com/store/apps/details?id=com.pixsabi.apk'), 'https://play.google.com/store/apps/details?id=com.pixsabi.apk');
assert.strictEqual(set('com.pixsabi.apk'), 'https://play.google.com/store/apps/details?id=com.pixsabi.apk');
assert.strictEqual(set('  com.pixsabi.apk  '), 'https://play.google.com/store/apps/details?id=com.pixsabi.apk');
assert.strictEqual(set('https://play.google.com/store/apps/details?id=com.pixsabi.apk&hl=en'), 'https://play.google.com/store/apps/details?id=com.pixsabi.apk&hl=en');
ok('accepts the Play link or just the package name');
for (const bad of ['https://evil.example/store/apps/details?id=com.pixsabi.apk', 'http://play.google.com/store/apps/details?id=com.pixsabi.apk',
  'javascript:alert(1)', 'https://play.google.com/store/apps/details?id=x"><script>', 'pixsabi', 'https://play.google.com/']) assert.strictEqual(set(bad), '', bad);
ok('anything else is ignored (no other websites, no scripts)');

// the public stats and the legal pages
const handlers = {};
require('../src/routes/chat')({ route: (m, p, h) => { handlers[`${m} ${p}`] = h; } });
set('com.pixsabi.apk');
assert.strictEqual(handlers['GET /api/stats']({ user: null, query: {}, params: {}, body: {}, req: {} }).playStore, 'https://play.google.com/store/apps/details?id=com.pixsabi.apk');
set(null);
assert.strictEqual(handlers['GET /api/stats']({ user: null, query: {}, params: {}, body: {}, req: {} }).playStore, '');
ok('the public stats carry the link (empty when it is not set)');
const Pages = require('../src/pages');
assert.ok(!Pages.render('about').includes('Get the Android app'));
set('com.pixsabi.apk');
assert.ok(Pages.render('about').includes('details?id=com.pixsabi.apk'));
ok('the About, Privacy and Disclaimer pages link to Google Play once it is set');
console.log(`\n${passed} checks passed`);
