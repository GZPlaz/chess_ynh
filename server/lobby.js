// Seeks (quick pairing) and challenge links.
//
// Each rated seek or challenge names the rating it is for: 'alltime',
// 'season' or 'any'. Two players who asked for different ratings can still
// be paired: the game becomes a "dynamic" game and counts for the rating
// where the two players are closest (see resolvePool).

import { HttpError, randomId, parseTimeControl, categoryFor } from './util.js';
import { getRatings } from './ratings.js';
import { resolvePool, normalizePool } from './seasons.js';

const CHALLENGE_TTL = 60 * 60000;
const RATING_WINDOW = 500;

export class Lobby {
  constructor(db, games, { notifyUser, broadcastSeeks, maintenance = () => null }) {
    this.db = db;
    this.maintenance = maintenance; // returns a message while new games are paused
    this.games = games;
    this.notifyUser = notifyUser;
    this.broadcastSeeks = broadcastSeeks;
    this.seeks = new Map(); // id -> seek
    this.challenges = new Map(); // code -> challenge
  }

  publicSeeks() {
    return [...this.seeks.values()].map((s) => ({
      id: s.id, username: s.username, look: this.games.looks?.of(s.userId) ?? null, rating: s.rating, tc: s.tc, rated: s.rated,
      category: s.category, pool: s.rated ? s.pool : null, createdAt: s.createdAt,
    }));
  }

  seekOf(userId) {
    for (const s of this.seeks.values()) if (s.userId === userId) return s;
    return null;
  }

  ensureOpen() {
    const m = this.maintenance();
    if (m) throw new HttpError(503, `New games are paused: ${m}`);
  }

  ensureFree(user) {
    this.ensureOpen();
    const g = this.games.activeGameFor(user.id);
    if (g) throw new HttpError(409, 'You already have a game in progress.', { gameId: g.id });
  }

  // The rating a player shows on a seek or challenge: the one they asked for
  // (the seasonal one for 'any').
  shownRating(ratings, pool) { return pool === 'alltime' ? ratings.alltime : ratings.season; }

  // Smallest rating gap between two players over the pools they could meet in.
  gap(a, b) {
    const { pool } = resolvePool(a, b);
    return Math.abs(a.ratings[pool] - b.ratings[pool]);
  }

  startGame(a, b, tcInfo, rated, colorForA = 'random', { pool = 'season', dynamic = false } = {}) {
    let whiteFirst = colorForA === 'white' ? true : colorForA === 'black' ? false : Math.random() < 0.5;
    const g = this.games.create({
      whiteId: whiteFirst ? a : b,
      blackId: whiteFirst ? b : a,
      initialMs: tcInfo.initialMs,
      incrementMs: tcInfo.incrementMs,
      rated,
      pool,
      dynamic,
    });
    this.cancelSeek(a, false);
    this.cancelSeek(b, false);
    this.broadcastSeeks();
    this.notifyUser(a, 'paired', { gameId: g.id });
    this.notifyUser(b, 'paired', { gameId: g.id });
    return g;
  }

  createSeek(user, tc, rated, pool = 'any') {
    const tcInfo = parseTimeControl(tc);
    if (!tcInfo) throw new HttpError(400, 'Unknown time control');
    this.ensureFree(user);
    rated = !!rated;
    pool = normalizePool(pool, 'any');
    this.cancelSeek(user.id, false);
    const category = categoryFor(tcInfo.initialMs, tcInfo.incrementMs);
    const r = getRatings(this.db, user.id);
    const me = { pool, ratings: { alltime: r.alltime.rating, season: r.season.rating } };
    let best = null, bestGap = Infinity;
    for (const s of this.seeks.values()) {
      if (s.tc !== tc || s.rated !== rated || s.userId === user.id) continue;
      const gap = rated ? this.gap(me, s) : 0;
      if (rated && gap > RATING_WINDOW) continue;
      if (!best || gap < bestGap) { best = s; bestGap = gap; }
    }
    if (best) {
      const g = this.startGame(user.id, best.userId, tcInfo, rated, 'random', resolvePool(me, best));
      return { gameId: g.id };
    }
    const seek = {
      id: randomId(10), userId: user.id, username: user.username, rating: this.shownRating(me.ratings, pool), tc, rated, category,
      pool, ratings: me.ratings, ...tcInfo, createdAt: Date.now(),
    };
    this.seeks.set(seek.id, seek);
    this.broadcastSeeks();
    return { seekId: seek.id };
  }

