// What a player's name looks like everywhere: their chosen cosmetics (only
// the ones they have unlocked or been given), a staff tag for mods, admins
// and the owner, a rating tag, and a trophy count for tournament wins.

import { COSMETICS, SLOTS, DEFAULT_LOOK, findItem, isUnlocked, effectiveLook, levelFor, ratingTagFor, RATED_GAMES_FOR_TAG } from '../shared/cosmetics.js';
import { HttpError } from './util.js';
import { currentSeason, seasonKey } from './seasons.js';

function parse(json) {
  try { const v = JSON.parse(json || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

export class Looks {
  constructor(db) {
    this.db = db;
    this.userStmt = db.prepare('SELECT role, cosmetics, games_played FROM users WHERE id = ?');
    this.grantStmt = db.prepare('SELECT slot, item FROM cosmetic_grants WHERE user_id = ?');
    this.bestStmt = db.prepare(`SELECT MAX(rating) AS r FROM ratings WHERE user_id = ? AND (category = 'alltime' OR category = ?) AND games >= ${RATED_GAMES_FOR_TAG}`);
    this.winsStmt = db.prepare("SELECT COUNT(*) AS n FROM tournaments WHERE winner_id = ? AND status = 'finished'");
  }

  who(userId, row = this.userStmt.get(userId)) {
    const grants = new Set(this.grantStmt.all(userId).map((g) => `${g.slot}:${g.item}`));
    return { games: row.games_played, role: row.role, grants };
  }

  // Compact: only the slots that differ from the default, plus tags.
  of(userId) {
    if (userId == null) return null;
    const row = this.userStmt.get(userId);
    if (!row) return null;
    const prefs = parse(row.cosmetics);
    const look = effectiveLook(prefs, this.who(userId, row));
    const out = {};
    for (const s of SLOTS) if (look[s] !== DEFAULT_LOOK[s]) out[s] = look[s];
    if (row.role && row.role !== 'user') out.role = row.role;
    if (!prefs.hideRatingTag) {
      const best = this.bestStmt.get(userId, seasonKey(currentSeason(this.db).id)).r;
      const tag = best != null ? ratingTagFor(best) : null;
      if (tag) out.rank = tag.id;
    }
    const wins = this.winsStmt.get(userId).n;
    if (wins) out.wins = wins;
    return out;
  }

  // Everything the customise page needs. The owner collection and the
  // special prizes are only listed once the player has them.
  mine(userId) {
    const row = this.userStmt.get(userId);
    const who = this.who(userId, row);
    const prefs = parse(row.cosmetics);
    const chosen = effectiveLook(prefs, who);
    const slots = SLOTS.map((slot) => ({
      slot,
      label: COSMETICS[slot].label,
      items: COSMETICS[slot].items
        .filter((i) => (!i.owner && !i.special) || isUnlocked(i, who, slot))
        .map((i) => ({
          id: i.id, name: i.name, glyph: i.glyph, games: i.games ?? null,
          kind: i.owner ? 'owner' : i.special ? 'special' : 'level',
          granted: who.grants.has(`${slot}:${i.id}`),
          unlocked: isUnlocked(i, who, slot),
        })),
    }));
    const best = this.bestStmt.get(userId, seasonKey(currentSeason(this.db).id)).r;
    return {
      games: row.games_played, role: row.role, ...levelFor(row.games_played), chosen, slots,
      hideRatingTag: !!prefs.hideRatingTag,
      ratingTag: best != null ? ratingTagFor(best)?.id ?? null : null,
      wins: this.winsStmt.get(userId).n,
    };
  }

  set(userId, choice) {
    if (!choice || typeof choice !== 'object') throw new HttpError(400, 'Bad choice');
    const row = this.userStmt.get(userId);
    const who = this.who(userId, row);
    const next = { ...parse(row.cosmetics) };
    for (const [slot, id] of Object.entries(choice)) {
      if (slot === 'hideRatingTag') { next.hideRatingTag = !!id; continue; }
      if (!SLOTS.includes(slot)) throw new HttpError(400, 'Unknown option');
      const item = findItem(slot, id);
      if (!item) throw new HttpError(400, 'Unknown option');
      if (!isUnlocked(item, who, slot)) {
        throw new HttpError(403, item.owner || item.special ? 'You do not have that one.' : `Finish ${item.games} games to unlock ${item.name}.`);
      }
      next[slot] = id;
    }
    this.db.prepare('UPDATE users SET cosmetics = ? WHERE id = ?').run(JSON.stringify(next), userId);
    return this.mine(userId);
  }

  // ------------------------------------------------------------- grants

  grants(userId) {
    return this.db.prepare(`SELECT g.slot, g.item, g.at, u.username AS by FROM cosmetic_grants g
      LEFT JOIN users u ON u.id = g.granted_by WHERE g.user_id = ? ORDER BY g.at DESC`).all(userId)
      .map((g) => ({ slot: g.slot, item: g.item, name: findItem(g.slot, g.item)?.name ?? g.item, at: g.at, by: g.by }));
  }

  grant(actorId, userId, slot, id) {
    const item = findItem(slot, id);
    if (!item) throw new HttpError(400, 'Unknown cosmetic.');
    this.db.prepare(`INSERT INTO cosmetic_grants (user_id, slot, item, granted_by, at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(user_id, slot, item) DO NOTHING`).run(userId, slot, id, actorId, Date.now());
    return item;
  }

  revoke(userId, slot, id) {
    const r = this.db.prepare('DELETE FROM cosmetic_grants WHERE user_id = ? AND slot = ? AND item = ?').run(userId, slot, id);
    if (!r.changes) throw new HttpError(404, 'They do not have that one.');
    return findItem(slot, id);
  }
}
