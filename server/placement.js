// Placement: a new player's first rated game sets their starting rating.
//
// After the game, the engine checks every move they made (in a worker
// thread) and turns their accuracy into a rating estimate. That estimate
// becomes their rating in every category they have not yet played more
// than this one game in. Later games move it as usual.

import { Worker } from 'node:worker_threads';
import { currentSeason, seasonKey } from './seasons.js';
import { getRating } from './ratings.js';

const MIN_MOVES = 10;        // their own moves; shorter games say too little
const FLOOR = 400, CEILING = 2200; // one game is not proof of master strength

// Accuracy (0-100) to rating, by linear interpolation between these points.
// Rough calibration: casual beginners land in the 50s and 60s, club players
// in the 80s, strong players in the 90s.
const SCALE = [[40, 400], [55, 700], [65, 950], [72, 1150], [78, 1350], [84, 1600], [89, 1850], [93, 2050], [96, 2200]];

export function ratingFromAccuracy(acc) {
  if (acc <= SCALE[0][0]) return SCALE[0][1];
  for (let i = 1; i < SCALE.length; i++) {
    const [a1, r1] = SCALE[i];
    if (acc <= a1) {
      const [a0, r0] = SCALE[i - 1];
      return r0 + ((acc - a0) / (a1 - a0)) * (r1 - r0);
    }
  }
  return SCALE[SCALE.length - 1][1];
}

// A small nudge for the result: one game's outcome says something too.
export function placementRating(accuracy, score) {
  const r = ratingFromAccuracy(accuracy) + (score - 0.5) * 100;
  return Math.round(Math.max(FLOOR, Math.min(CEILING, r)) / 10) * 10;
}

export class Placement {
  constructor(db, { onPlaced = () => {}, timeMs = 150, log = () => {} } = {}) {
    Object.assign(this, { db, onPlaced, timeMs, log });
    this.worker = null;
    this.jobs = new Map();
    this.seq = 0;
    this.pending = new Set(); // user ids being placed
  }

  _worker() {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL('./placement-worker.js', import.meta.url));
    this.worker.unref();
    this.worker.on('message', (m) => {
      const job = this.jobs.get(m.id);
      if (!job) return;
      this.jobs.delete(m.id);
      if (m.ok) job.resolve(m); else job.reject(new Error(m.error));
    });
    this.worker.on('error', (e) => {
      this.log('error', e);
      for (const j of this.jobs.values()) j.reject(e);
      this.jobs.clear();
      this.worker = null;
    });
    return this.worker;
  }

  measure(moves, color) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.jobs.set(id, { resolve, reject });
      this._worker().postMessage({ id, moves, color, timeMs: this.timeMs });
    });
  }

  // Called after every rated game. Does nothing for players already placed.
  // Returns a promise (for tests); callers need not wait for it.
  async consider(userId, { gameId, moves, color, score }) {
    const u = this.db.prepare('SELECT placed, banned_at FROM users WHERE id = ?').get(userId);
    if (!u || u.placed || u.banned_at || this.pending.has(userId)) return null;
    const own = moves.filter((_, i) => (i % 2 === 0 ? 'w' : 'b') === color).length;
    if (own < MIN_MOVES) {
      // Try again after their next game, but not forever: after five rated
      // games the normal rating system has had its say.
      const played = this.db.prepare('SELECT COALESCE(SUM(games), 0) AS n FROM ratings WHERE user_id = ?').get(userId).n;
      if (played >= 5) this.db.prepare('UPDATE users SET placed = 1 WHERE id = ?').run(userId);
      return null;
    }
    this.pending.add(userId);
    try {
      const m = await this.measure(moves, color);
      const rating = placementRating(m.accuracy, score);
      const still = this.db.prepare('SELECT placed FROM users WHERE id = ?').get(userId);
      if (!still || still.placed) return null;
      const now = Date.now();
      // Both ratings: all-time and the current season.
      for (const c of ['alltime', seasonKey(currentSeason(this.db, now).id)]) {
        const cur = getRating(this.db, userId, c);
        if (cur.games > 1) continue; // already settled by real games
        this.db.prepare(`INSERT INTO ratings (user_id, category, rating, games, peak) VALUES (?, ?, ?, 0, ?)
          ON CONFLICT(user_id, category) DO UPDATE SET rating = excluded.rating, peak = excluded.peak`)
          .run(userId, c, rating, rating);
        this.db.prepare('INSERT INTO rating_history (user_id, category, rating, game_id, at) VALUES (?, ?, ?, ?, ?)')
          .run(userId, c, rating, gameId, now);
      }
      this.db.prepare('UPDATE users SET placed = 1 WHERE id = ?').run(userId);
      const result = { rating, accuracy: Math.round(m.accuracy * 10) / 10, gameId };
      this.onPlaced(userId, result);
      return result;
    } catch (e) {
      this.log('error', e);
      return null;
    } finally {
      this.pending.delete(userId);
    }
  }

  close() { this.worker?.terminate(); this.worker = null; }
}
