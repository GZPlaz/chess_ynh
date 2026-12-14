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
