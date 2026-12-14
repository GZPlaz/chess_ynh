// What a player's name looks like everywhere: their chosen cosmetics (only
// the unlocked ones) and a staff tag for mods, admins and the owner.

import { COSMETICS, SLOTS, DEFAULT_LOOK, findItem, isUnlocked, effectiveLook, levelFor } from '../shared/cosmetics.js';
import { HttpError } from './util.js';

function parse(json) {
  try { const v = JSON.parse(json || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

// Compact: only the slots that differ from the default, plus the role if staff.
function compact(row) {
  if (!row) return null;
  const look = effectiveLook(parse(row.cosmetics), { games: row.games_played, role: row.role });
  const out = {};
  for (const s of SLOTS) if (look[s] !== DEFAULT_LOOK[s]) out[s] = look[s];
  if (row.role && row.role !== 'user') out.role = row.role;
  return out;
}

export class Looks {
  constructor(db) {
    this.db = db;
    this.stmt = db.prepare('SELECT role, cosmetics, games_played FROM users WHERE id = ?');
  }

  of(userId) {
    if (userId == null) return null;
    return compact(this.stmt.get(userId));
  }

  // Everything the customise page needs.
  mine(userId) {
    const row = this.db.prepare('SELECT role, cosmetics, games_played FROM users WHERE id = ?').get(userId);
    const who = { games: row.games_played, role: row.role };
    const chosen = effectiveLook(parse(row.cosmetics), who);
    const slots = SLOTS.map((slot) => ({
      slot,
      label: COSMETICS[slot].label,
      items: COSMETICS[slot].items.map((i) => ({
        id: i.id, name: i.name, glyph: i.glyph, owner: !!i.owner, games: i.games ?? null,
        unlocked: isUnlocked(i, who),
      })),
    }));
    return { games: row.games_played, role: row.role, ...levelFor(row.games_played), chosen, slots };
  }

  set(userId, choice) {
    if (!choice || typeof choice !== 'object') throw new HttpError(400, 'Bad choice');
    const row = this.db.prepare('SELECT role, cosmetics, games_played FROM users WHERE id = ?').get(userId);
    const who = { games: row.games_played, role: row.role };
    const next = { ...parse(row.cosmetics) };
    for (const [slot, id] of Object.entries(choice)) {
      if (!SLOTS.includes(slot)) throw new HttpError(400, 'Unknown option');
      const item = findItem(slot, id);
      if (!item) throw new HttpError(400, 'Unknown option');
      if (!isUnlocked(item, who)) {
        throw new HttpError(403, item.owner ? 'That one is only for the site owner.' : `Finish ${item.games} games to unlock ${item.name}.`);
      }
      next[slot] = id;
    }
    this.db.prepare('UPDATE users SET cosmetics = ? WHERE id = ?').run(JSON.stringify(next), userId);
    return this.mine(userId);
  }
}
