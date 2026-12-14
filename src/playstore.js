'use strict';
// The Google Play link of the Android app. Set the Railway variable PLAY_STORE_URL once the app is live on Google Play. It can be the whole
// link (https://play.google.com/store/apps/details?id=com.pixsabi.apk) or only the package name (com.pixsabi.apk). Anything else is ignored.
// While it is empty the game behaves as before; once set, the website's "get the app" buttons and every share message point to Google Play.
const RE_URL = /^https:\/\/play\.google\.com\/store\/apps\/details\?id=[A-Za-z0-9._]+(&[A-Za-z0-9._=%&-]*)?$/;
const RE_ID = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;
function url() {
  const v = String(process.env.PLAY_STORE_URL || '').trim();
  if (RE_URL.test(v)) return v;
  if (RE_ID.test(v)) return 'https://play.google.com/store/apps/details?id=' + v;
  return '';
}
module.exports = { url };
