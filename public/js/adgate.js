/* Interstitial advert rules for the PixSabi Android app. Pure logic, no screen code, so it can be tested.
   The aim is to stay well inside Google AdMob and Google Play rules:
   - only at a logical break (a finished level), never while a question, timer, race or chat is going on
   - never when the app opens or closes, never after the Back button
   - at most one advert every 3 levels, at least 3 minutes apart, and at most 8 a day
   - not right after a rewarded advert, and not in a player's first half hour or first 5 levels
   The page keeps a small record on the phone and passes it in and out of these functions. */
(function () {
  var NS = (typeof window !== 'undefined' ? (window.NS = window.NS || {}) : {});
  var RULES = { every: 3, minGapMs: 3 * 60000, afterRewardMs: 3 * 60000, perDay: 8, minLevels: 6, minAgeMs: 30 * 60000 };

  function init(st, now) {
    st = st && typeof st === 'object' ? st : {};
    return {
      first: Number(st.first) > 0 ? Number(st.first) : now,
      day: String(st.day || ''), n: Number(st.n) || 0,
      last: Number(st.last) || 0, lastReward: Number(st.lastReward) || 0,
      levels: Number(st.levels) || 0, since: Number(st.since) || 0,
    };
  }
  // Call once when a level is finished. Returns { show, why, state }. It only counts the level; it never records an advert.
  function decide(state, now, ctx) {
    var s = init(state, now); ctx = ctx || {};
    s.levels += 1; s.since += 1;
    if (s.day !== ctx.day) { s.day = ctx.day; s.n = 0; }
    var why = '';
    if (!ctx.enabled) why = 'off';
    else if (ctx.hidden) why = 'app not on screen';
    else if (s.levels < RULES.minLevels) why = 'new player';
    else if (now - s.first < RULES.minAgeMs) why = 'new player';
    else if (s.since < RULES.every) why = 'not yet';
    else if (s.n >= RULES.perDay) why = 'daily limit';
    else if (now - s.last < RULES.minGapMs) why = 'too soon after the last advert';
    else if (now - s.lastReward < RULES.afterRewardMs) why = 'just watched a rewarded advert';
    return { show: !why, why: why, state: s };
  }
  // Call only when an advert was really shown.
  function shown(state, now, day) {
    var s = init(state, now);
    if (s.day !== day) { s.day = day; s.n = 0; }
    s.n += 1; s.last = now; s.since = 0;
    return s;
  }
  // Call after a rewarded advert (coins or bonus), so an interstitial never follows straight after it.
  function rewarded(state, now) { var s = init(state, now); s.lastReward = now; return s; }

  NS.adgate = { RULES: RULES, init: init, decide: decide, shown: shown, rewarded: rewarded };
  if (typeof module !== 'undefined' && module.exports) module.exports = NS.adgate;
})();
