// Reports, bans, roles, rating edits and engine assist.
//
// Roles rank user < mod < admin < owner. You can only act on accounts
// ranked below you. Mods handle reports and bans; admins also edit ratings
// and appoint mods; the owner also appoints admins and grants engine assist.

import { HttpError } from './util.js';
import { ratingKey } from './seasons.js';
import { transaction } from './db.js';
import crypto from 'node:crypto';
import { getRating, getRatings } from './ratings.js';
import { rank, hashPassword, validateUsername } from './auth.js';
import { START_RATING } from './util.js';

export const REPORT_REASONS = {
  cheating: 'Cheating / engine use',
  abuse: 'Abusive chat or behaviour',
  sandbagging: 'Losing on purpose / rating manipulation',
  stalling: 'Stalling or leaving games',
  username: 'Offensive username',
  other: 'Something else',
};

export class Moderation {
  constructor(db, games, lobby, { onBanned = () => {}, onSignedOut = () => {} } = {}) {
    Object.assign(this, { db, games, lobby, onBanned, onSignedOut });
  }

  // ---------------------------------------------------------------- helpers

  userByName(name) {
    const row = this.db.prepare('SELECT id, username, bio, role, banned_at, ban_reason, assist, muted, created_at FROM users WHERE username = ?').get(String(name));
    if (!row) throw new HttpError(404, 'No player by that name.');
    return row;
  }

  require(actor, role) {
    if (!actor || rank(actor.role) < rank(role)) throw new HttpError(403, 'You do not have permission for that.');
  }

  outranks(actor, target) {
    if (rank(actor.role) <= rank(target.role)) throw new HttpError(403, `You cannot do that to a ${target.role}.`);
  }

  log(actor, action, target, details = {}) {
    this.db.prepare('INSERT INTO audit_log (actor_id, action, target_id, details, at) VALUES (?, ?, ?, ?, ?)')
      .run(actor?.id ?? null, action, target?.id ?? null, JSON.stringify(details), Date.now());
  }

  // ---------------------------------------------------------------- reports

