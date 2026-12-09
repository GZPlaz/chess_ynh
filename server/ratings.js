import { CATEGORIES, START_RATING } from './util.js';

export function expectedScore(ra, rb) {
  return 1 / (1 + 10 ** ((rb - ra) / 400));
}

export function kFactor(rating, games) {
  if (games < 30) return 40;
  if (rating >= 2400) return 10;
  return 20;
}

// score: 1 win, 0.5 draw, 0 loss for player A
export function eloChange(ra, gamesA, rb, score) {
  return Math.round(kFactor(ra, gamesA) * (score - expectedScore(ra, rb)));
}

export function getRating(db, userId, category) {
  const row = db.prepare('SELECT rating, games, peak FROM ratings WHERE user_id = ? AND category = ?').get(userId, category);
  return row ? { rating: row.rating, games: row.games, peak: row.peak } : { rating: START_RATING, games: 0, peak: START_RATING };
}

export function getRatings(db, userId) {
  const out = {};
  for (const c of CATEGORIES) out[c] = getRating(db, userId, c);
  return out;
}

export function setRating(db, userId, category, rating, gameId, at) {
  const cur = getRating(db, userId, category);
  db.prepare(`
    INSERT INTO ratings (user_id, category, rating, games, peak) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(user_id, category) DO UPDATE SET rating = excluded.rating, games = games + 1, peak = MAX(peak, excluded.rating)
  `).run(userId, category, rating, Math.max(rating, cur.peak));
  db.prepare('INSERT INTO rating_history (user_id, category, rating, game_id, at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, category, rating, gameId, at);
}