  // Clicking someone's seek: you take the game on their terms.
  acceptSeek(user, id) {
    const s = this.seeks.get(id);
    if (!s) throw new HttpError(404, 'That seek is gone.');
    if (s.userId === user.id) throw new HttpError(400, 'That is your own seek.');
    this.ensureFree(user);
    const r = getRatings(this.db, user.id);
    const me = { pool: 'any', ratings: { alltime: r.alltime.rating, season: r.season.rating } };
    const g = this.startGame(user.id, s.userId, s, s.rated, 'random', resolvePool(me, s));
    return { gameId: g.id };
  }

  // Maintenance: drop every open seek and challenge link.
  clearAll() {
    this.seeks.clear();
    this.challenges.clear();
    this.broadcastSeeks();
  }

  cancelSeek(userId, broadcast = true) {
    let changed = false;
    for (const [id, s] of this.seeks) if (s.userId === userId) { this.seeks.delete(id); changed = true; }
    if (changed && broadcast) this.broadcastSeeks();
    return changed;
  }

  // ------------------------------------------------------------ challenges

  createChallenge(user, { tc, rated, color, pool }) {
    const tcInfo = parseTimeControl(tc);
    if (!tcInfo) throw new HttpError(400, 'Unknown time control');
    if (!['white', 'black', 'random'].includes(color)) color = 'random';
    this.ensureOpen();
    this.purge();
    let mine = 0;
    for (const c of this.challenges.values()) if (c.userId === user.id) mine++;
    if (mine >= 5) throw new HttpError(429, 'You have too many open challenges.');
    const code = randomId(10);
    const category = categoryFor(tcInfo.initialMs, tcInfo.incrementMs);
    pool = normalizePool(pool, 'any');
    const r = getRatings(this.db, user.id);
    const ratings = { alltime: r.alltime.rating, season: r.season.rating };
    const c = {
      code, userId: user.id, username: user.username, rating: this.shownRating(ratings, pool), ratings, pool,
      tc, rated: !!rated, color, category, ...tcInfo, createdAt: Date.now(), gameId: null,
    };
    this.challenges.set(code, c);
    return this.challengeView(c);
  }

  challengeView(c) {
    return {
      code: c.code, username: c.username, rating: c.rating, tc: c.tc, rated: c.rated, color: c.color,
      category: c.category, pool: c.rated ? c.pool : null, createdAt: c.createdAt, gameId: c.gameId,
    };
  }

  getChallenge(code) {
    this.purge();
    const c = this.challenges.get(code);
    if (!c) throw new HttpError(404, 'This challenge has expired or was cancelled.');
    return c;
  }

  acceptChallenge(user, code) {
    const c = this.getChallenge(code);
    if (c.gameId) throw new HttpError(409, 'Someone already accepted this challenge.', { gameId: c.gameId });
    if (c.userId === user.id) throw new HttpError(400, 'You cannot accept your own challenge. Send the link to a friend.');
    this.ensureFree(user);
    // The friend takes the challenge's pool; for 'any', the closer rating.
    const r = getRatings(this.db, user.id);
    const them = { pool: 'any', ratings: { alltime: r.alltime.rating, season: r.season.rating } };
    const g = this.startGame(c.userId, user.id, c, c.rated, c.color, resolvePool(c, them));
    c.gameId = g.id;
    return { gameId: g.id };
  }

  cancelChallenge(user, code) {
    const c = this.challenges.get(code);
    if (c && c.userId === user.id) this.challenges.delete(code);
  }

  removeUser(userId) {
    this.cancelSeek(userId);
    for (const [k, c] of this.challenges) if (c.userId === userId) this.challenges.delete(k);
  }

  purge() {
    const now = Date.now();
    for (const [k, c] of this.challenges) if (now - c.createdAt > CHALLENGE_TTL) this.challenges.delete(k);
  }
}