  fileReport(user, { username, reason, details, gameId }) {
    if (!REPORT_REASONS[reason]) throw new HttpError(400, 'Pick a reason.');
    const target = this.userByName(username);
    if (target.id === user.id) throw new HttpError(400, 'You cannot report yourself.');
    const text = typeof details === 'string' ? details.replace(/[\u0000-\u0009\u000b-\u001f]/g, '').trim().slice(0, 1000) : '';
    let gid = null;
    if (gameId) {
      const g = this.db.prepare('SELECT id, white_id, black_id FROM games WHERE id = ?').get(String(gameId));
      if (g && (g.white_id === target.id || g.black_id === target.id)) gid = g.id;
    }
    const open = this.db.prepare("SELECT id FROM reports WHERE reporter_id = ? AND target_id = ? AND status = 'open'").get(user.id, target.id);
    if (open) throw new HttpError(409, 'You already have an open report about this player. The moderators will get to it.');
    const today = this.db.prepare('SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND created_at > ?').get(user.id, Date.now() - 86400000).n;
    if (today >= 10) throw new HttpError(429, 'You have sent a lot of reports today. Try again tomorrow.');
    this.db.prepare('INSERT INTO reports (reporter_id, target_id, game_id, reason, details, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(user.id, target.id, gid, reason, text, Date.now());
  }

  listReports(actor, status = 'open') {
    this.require(actor, 'mod');
    const rows = this.db.prepare(`
      SELECT r.*, t.username AS target, t.role AS target_role, t.banned_at AS target_banned,
             p.username AS reporter, m.username AS resolver,
             (SELECT COUNT(*) FROM reports x WHERE x.target_id = r.target_id AND x.status = 'open') AS open_against
      FROM reports r
      JOIN users t ON t.id = r.target_id
      JOIN users p ON p.id = r.reporter_id
      LEFT JOIN users m ON m.id = r.resolved_by
      WHERE r.status ${status === 'open' ? "= 'open'" : "!= 'open'"}
      ORDER BY ${status === 'open' ? 'r.created_at ASC' : 'r.resolved_at DESC'} LIMIT 200`).all();
    return rows.map((r) => ({
      id: r.id, target: r.target, targetRole: r.target_role, targetBanned: !!r.target_banned,
      reporter: r.reporter, reason: r.reason, reasonText: REPORT_REASONS[r.reason], details: r.details,
      gameId: r.game_id, status: r.status, resolution: r.resolution, resolver: r.resolver,
      createdAt: r.created_at, resolvedAt: r.resolved_at, openAgainst: r.open_against,
    }));
  }

  openReportCount(actor) {
    if (!actor || rank(actor.role) < rank('mod')) return 0;
    return this.db.prepare("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'").get().n;
  }

  resolveReport(actor, id, { action, note }) {
    this.require(actor, 'mod');
    const r = this.db.prepare('SELECT r.*, u.username AS target FROM reports r JOIN users u ON u.id = r.target_id WHERE r.id = ?').get(Number(id));
    if (!r) throw new HttpError(404, 'Report not found.');
    if (r.status !== 'open') throw new HttpError(409, 'This report is already closed.');
    const clean = typeof note === 'string' ? note.trim().slice(0, 500) : '';
    if (action === 'ban') {
      this.ban(actor, r.target, clean || REPORT_REASONS[r.reason]);
      return; // ban closes every open report about the player
    }
    if (action !== 'dismiss') throw new HttpError(400, 'Unknown action.');
    this.db.prepare("UPDATE reports SET status = 'dismissed', resolved_by = ?, resolution = ?, resolved_at = ? WHERE id = ?")
      .run(actor.id, clean || null, Date.now(), r.id);
    this.log(actor, 'dismiss report', { id: r.target_id }, { report: r.id, note: clean });
  }

  // ------------------------------------------------------------------ users

  searchUsers(actor, q) {
    this.require(actor, 'mod');
    const like = `%${String(q || '').replace(/[%_\\]/g, (c) => '\\' + c).slice(0, 30)}%`;
    return this.db.prepare(`
      SELECT u.username, u.role, u.banned_at, u.created_at,
        (SELECT COUNT(*) FROM reports r WHERE r.target_id = u.id AND r.status = 'open') AS open_reports
      FROM users u WHERE u.username LIKE ? ESCAPE '\\' ORDER BY u.banned_at IS NOT NULL, u.username LIMIT 50`).all(like)
      .map((u) => ({ username: u.username, role: u.role, banned: !!u.banned_at, createdAt: u.created_at, openReports: u.open_reports }));
  }

  userDetail(actor, name) {
    this.require(actor, 'mod');
    const u = this.userByName(name);
    const games = this.db.prepare(`
      SELECT * FROM games WHERE (white_id = ? OR black_id = ?) AND status != 'aborted' AND bot_id IS NULL
      ORDER BY created_at DESC LIMIT 15`).all(u.id, u.id).map((g) => this.games.summary(g, u.id));
    const reports = this.db.prepare(`
      SELECT r.id, r.reason, r.details, r.status, r.game_id, r.created_at, p.username AS reporter
      FROM reports r JOIN users p ON p.id = r.reporter_id WHERE r.target_id = ? ORDER BY r.created_at DESC LIMIT 30`).all(u.id)
      .map((r) => ({ id: r.id, reason: r.reason, reasonText: REPORT_REASONS[r.reason], details: r.details, status: r.status, gameId: r.game_id, createdAt: r.created_at, reporter: r.reporter }));
    const totals = this.db.prepare(`SELECT COUNT(*) AS n FROM games WHERE (white_id = ? OR black_id = ?) AND status = 'ended' AND bot_id IS NULL`).get(u.id, u.id).n;
    const above = rank(actor.role) > rank(u.role);
    const isSelf = actor.id === u.id;
    const isAdmin = rank(actor.role) >= rank('admin');
    const sessions = this.db.prepare('SELECT COUNT(*) AS n, MAX(created_at) AS last FROM sessions WHERE user_id = ? AND expires_at > ?')
      .get(u.id, Date.now());
    return {
      username: u.username,
      role: u.role,
      createdAt: u.created_at,
      banned: !!u.banned_at,
      bannedAt: u.banned_at,
      banReason: u.ban_reason,
      ratings: getRatings(this.db, u.id),
      gamesPlayed: totals,
      games,
      reports,
      bio: u.bio,
      muted: !!u.muted,
      sessions: sessions.n,
      lastLogin: sessions.last,
      // Engine assist is the owner's business; admins see it so they do not ban by mistake.
      assist: rank(actor.role) >= rank('admin') ? !!u.assist : undefined,
      can: {
        ban: above && !u.banned_at,
        unban: above && !!u.banned_at,
        rating: rank(actor.role) >= rank('admin') && (above || isSelf),
        role: rank(actor.role) >= rank('admin') && above,
        roles: actor.role === 'owner' ? ['user', 'mod', 'admin'] : rank(actor.role) >= rank('admin') ? ['user', 'mod'] : [],
        assist: actor.role === 'owner',
        mute: above,
        account: isAdmin && above, // rename, password reset, sign-out, bio, rating reset
        remove: actor.role === 'owner' && above,
      },
    };
  }

  // ------------------------------------------------------------------- bans

  // Bans the account, cancels every game it played and gives opponents back
  // the rating they lost (or takes back what they won) in those games.
  ban(actor, name, reason) {
    this.require(actor, 'mod');
    const target = this.userByName(name);
    this.outranks(actor, target);
    if (target.banned_at) throw new HttpError(409, 'That account is already banned.');
    const now = Date.now();
    const clean = String(reason || '').trim().slice(0, 500) || 'Breaking the rules';
    const refunds = [];
    transaction(this.db, () => {
      this.db.prepare('UPDATE users SET banned_at = ?, ban_reason = ? WHERE id = ?').run(now, clean, target.id);
      this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
      const rated = this.db.prepare(`
        SELECT id, white_id, black_id, COALESCE(rating_key, category) AS category, white_diff, black_diff FROM games
        WHERE (white_id = ? OR black_id = ?) AND status = 'ended' AND rated = 1`).all(target.id, target.id);
      for (const g of rated) {
        const oppId = g.white_id === target.id ? g.black_id : g.white_id;
        const diff = g.white_id === target.id ? g.black_diff : g.white_diff;
        if (oppId == null || diff == null || diff === 0) continue;
        const cur = getRating(this.db, oppId, g.category);
        const next = Math.max(100, cur.rating - diff);
        this.db.prepare('UPDATE ratings SET rating = ?, games = MAX(games - 1, 0) WHERE user_id = ? AND category = ?')
          .run(next, oppId, g.category);
        this.db.prepare('INSERT INTO rating_history (user_id, category, rating, game_id, at) VALUES (?, ?, ?, ?, ?)')
          .run(oppId, g.category, next, g.id, now);
        refunds.push({ game: g.id, user: oppId, category: g.category, change: next - cur.rating });
      }
      this.db.prepare(`UPDATE games SET status = 'cancelled', reason = 'player banned', ended_at = COALESCE(ended_at, ?)
        WHERE (white_id = ? OR black_id = ?) AND status IN ('active', 'ended')`).run(now, target.id, target.id);
      this.db.prepare("UPDATE reports SET status = 'banned', resolved_by = ?, resolution = ?, resolved_at = ? WHERE target_id = ? AND status = 'open'")
        .run(actor.id, clean, now, target.id);
      this.log(actor, 'ban', target, { reason: clean, gamesCancelled: rated.length, refunds: refunds.length });
    });
    this.games.cancelForBan(target.id);
    this.lobby.removeUser(target.id);
    this.onBanned(target.id);
    return { refunds: refunds.length };
  }

  unban(actor, name) {
    this.require(actor, 'mod');
    const target = this.userByName(name);
    this.outranks(actor, target);
    if (!target.banned_at) throw new HttpError(409, 'That account is not banned.');
    this.db.prepare('UPDATE users SET banned_at = NULL, ban_reason = NULL WHERE id = ?').run(target.id);
    this.log(actor, 'unban', target);
  }

  // ------------------------------------------------------- admin and owner

  setRating(actor, name, category, rating) {
    this.require(actor, 'admin');
    const target = this.userByName(name);
    if (target.id !== actor.id) this.outranks(actor, target);
    // 'alltime', or 'season' for the current season.
    if (category !== 'alltime' && category !== 'season') throw new HttpError(400, 'Unknown rating.');
    const label = category;
    category = ratingKey(this.db, category);
    const r = Number(rating);
    if (!Number.isInteger(r) || r < 100 || r > 3500) throw new HttpError(400, 'Ratings go from 100 to 3500.');
    const cur = getRating(this.db, target.id, category);
    const now = Date.now();
    transaction(this.db, () => {
      this.db.prepare(`INSERT INTO ratings (user_id, category, rating, games, peak) VALUES (?, ?, ?, 0, ?)
        ON CONFLICT(user_id, category) DO UPDATE SET rating = excluded.rating, peak = MAX(peak, excluded.rating)`)
        .run(target.id, category, r, Math.max(r, cur.peak));
      this.db.prepare('INSERT INTO rating_history (user_id, category, rating, game_id, at) VALUES (?, ?, ?, NULL, ?)')
        .run(target.id, category, r, now);
      this.db.prepare('UPDATE users SET placed = 1 WHERE id = ?').run(target.id); // staff chose it
      this.log(actor, 'set rating', target, { category: label, from: cur.rating, to: r });
    });
  }

  setRole(actor, name, role) {
    this.require(actor, 'admin');
    const target = this.userByName(name);
    this.outranks(actor, target);
    const allowed = actor.role === 'owner' ? ['user', 'mod', 'admin'] : ['user', 'mod'];
    if (!allowed.includes(role)) throw new HttpError(403, 'You cannot give that role.');
    if (target.banned_at && role !== 'user') throw new HttpError(409, 'Unban the account first.');
    this.db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, target.id);
    this.log(actor, 'set role', target, { from: target.role, to: role });
  }

