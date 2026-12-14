// Seeks (quick pairing) and challenge links.

import { HttpError, randomId, parseTimeControl, categoryFor } from './util.js';
import { getRating } from './ratings.js';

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
      id: s.id, username: s.username, look: this.games.looks?.of(s.userId) ?? null, rating: s.rating, tc: s.tc, rated: s.rated, category: s.category, createdAt: s.createdAt,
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

  startGame(a, b, tcInfo, rated, colorForA = 'random') {
    let whiteFirst = colorForA === 'white' ? true : colorForA === 'black' ? false : Math.random() < 0.5;
    const g = this.games.create({
      whiteId: whiteFirst ? a : b,
      blackId: whiteFirst ? b : a,
      initialMs: tcInfo.initialMs,
      incrementMs: tcInfo.incrementMs,
      rated,
    });
    this.cancelSeek(a, false);
    this.cancelSeek(b, false);
    this.broadcastSeeks();
    this.notifyUser(a, 'paired', { gameId: g.id });
    this.notifyUser(b, 'paired', { gameId: g.id });
    return g;
  }

  createSeek(user, tc, rated) {
    const tcInfo = parseTimeControl(tc);
    if (!tcInfo) throw new HttpError(400, 'Unknown time control');
    this.ensureFree(user);
    rated = !!rated;
    this.cancelSeek(user.id, false);
    const category = categoryFor(tcInfo.initialMs, tcInfo.incrementMs);
    const rating = getRating(this.db, user.id, category).rating;
    let best = null;
    for (const s of this.seeks.values()) {
      if (s.tc !== tc || s.rated !== rated || s.userId === user.id) continue;
      if (rated && Math.abs(s.rating - rating) > RATING_WINDOW) continue;
      if (!best || Math.abs(s.rating - rating) < Math.abs(best.rating - rating)) best = s;
    }
    if (best) {
      const g = this.startGame(user.id, best.userId, tcInfo, rated);
      return { gameId: g.id };
    }
    const seek = {
      id: randomId(10), userId: user.id, username: user.username, rating, tc, rated, category,
      ...tcInfo, createdAt: Date.now(),
    };
    this.seeks.set(seek.id, seek);
    this.broadcastSeeks();
    return { seekId: seek.id };
  }

  acceptSeek(user, id) {
    const s = this.seeks.get(id);
    if (!s) throw new HttpError(404, 'That seek is gone.');
    if (s.userId === user.id) throw new HttpError(400, 'That is your own seek.');
    this.ensureFree(user);
    const g = this.startGame(user.id, s.userId, s, s.rated);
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

  createChallenge(user, { tc, rated, color }) {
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
    const c = {
      code, userId: user.id, username: user.username, rating: getRating(this.db, user.id, category).rating,
      tc, rated: !!rated, color, category, ...tcInfo, createdAt: Date.now(), gameId: null,
    };
    this.challenges.set(code, c);
    return this.challengeView(c);
  }

  challengeView(c) {
    return {
      code: c.code, username: c.username, rating: c.rating, tc: c.tc, rated: c.rated, color: c.color,
      category: c.category, createdAt: c.createdAt, gameId: c.gameId,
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
    const g = this.startGame(c.userId, user.id, c, c.rated, c.color);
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
