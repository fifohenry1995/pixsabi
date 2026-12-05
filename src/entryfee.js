'use strict';
// Entry fee for races. The host sets a fee in coins that every player pays to join. The winner takes 70% of the pot, and the
// game keeps 30%. The owner can pause the whole feature from the Admin page at any time: while it is paused nobody can create
// or join a race with an entry fee, and they see "This feature is not available currently." Races already running carry on
// and pay out as normal, so nobody's coins get stuck.
const fs = require('fs');
const path = require('path');
const SETTINGS = path.join(process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'entryfee.json');
const WINNER_PERCENT = 70;
const MIN_FEE = 10;
const MAX_FEE = 1000;
const NOT_AVAILABLE = 'This feature is not available currently.';

// Paused by default, like Premium: the owner opens it on the Admin page when ready.
let state = null;
function load() {
  if (state) return state;
  let s = {};
  try { s = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')) || {}; } catch { s = {}; }
  state = { open: s.open === true, races: Number(s.races) || 0, fees: Number(s.fees) || 0, paid: Number(s.paid) || 0, kept: Number(s.kept) || 0 };
  return state;
}
function save() {
  fs.mkdirSync(path.dirname(SETTINGS), { recursive: true });
  const tmp = SETTINGS + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(load()));
  fs.renameSync(tmp, SETTINGS);
}
const isOpen = () => load().open;
function setOpen(v) { load().open = !!v; save(); }
// The winner's share of a pot, in whole coins. The game keeps the rest (including any odd coin).
const winnerShare = (pot) => Math.floor((Number(pot) || 0) * WINNER_PERCENT / 100);
// Called once when a race with an entry fee finishes with a winner.
function recordFinished(pot, paid) {
  const s = load();
  s.races += 1; s.fees += pot; s.paid += paid; s.kept += pot - paid;
  save();
}
const totals = () => { const s = load(); return { races: s.races, fees: s.fees, paid: s.paid, kept: s.kept }; };
module.exports = { WINNER_PERCENT, MIN_FEE, MAX_FEE, NOT_AVAILABLE, isOpen, setOpen, winnerShare, recordFinished, totals };