  setAssist(actor, name, enabled) {
    if (actor?.role !== 'owner') throw new HttpError(403, 'Only the owner can do that.');
    const target = this.userByName(name);
    this.db.prepare('UPDATE users SET assist = ? WHERE id = ?').run(enabled ? 1 : 0, target.id);
    this.log(actor, 'assist', target, { enabled: !!enabled });
  }

  // ------------------------------------------------------ account controls

  setMuted(actor, name, muted) {
    this.require(actor, 'mod');
    const target = this.userByName(name);
    this.outranks(actor, target);
    this.db.prepare('UPDATE users SET muted = ? WHERE id = ?').run(muted ? 1 : 0, target.id);
    this.log(actor, muted ? 'mute' : 'unmute', target);
  }

  // Admins and up, on accounts ranked below them.
  accountTarget(actor, name) {
    this.require(actor, 'admin');
    const target = this.userByName(name);
    this.outranks(actor, target);
    return target;
  }

  signOutEverywhere(actor, name) {
    const target = this.accountTarget(actor, name);
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    this.lobby.removeUser(target.id);
    this.onSignedOut(target.id);
    this.log(actor, 'sign out', target);
  }

  // Sets a random temporary password and returns it once. The player is
  // signed out everywhere and should change it after logging in.
  resetPassword(actor, name) {
    const target = this.accountTarget(actor, name);
    // No look-alike characters (0/o, 1/l/i), so it can be read out or typed.
    const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
    const pick = () => Array.from({ length: 4 }, () => alphabet[crypto.randomInt(alphabet.length)]).join('');
    const temp = `${pick()}-${pick()}-${pick()}`;
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(temp), target.id);
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    this.onSignedOut(target.id);
    this.log(actor, 'reset password', target);
    return temp;
  }

  rename(actor, name, newName) {
    const target = this.accountTarget(actor, name);
    validateUsername(newName);
    const taken = this.db.prepare('SELECT id FROM users WHERE username = ?').get(newName);
    if (taken && taken.id !== target.id) throw new HttpError(409, 'That username is taken.');
    this.db.prepare('UPDATE users SET username = ? WHERE id = ?').run(newName, target.id);
    this.games.renameUser(target.id, newName);
    this.lobby.removeUser(target.id);
    this.log(actor, 'rename', target, { from: target.username, to: newName });
    return newName;
  }

  setBio(actor, name, bio) {
    const target = this.accountTarget(actor, name);
    const clean = typeof bio === 'string' ? bio.replace(/[\u0000-\u0009\u000b-\u001f]/g, '').slice(0, 300) : '';
    this.db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(clean, target.id);
    this.log(actor, 'edit bio', target);
  }

  // Back to a fresh start in every category, history included.
  resetRatings(actor, name) {
    const target = this.accountTarget(actor, name);
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM ratings WHERE user_id = ?').run(target.id);
      this.db.prepare('DELETE FROM rating_history WHERE user_id = ?').run(target.id);
      this.log(actor, 'reset ratings', target, { to: START_RATING });
    });
  }

  // Owner only. Cancels the player's games and refunds opponents first (as a
  // ban does), then removes the account. Their games stay, shown as "(deleted)".
  deleteAccount(actor, name, confirm) {
    if (actor?.role !== 'owner') throw new HttpError(403, 'Only the owner can do that.');
    const target = this.userByName(name);
    this.outranks(actor, target);
    if (confirm !== target.username) throw new HttpError(400, 'Type the username exactly to confirm.');
    if (!target.banned_at) this.ban(actor, target.username, 'Account deleted');
    this.log(actor, 'delete account', null, { username: target.username });
    this.db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
    this.games.userCache?.delete?.(target.id);
  }

  auditLog(actor) {
    this.require(actor, 'mod');
    const hide = actor.role === 'owner' ? '' : "WHERE a.action != 'assist'";
    return this.db.prepare(`
      SELECT a.action, a.details, a.at, x.username AS actor, t.username AS target
      FROM audit_log a LEFT JOIN users x ON x.id = a.actor_id LEFT JOIN users t ON t.id = a.target_id
      ${hide} ORDER BY a.id DESC LIMIT 200`).all()
      .map((r) => {
        const details = JSON.parse(r.details || '{}');
        return { action: r.action, details, at: r.at, actor: r.actor, target: r.target ?? details.username ?? null };
      });
  }
}
