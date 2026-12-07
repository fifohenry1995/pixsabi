'use strict';
// Checks who counts as admin: ADMIN_USER (when set) wins over content/admin.txt. Run with: node scripts/adminname-test.js
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pixsabi-adm-'));
process.env.DATA_DIR = tmp;
const file = path.join(tmp, 'admin.txt');
fs.writeFileSync(file, '# admins\nOldName\n');
process.env.ADMIN_FILE = file;
delete process.env.ADMIN_USER;
const { isAdmin } = require('../src/routes/admin');
const u = (id) => ({ id });
assert.ok(isAdmin(u('oldname')), 'without ADMIN_USER the file decides');
assert.ok(!isAdmin(u('newname')));
process.env.ADMIN_USER = 'NewName, Helper';
assert.ok(isAdmin(u('newname')) && isAdmin(u('helper')), 'ADMIN_USER names are admins, any case');
assert.ok(!isAdmin(u('oldname')), 'once ADMIN_USER is set, the old file name is no longer an admin');
process.env.ADMIN_USER = '  ';
assert.ok(isAdmin(u('oldname')), 'an empty ADMIN_USER is ignored');
console.log('  ok  ADMIN_USER replaces the admin.txt list when set\n\n1 admin-name check passed');
