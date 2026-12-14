// Arena tournaments, created by admins and the owner.
//
// For a set time, players who have joined and are ready get paired with
// each other as soon as they are free, closest score first. A win is worth
// 2 points, a draw 1. After two wins in a row a player is on a streak and
// every further win or draw is worth double, until they fail to win.
// Games that started before the end still count when they finish.

import { HttpError, randomId, categoryFor } from './util.js';
import { getRating } from './ratings.js';

const PAIR_EVERY_MS = 2000;
const READY_TTL_MS = 45000; // the tournament page reports in every 15 seconds
const MAX_RUNNING = 20;

const clean = (s, max) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const cleanBody = (s, max) => (typeof s === 'string' ? s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, max) : '');

export class Tournaments {
  constructor(db, games, lobby, mod, { notifyUser = () => {}, isOnline = () => true, maintenance = () => null, now = () => Date.now(), announce = null } = {}) {
    Object.assign(this, { db, games, lobby, mod, notifyUser, isOnline, maintenance, now, announce });
    this.ready = new Map(); // tournamentId -> Map<userId, lastSeen>
    this.lastOpponent = new Map(); // `${tid}:${uid}` -> uid
    this.timer = setInterval(() => { try { this.tick(); } catch (e) { console.error(e); } }, PAIR_EVERY_MS);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); }

  // ---------------------------------------------------------------- reading

  row(id) {
    const t = this.db.prepare('SELECT * FROM tournaments WHERE id = ?').get(String(id));
    if (!t) throw new HttpError(404, 'No tournament by that link.');
    return t;
  }

  view(t, viewer = null) {
    const players = this.db.prepare('SELECT COUNT(*) AS n FROM tournament_players WHERE tournament_id = ? AND withdrawn = 0').get(t.id).n;
    const creator = t.created_by ? this.db.prepare('SELECT username FROM users WHERE id = ?').get(t.created_by)?.username : null;
    return {
      id: t.id,
      name: t.name,
      description: t.description,
      initialMs: t.initial_ms,
      incrementMs: t.increment_ms,
      category: categoryFor(t.initial_ms, t.increment_ms),
      rated: !!t.rated,
      startsAt: t.starts_at,
      endsAt: t.ends_at,
      status: t.status,
      players,
      createdBy: creator ?? null,
    };
  }

  list() {
    const now = this.now();
    const q = (where, order, limit) => this.db.prepare(`SELECT * FROM tournaments WHERE ${where} ORDER BY ${order} LIMIT ${limit}`).all(now - 7 * 86400000).map((t) => this.view(t));
    return {
      running: q("status = 'running' AND ends_at > ?", 'ends_at', 50),
      upcoming: q("status = 'upcoming' AND starts_at > ? - 86400000", 'starts_at', 50),
      finished: q("status = 'finished' AND ends_at > ?", 'ends_at DESC', 20),
    };
  }

  standings(tid) {
    const rows = this.db.prepare(`
      SELECT p.*, u.username FROM tournament_players p JOIN users u ON u.id = p.user_id
      WHERE p.tournament_id = ? AND u.banned_at IS NULL
      ORDER BY p.score DESC, p.wins DESC, p.games ASC, p.joined_at ASC LIMIT 200`).all(tid);
    const t = this.db.prepare('SELECT initial_ms, increment_ms FROM tournaments WHERE id = ?').get(tid);
    const cat = categoryFor(t.initial_ms, t.increment_ms);
    return rows.map((r, i) => ({
      rank: i + 1,
      username: r.username,
      look: this.games.looks.of(r.user_id),
      rating: getRating(this.db, r.user_id, cat).rating,
      score: r.score,
      games: r.games,
      wins: r.wins, draws: r.draws, losses: r.losses,
      onStreak: r.streak >= 2,
      sheet: r.sheet,
      withdrawn: !!r.withdrawn,
      playing: !!this.games.activeGameFor(r.user_id),
    }));
  }

  detail(id, viewer) {
    const t = this.row(id);
    const me = viewer ? this.db.prepare('SELECT * FROM tournament_players WHERE tournament_id = ? AND user_id = ?').get(t.id, viewer.id) : null;
    const live = [];
    for (const g of this.games.live.values()) {
      if (g.tournamentId === t.id && g.status === 'active') {
        const s = this.games.state(g);
        live.push({ id: g.id, white: s.white, black: s.black, fen: s.fen, moves: g.moves.length, lastMove: g.moves[g.moves.length - 1] ?? null });
      }
    }
    const active = viewer ? this.games.activeGameFor(viewer.id) : null;
    return {
      tournament: this.view(t),
      standings: this.standings(t.id),
      games: live.slice(0, 12),
      me: me ? {
        joined: !me.withdrawn,
        score: me.score,
        onStreak: me.streak >= 2,
        gameId: active?.tournamentId === t.id ? active.id : null,
      } : null,
      canManage: !!viewer && ['admin', 'owner'].includes(viewer.role),
      now: this.now(),
    };
  }

  // --------------------------------------------------------------- managing

  create(actor, body) {
    this.mod.require(actor, 'admin');
    const name = clean(body.name, 60);
    if (name.length < 3) throw new HttpError(400, 'Give the tournament a name (3 characters or more).');
    const minutes = Number(body.minutes), inc = Number(body.increment);
    if (!(minutes >= 0.5 && minutes <= 60)) throw new HttpError(400, 'Clock: between half a minute and 60 minutes.');
    if (!(Number.isInteger(inc) && inc >= 0 && inc <= 30)) throw new HttpError(400, 'Increment: 0 to 30 seconds.');
    const duration = Number(body.duration);
    if (!(Number.isInteger(duration) && duration >= 10 && duration <= 360)) throw new HttpError(400, 'Length: 10 minutes to 6 hours.');
    const now = this.now();
    let starts = body.startsAt == null || body.startsAt === '' ? now + 5 * 60000 : Number(body.startsAt);
    if (!Number.isFinite(starts)) throw new HttpError(400, 'Pick a start time.');
    if (starts < now - 60000) throw new HttpError(400, 'The start time has already passed.');
    if (starts > now + 60 * 86400000) throw new HttpError(400, 'Start within the next 60 days.');
    starts = Math.max(starts, now);
    const running = this.db.prepare("SELECT COUNT(*) AS n FROM tournaments WHERE status IN ('upcoming', 'running')").get().n;
    if (running >= MAX_RUNNING) throw new HttpError(409, 'There are already plenty of tournaments planned. Finish or cancel some first.');
    const id = randomId(8);
    const t = {
      id, name, description: cleanBody(body.description, 600),
      initial_ms: Math.round(minutes * 60000), increment_ms: inc * 1000,
      rated: body.rated === false ? 0 : 1,
      starts_at: starts, ends_at: starts + duration * 60000,
    };
    this.db.prepare(`INSERT INTO tournaments (id, name, description, initial_ms, increment_ms, rated, starts_at, ends_at, status, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'upcoming', ?, ?)`)
      .run(t.id, t.name, t.description, t.initial_ms, t.increment_ms, t.rated, t.starts_at, t.ends_at, actor.id, now);
    this.mod.log(actor, 'tournament-create', null, { id, name });
    if (body.announce && this.announce) {
      this.announce(actor, { to: 'everyone', title: `New tournament: ${name}`, body: t.description, link: `/tournament/${id}` });
    }
    this.tick();
    return this.view(this.row(id));
  }

  startNow(actor, id) {
    this.mod.require(actor, 'admin');
    const t = this.row(id);
    if (t.status !== 'upcoming') throw new HttpError(409, 'It has already started.');
    const now = this.now();
    this.db.prepare('UPDATE tournaments SET starts_at = ?, ends_at = ? WHERE id = ?').run(now, now + (t.ends_at - t.starts_at), t.id);
    this.mod.log(actor, 'tournament-start', null, { id: t.id, name: t.name });
    this.tick();
  }

  cancel(actor, id) {
    this.mod.require(actor, 'admin');
    const t = this.row(id);
    if (t.status === 'finished' || t.status === 'cancelled') throw new HttpError(409, 'It is already over.');
    this.db.prepare("UPDATE tournaments SET status = 'cancelled', ends_at = MIN(ends_at, ?) WHERE id = ?").run(this.now(), t.id);
    this.ready.delete(t.id);
    this.mod.log(actor, 'tournament-cancel', null, { id: t.id, name: t.name });
  }

  // ---------------------------------------------------------------- playing

  join(user, id) {
    const t = this.row(id);
    if (t.status !== 'upcoming' && t.status !== 'running') throw new HttpError(409, 'This tournament is over.');
    this.db.prepare(`INSERT INTO tournament_players (tournament_id, user_id, joined_at) VALUES (?, ?, ?)
      ON CONFLICT(tournament_id, user_id) DO UPDATE SET withdrawn = 0`).run(t.id, user.id, this.now());
    this.markReady(user, t.id);
    return { ok: true };
  }

  withdraw(user, id) {
    const t = this.row(id);
    this.db.prepare('UPDATE tournament_players SET withdrawn = 1 WHERE tournament_id = ? AND user_id = ?').run(t.id, user.id);
    this.ready.get(t.id)?.delete(user.id);
    return { ok: true };
  }

  // The tournament page calls this while it is open, so only players who
  // are actually looking at it get paired.
  markReady(user, id) {
    const row = this.db.prepare('SELECT withdrawn FROM tournament_players WHERE tournament_id = ? AND user_id = ?').get(String(id), user.id);
    if (!row || row.withdrawn) return false;
    let m = this.ready.get(String(id));
    if (!m) { m = new Map(); this.ready.set(String(id), m); }
    m.set(user.id, this.now());
    return true;
  }

  // Called when any game ends.
  onGameEnded(g) {
    if (!g.tournamentId || g.status !== 'ended' || !g.white || !g.black) return;
    const t = this.db.prepare('SELECT status FROM tournaments WHERE id = ?').get(g.tournamentId);
    if (!t || t.status === 'cancelled') return;
    const s = g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5;
    this.score(g.tournamentId, g.white.id, s);
    this.score(g.tournamentId, g.black.id, 1 - s);
  }

  score(tid, uid, s) {
    const p = this.db.prepare('SELECT streak FROM tournament_players WHERE tournament_id = ? AND user_id = ?').get(tid, uid);
    if (!p) return;
    const onStreak = p.streak >= 2;
    const base = s === 1 ? 2 : s === 0.5 ? 1 : 0;
    const pts = onStreak ? base * 2 : base;
    const streak = s === 1 ? p.streak + 1 : 0;
    const mark = String(pts); // the score sheet: points per game, newest last
    this.db.prepare(`UPDATE tournament_players SET score = score + ?, games = games + 1,
      wins = wins + ?, draws = draws + ?, losses = losses + ?, streak = ?, sheet = substr(sheet || ?, -60)
      WHERE tournament_id = ? AND user_id = ?`)
      .run(pts, s === 1 ? 1 : 0, s === 0.5 ? 1 : 0, s === 0 ? 1 : 0, streak, mark, tid, uid);
  }

  tick() {
    const now = this.now();
    // start and finish
    for (const t of this.db.prepare("SELECT id, name FROM tournaments WHERE status = 'upcoming' AND starts_at <= ?").all(now)) {
      this.db.prepare("UPDATE tournaments SET status = 'running' WHERE id = ?").run(t.id);
      for (const p of this.db.prepare('SELECT user_id FROM tournament_players WHERE tournament_id = ? AND withdrawn = 0').all(t.id)) {
        this.notifyUser(p.user_id, 'tournament', { id: t.id, name: t.name, started: true });
      }
    }
    for (const t of this.db.prepare("SELECT id FROM tournaments WHERE status = 'running' AND ends_at <= ?").all(now)) {
      this.db.prepare("UPDATE tournaments SET status = 'finished' WHERE id = ?").run(t.id);
      this.ready.delete(t.id);
    }
    if (this.maintenance()) return;
    // pairing
    for (const t of this.db.prepare("SELECT * FROM tournaments WHERE status = 'running'").all()) this.pair(t, now);
  }

  pair(t, now) {
    const ready = this.ready.get(t.id);
    if (!ready || ready.size < 2) return;
    // no new games in the last few seconds: they could not finish
    if (t.ends_at - now < Math.min(30000, t.initial_ms / 2)) return;
    const waiting = [];
    for (const [uid, seen] of ready) {
      if (now - seen > READY_TTL_MS || !this.isOnline(uid)) { ready.delete(uid); continue; }
      if (this.games.activeGameFor(uid)) continue;
      const p = this.db.prepare(`SELECT p.score, p.withdrawn, u.banned_at FROM tournament_players p JOIN users u ON u.id = p.user_id
        WHERE p.tournament_id = ? AND p.user_id = ?`).get(t.id, uid);
      if (!p || p.withdrawn || p.banned_at) { ready.delete(uid); continue; }
      waiting.push({ uid, score: p.score, rating: getRating(this.db, uid, categoryFor(t.initial_ms, t.increment_ms)).rating });
    }
    if (waiting.length < 2) return;
    waiting.sort((a, b) => b.score - a.score || b.rating - a.rating);
    const used = new Set();
    for (let i = 0; i < waiting.length; i++) {
      const a = waiting[i];
      if (used.has(a.uid)) continue;
      // nearest free player who was not their last opponent, if there is one
      let pick = null;
      for (let j = i + 1; j < waiting.length; j++) {
        const b = waiting[j];
        if (used.has(b.uid)) continue;
        if (!pick) pick = b;
        if (this.lastOpponent.get(`${t.id}:${a.uid}`) !== b.uid) { pick = b; break; }
      }
      if (!pick) break;
      used.add(a.uid); used.add(pick.uid);
      this.startGame(t, a.uid, pick.uid);
    }
  }

  startGame(t, a, b) {
    // whoever has had White less often gets it
    const whites = (uid) => this.db.prepare('SELECT COUNT(*) AS n FROM games WHERE tournament_id = ? AND white_id = ?').get(t.id, uid).n;
    const aWhite = whites(a) < whites(b) || (whites(a) === whites(b) && Math.random() < 0.5);
    this.lobby.cancelSeek(a, false);
    this.lobby.cancelSeek(b, false);
    const g = this.games.create({
      whiteId: aWhite ? a : b, blackId: aWhite ? b : a,
      initialMs: t.initial_ms, incrementMs: t.increment_ms, rated: !!t.rated, tournamentId: t.id,
    });
    this.lastOpponent.set(`${t.id}:${a}`, b);
    this.lastOpponent.set(`${t.id}:${b}`, a);
    this.ready.get(t.id)?.delete(a);
    this.ready.get(t.id)?.delete(b);
    this.lobby.broadcastSeeks();
    this.notifyUser(a, 'paired', { gameId: g.id, tournamentId: t.id });
    this.notifyUser(b, 'paired', { gameId: g.id, tournamentId: t.id });
    return g;
  }
}
