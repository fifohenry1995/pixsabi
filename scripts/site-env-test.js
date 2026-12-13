'use strict';
// Checks that the Railway variables fill in the privacy page details.
const assert = require('assert');
process.env.DATA_DIR = require('fs').mkdtempSync(require('os').tmpdir() + '/site-');
process.env.SITE_BUSINESS_NAME = 'Acme Games Ltd';
process.env.SITE_CONTACT_EMAIL = 'hi@acme.ng';
process.env.SITE_ADDRESS = '1 Marina, Lagos, Nigeria';
process.env.SITE_WEBSITE = 'https://acme.ng';
process.env.SITE_EFFECTIVE_DATE = '13 December 2026';
const Pages = require('../src/pages');
const render = Pages.render || Pages.page || Pages.renderPage;
const names = Object.keys(Pages);
let html = '';
for (const k of names) { if (typeof Pages[k] === 'function') { try { const r = Pages[k]('privacy', {}); if (typeof r === 'string' && r.includes('Privacy')) { html = r; break; } } catch (e) { /* try next */ } } }
assert(html, 'could not render the privacy page via: ' + names.join(','));
for (const t of ['Acme Games Ltd', '1 Marina, Lagos, Nigeria', '13 December 2026']) assert(html.includes(t), 'missing ' + t);
assert(!html.includes('{{') && !html.includes('YOUR BUSINESS NAME'), 'placeholders or draft reminder left');
console.log('site-env: 1 check passed');
