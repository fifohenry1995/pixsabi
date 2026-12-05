'use strict';
// What kind of device a player uses, and whether they have installed PixSabi on their home screen.
// PixSabi is a web app, so there is no app store download count. What we can count is real: players whose phone told us the
// app was installed (Android and desktop Chrome say so), and players who opened it from the home screen icon (this also catches
// iPhone, which never says "installed"). Each player is counted once, under the device they used most recently.
const TYPES = ['android', 'ios', 'laptop', 'other'];
const LABELS = { android: 'Android phones and tablets', ios: 'iPhone and iPad', laptop: 'Laptops and computers', other: 'Other devices' };

// ua: the User-Agent text. touch: the browser says it has a touch screen (an iPad pretends to be a Mac).
function typeOf(ua, touch) {
  ua = String(ua || '');
  if (/android/i.test(ua)) return 'android';
  if (/iphone|ipad|ipod/i.test(ua)) return 'ios';
  if (/macintosh|mac os x/i.test(ua)) return touch ? 'ios' : 'laptop';
  if (/windows nt|cros|x11|linux/i.test(ua)) return 'laptop';
  return 'other';
}

// Records what a player just told us. Returns true if anything changed (so the caller knows to save).
function record(u, ua, info, now = Date.now()) {
  const type = typeOf(ua, !!(info && info.touch));
  const standalone = !!(info && info.standalone);
  const installed = !!(info && info.installed);
  const d = u.device || (u.device = {});
  let changed = false;
  if (d.type !== type) { d.type = type; changed = true; }
  if (!!d.standalone !== standalone) { d.standalone = standalone; changed = true; }
  if (!d.at || now - d.at > 24 * 3600 * 1000) { d.at = now; changed = true; }   // at most one write a day for a player who changes nothing
  if ((standalone || installed) && !u.installedAt) { u.installedAt = now; u.installedType = type; changed = true; }
  return changed;
}

function report(users) {
  const mk = () => ({ android: 0, ios: 0, laptop: 0, other: 0, unknown: 0 });
  const players = mk(), installed = mk();
  let installedTotal = 0, all = 0;
  for (const u of users) {
    all++;
    const t = u.device && TYPES.includes(u.device.type) ? u.device.type : 'unknown';
    players[t]++;
    if (u.installedAt) { installed[TYPES.includes(u.installedType) ? u.installedType : t]++; installedTotal++; }
  }
  return { all, players, installed, installedTotal, labels: LABELS };
}
module.exports = { TYPES, LABELS, typeOf, record, report };
