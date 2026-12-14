import { START_RATING } from './util.js';
import { currentSeason, seasonKey } from './seasons.js';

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

// Ratings are kept under a key: 'alltime', or 'season:<id>' for a season.
// A season's rating starts as a soft reset of the all-time one, halfway back
// towards the starting rating, so strong players still start high.
export function getRating(db, userId, key) {
  const row = db.prepare('SELECT rating, games, peak FROM ratings WHERE user_id = ? AND category = ?').get(userId, key);
  if (row) return { rating: row.rating, games: row.games, peak: row.peak };
  let start = START_RATING;
  if (key.startsWith('season:')) start = Math.round(START_RATING + (getRating(db, userId, 'alltime').rating - START_RATING) / 2);
  return { rating: start, games: 0, peak: start };
}

// { alltime, season } for the current season.
export function getRatings(db, userId, now = Date.now()) {
  const alltime = getRating(db, userId, 'alltime');
  const out = { alltime, season: getRating(db, userId, seasonKey(currentSeason(db, now).id)) };
  // Pages still running code from before ratings were merged look for these
  // names: give them the all-time rating so they keep working until reloaded.
  for (const old of ['bullet', 'blitz', 'rapid', 'computer']) out[old] = alltime;
  return out;
}

export function setRating(db, userId, category, rating, gameId, at) {
  const cur = getRating(db, userId, category);
  // A player's first game of a season: record where the season started them.
  if (category.startsWith('season:') && !db.prepare('SELECT 1 FROM ratings WHERE user_id = ? AND category = ?').get(userId, category)) {
    db.prepare('INSERT INTO rating_history (user_id, category, rating, game_id, at) VALUES (?, ?, ?, NULL, ?)').run(userId, category, cur.rating, at - 1);
  }
  db.prepare(`
    INSERT INTO ratings (user_id, category, rating, games, peak) VALUES (?, ?, ?, 1, ?)
    ON CONFLICT(user_id, category) DO UPDATE SET rating = excluded.rating, games = games + 1, peak = MAX(peak, excluded.rating)
  `).run(userId, category, rating, Math.max(rating, cur.peak));
  db.prepare('INSERT INTO rating_history (user_id, category, rating, game_id, at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, category, rating, gameId, at);
}
