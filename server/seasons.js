// Seasons: every player has one all-time rating and one rating for the
// current season. Seasons follow the calendar quarters (January, April, July,
// October, in UTC); the owner can rename the current one, move its end date
// or end it early, and the next one then starts at once.

import { HttpError } from './util.js';

const DAY = 86400000;
const MIN_SEASON_MS = 30 * DAY; // a season started early runs at least this long
const QUARTER_NAMES = ['Winter', 'Spring', 'Summer', 'Autumn'];

export const POOLS = ['alltime', 'season'];
export const POOL_NAMES = { alltime: 'All-time', season: 'Seasonal' };

function quarterStart(t) {
  const d = new Date(t);
  return Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3, 1);
}
function nextQuarter(t) {
  const d = new Date(quarterStart(t));
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 3, 1);
}
function quarterName(t) {
  const d = new Date(t);
  return `${QUARTER_NAMES[Math.floor(d.getUTCMonth() / 3)]} ${d.getUTCFullYear()}`;
}

function view(row) {
  return row && { id: row.id, name: row.name, startsAt: row.starts_at, endsAt: row.ends_at };
}

// The season running at `now`, created when none is.
export function currentSeason(db, now = Date.now()) {
  const row = db.prepare('SELECT * FROM seasons WHERE starts_at <= ? AND ends_at > ? ORDER BY id DESC LIMIT 1').get(now, now);
  if (row) return view(row);
  const prev = db.prepare('SELECT * FROM seasons ORDER BY id DESC LIMIT 1').get();
  const start = Math.min(now, Math.max(quarterStart(now), prev ? prev.ends_at : 0));
  let end = nextQuarter(now);
  if (end - start < MIN_SEASON_MS) end = nextQuarter(end);
  let name = quarterName(start + (end - start) / 2);
  const base = name;
  for (let n = 2; db.prepare('SELECT 1 FROM seasons WHERE name = ?').get(name); n++) name = `${base} (${n})`;
  const id = Number(db.prepare('INSERT INTO seasons (name, starts_at, ends_at, created_at) VALUES (?, ?, ?, ?)')
    .run(name, start, end, now).lastInsertRowid);
  return view(db.prepare('SELECT * FROM seasons WHERE id = ?').get(id));
}

export function seasonKey(id) { return `season:${id}`; }

// The ratings key a game in this pool counts for.
export function ratingKey(db, pool, now = Date.now()) {
  return pool === 'season' ? seasonKey(currentSeason(db, now).id) : 'alltime';
}

export function listSeasons(db, now = Date.now()) {
  currentSeason(db, now);
  return db.prepare('SELECT * FROM seasons WHERE starts_at <= ? ORDER BY id DESC').all(now).map(view);
}

export function getSeason(db, id) {
  return view(db.prepare('SELECT * FROM seasons WHERE id = ?').get(id));
}

// Who a rated game between two players counts for. Each player asks for
// 'alltime', 'season' or 'any'. When they ask for different pools the game is
// "dynamic": it goes to the pool where their ratings are closest, so neither
// player is badly mismatched (a tie goes to the season).
export function resolvePool(a, b) {
  if (a.pool === b.pool && a.pool !== 'any') return { pool: a.pool, dynamic: false };
  if (a.pool === 'any' && b.pool !== 'any') return { pool: b.pool, dynamic: false };
  if (b.pool === 'any' && a.pool !== 'any') return { pool: a.pool, dynamic: false };
  const gap = (p) => Math.abs(a.ratings[p] - b.ratings[p]);
  return { pool: gap('alltime') < gap('season') ? 'alltime' : 'season', dynamic: true };
}

export function normalizePool(p, fallback = 'season') {
  return p === 'alltime' || p === 'season' || p === 'any' ? p : fallback;
}

// ---------------------------------------------------------- owner controls

export class Seasons {
  constructor(db, mod, { now = () => Date.now(), onChange = () => {} } = {}) {
    this.db = db; this.mod = mod; this.now = now; this.onChange = onChange;
    this.lastId = currentSeason(db, now()).id;
  }

  current() { return currentSeason(this.db, this.now()); }
  list() { return listSeasons(this.db, this.now()); }

  // Called by the sweep: notices when a season rolled over on its own.
  tick() {
    const s = this.current();
    if (s.id !== this.lastId) { this.lastId = s.id; this.onChange(s); }
    return s;
  }

  rename(actor, name) {
    this.mod.require(actor, 'owner');
    name = String(name ?? '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 40) throw new HttpError(400, 'Give the season a name of up to 40 characters.');
    const s = this.current();
    this.db.prepare('UPDATE seasons SET name = ? WHERE id = ?').run(name, s.id);
    this.mod.log(actor, 'season-rename', null, { from: s.name, to: name });
    return this.current();
  }

  setEnd(actor, endsAt) {
    this.mod.require(actor, 'owner');
    const now = this.now();
    if (!Number.isFinite(endsAt) || endsAt < now + 3600000 || endsAt > now + 366 * DAY) {
      throw new HttpError(400, 'Pick an end at least an hour from now and within a year.');
    }
    const s = this.current();
    this.db.prepare('UPDATE seasons SET ends_at = ? WHERE id = ?').run(Math.round(endsAt), s.id);
    this.mod.log(actor, 'season-end-date', null, { name: s.name, endsAt: Math.round(endsAt) });
    return this.current();
  }

  endNow(actor) {
    this.mod.require(actor, 'owner');
    const now = this.now();
    const s = this.current();
    this.db.prepare('UPDATE seasons SET ends_at = ? WHERE id = ?').run(now, s.id);
    const next = this.tick();
    this.mod.log(actor, 'season-end', null, { name: s.name, next: next.name });
    return next;
  }
}
