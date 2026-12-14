import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      bio TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ratings (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      rating INTEGER NOT NULL,
      games INTEGER NOT NULL DEFAULT 0,
      peak INTEGER NOT NULL,
      PRIMARY KEY (user_id, category)
    );

    CREATE TABLE IF NOT EXISTS rating_history (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      rating INTEGER NOT NULL,
      game_id TEXT,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS rating_history_user ON rating_history(user_id, category, at);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY,
      white_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      black_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      bot_id TEXT,
      initial_ms INTEGER NOT NULL,
      increment_ms INTEGER NOT NULL,
      rated INTEGER NOT NULL,
      category TEXT NOT NULL,
      moves TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL,
      result TEXT NOT NULL DEFAULT '*',
      reason TEXT,
      white_ms INTEGER,
      black_ms INTEGER,
      last_move_at INTEGER,
      white_rating INTEGER,
      black_rating INTEGER,
      white_diff INTEGER,
      black_diff INTEGER,
      created_at INTEGER NOT NULL,
      ended_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS games_white ON games(white_id, created_at);
    CREATE INDEX IF NOT EXISTS games_black ON games(black_id, created_at);
    CREATE INDEX IF NOT EXISTS games_status ON games(status);

    CREATE TABLE IF NOT EXISTS chat (
      id INTEGER PRIMARY KEY,
      game_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      text TEXT NOT NULL,
      at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_game ON chat(game_id, id);

    CREATE TABLE IF NOT EXISTS reports (
      id INTEGER PRIMARY KEY,
      reporter_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      game_id TEXT,
      reason TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      resolved_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      resolution TEXT,
      created_at INTEGER NOT NULL,
      resolved_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS reports_status ON reports(status, created_at);
    CREATE INDEX IF NOT EXISTS reports_target ON reports(target_id);

    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY,
      actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      action TEXT NOT NULL,
      target_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      details TEXT NOT NULL DEFAULT '{}',
      at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS banners (
      id INTEGER PRIMARY KEY,
      text TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'info',
      link TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY,
      target_id INTEGER REFERENCES users(id) ON DELETE CASCADE, -- NULL: everyone
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      link TEXT,
      sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS notifications_target ON notifications(target_id, id);

    CREATE TABLE IF NOT EXISTS site_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS tournaments (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      initial_ms INTEGER NOT NULL,
      increment_ms INTEGER NOT NULL,
      rated INTEGER NOT NULL DEFAULT 1,
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'upcoming',
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS tournaments_status ON tournaments(status, starts_at);
    CREATE TABLE IF NOT EXISTS tournament_players (
      tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      score INTEGER NOT NULL DEFAULT 0,
      games INTEGER NOT NULL DEFAULT 0,
      wins INTEGER NOT NULL DEFAULT 0,
      draws INTEGER NOT NULL DEFAULT 0,
      losses INTEGER NOT NULL DEFAULT 0,
      streak INTEGER NOT NULL DEFAULT 0,
      sheet TEXT NOT NULL DEFAULT '',
      withdrawn INTEGER NOT NULL DEFAULT 0,
      joined_at INTEGER NOT NULL,
      PRIMARY KEY (tournament_id, user_id)
    );
  `);
  db.exec(`
    CREATE TABLE IF NOT EXISTS tournament_pairings (
      id INTEGER PRIMARY KEY,
      tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
      round INTEGER NOT NULL,
      white_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      black_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      game_id TEXT,
      result TEXT
    );
    CREATE INDEX IF NOT EXISTS tournament_pairings_t ON tournament_pairings(tournament_id, round);
    CREATE TABLE IF NOT EXISTS seasons (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cosmetic_grants (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      slot TEXT NOT NULL,
      item TEXT NOT NULL,
      granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (user_id, slot, item)
    );
  `);
  migrate(db);
  return db;
}

// Columns added after the first release.
function migrate(db) {
  const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
  const add = (name, def) => { if (!cols.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${def}`); };
  add('role', "TEXT NOT NULL DEFAULT 'user'");
  add('banned_at', 'INTEGER');
  add('ban_reason', 'TEXT');
  add('assist', 'INTEGER NOT NULL DEFAULT 0');
  add('muted', 'INTEGER NOT NULL DEFAULT 0');
  add('notif_seen', 'INTEGER NOT NULL DEFAULT 0');
  add('cosmetics', "TEXT NOT NULL DEFAULT '{}'");
  if (!cols.has('games_played')) {
    add('games_played', 'INTEGER NOT NULL DEFAULT 0');
    db.exec(`UPDATE users SET games_played = (SELECT COUNT(*) FROM games g
      WHERE (g.white_id = users.id OR g.black_id = users.id) AND g.status = 'ended')`);
  }
  const tcols = new Set(db.prepare('PRAGMA table_info(tournaments)').all().map((c) => c.name));
  const addT = (name, def) => { if (!tcols.has(name)) db.exec(`ALTER TABLE tournaments ADD COLUMN ${name} ${def}`); };
  addT('format', "TEXT NOT NULL DEFAULT 'arena'");
  addT('rounds', 'INTEGER NOT NULL DEFAULT 0');
  addT('current_round', 'INTEGER NOT NULL DEFAULT 0');
  addT('round_done_at', 'INTEGER');
  addT('winner_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  const gcols = new Set(db.prepare('PRAGMA table_info(games)').all().map((c) => c.name));
  if (!gcols.has('tournament_id')) db.exec('ALTER TABLE games ADD COLUMN tournament_id TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS games_tournament ON games(tournament_id)');
  if (!tcols.has('pool')) db.exec("ALTER TABLE tournaments ADD COLUMN pool TEXT NOT NULL DEFAULT 'season'");
  if (!gcols.has('rating_key')) {
    // Ratings used to be split by speed (bullet, blitz, rapid, computer).
    // Now there are two: all-time and seasonal. Each player's all-time
    // rating starts from the best rating they had earned, with all their
    // rated games counted, and old rated games count as all-time games.
    db.exec(`ALTER TABLE games ADD COLUMN rating_key TEXT;
      ALTER TABLE games ADD COLUMN pool TEXT;
      ALTER TABLE games ADD COLUMN dynamic INTEGER NOT NULL DEFAULT 0;
      UPDATE games SET rating_key = 'alltime', pool = 'alltime' WHERE rated = 1;`);
    const now = Date.now();
    const rows = db.prepare(`SELECT user_id, MAX(rating) AS rating, SUM(games) AS games, MAX(peak) AS peak FROM ratings
      WHERE category IN ('bullet', 'blitz', 'rapid', 'computer') AND games > 0 GROUP BY user_id`).all();
    const ins = db.prepare(`INSERT INTO ratings (user_id, category, rating, games, peak) VALUES (?, 'alltime', ?, ?, ?)
      ON CONFLICT(user_id, category) DO NOTHING`);
    const hist = db.prepare("INSERT INTO rating_history (user_id, category, rating, game_id, at) VALUES (?, 'alltime', ?, NULL, ?)");
    for (const r of rows) { ins.run(r.user_id, r.rating, r.games, Math.max(r.peak, r.rating)); hist.run(r.user_id, r.rating, now); }
  }
  if (!cols.has('placed')) {
    add('placed', 'INTEGER NOT NULL DEFAULT 0');
    // Players who already have rated games keep the rating they earned.
    db.exec('UPDATE users SET placed = 1 WHERE id IN (SELECT user_id FROM ratings WHERE games > 0)');
  }
}

// There is always exactly one owner: OWNER_USERNAME if given, otherwise the
// first account ever created. Called at startup and after each sign-up.
export function ensureOwner(db, ownerName = null) {
  if (ownerName) {
    const row = db.prepare('SELECT id, role FROM users WHERE username = ?').get(ownerName);
    if (row && row.role !== 'owner') {
      db.prepare("UPDATE users SET role = 'admin' WHERE role = 'owner'").run();
      db.prepare("UPDATE users SET role = 'owner', banned_at = NULL WHERE id = ?").run(row.id);
    }
    if (row) return;
  }
  if (db.prepare("SELECT 1 FROM users WHERE role = 'owner'").get()) return;
  const first = db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get();
  if (first) db.prepare("UPDATE users SET role = 'owner' WHERE id = ?").run(first.id);
}

export function transaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
