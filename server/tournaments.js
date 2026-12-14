// Tournaments, created by admins and the owner. Two formats:
//
// Arena: for a set time, players who have joined and have the tournament
// page open get paired as soon as they are free, closest score first.
// A win is worth 2 points, a draw 1. After two wins in a row a player is
// on a streak and every further win or draw is worth double, until they
// fail to win. Games that started before the end still count.
//
// Swiss: a fixed number of rounds. Everyone still in plays every round,
// against someone on a similar score they have not met yet; with an odd
// number of players the lowest one without a bye sits out and gets a full
// point. Win 1, draw ½, loss 0 (kept internally as 2/1/0). The next round
// starts a few seconds after the last game of the round ends. Ties are
// split by Buchholz: the sum of your opponents' scores.

import { HttpError, randomId, categoryFor } from './util.js';
import { getRating } from './ratings.js';
import { ratingKey } from './seasons.js';

const PAIR_EVERY_MS = 2000;
const READY_TTL_MS = 45000; // the arena page reports in every 15 seconds
const ROUND_GAP_MS = 15000; // breather between Swiss rounds
const MAX_OPEN = 20;

const clean = (s, max) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const cleanBody = (s, max) => (typeof s === 'string' ? s.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim().slice(0, max) : '');

export class Tournaments {
  constructor(db, games, lobby, mod, { notifyUser = () => {}, isOnline = () => true, maintenance = () => null, now = () => Date.now(), announce = null, roundGapMs = ROUND_GAP_MS } = {}) {
    Object.assign(this, { db, games, lobby, mod, notifyUser, isOnline, maintenance, now, announce, roundGapMs });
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

  view(t) {
    const players = this.db.prepare('SELECT COUNT(*) AS n FROM tournament_players WHERE tournament_id = ? AND withdrawn = 0').get(t.id).n;
    const name = (id) => (id ? this.db.prepare('SELECT username FROM users WHERE id = ?').get(id)?.username ?? null : null);
    return {
      id: t.id,
      name: t.name,
      description: t.description,
      format: t.format,
      rounds: t.rounds,
      round: t.current_round,
      initialMs: t.initial_ms,
      incrementMs: t.increment_ms,
      category: categoryFor(t.initial_ms, t.increment_ms),
      rated: !!t.rated,
      pool: t.pool === 'alltime' ? 'alltime' : 'season',
      startsAt: t.starts_at,
      endsAt: t.ends_at,
      status: t.status,
      players,
      createdBy: name(t.created_by),
      winner: t.status === 'finished' ? name(t.winner_id) : null,
    };
  }

  list() {
    const now = this.now();
    const q = (where, order, limit) => this.db.prepare(`SELECT * FROM tournaments WHERE ${where} ORDER BY ${order} LIMIT ${limit}`).all(now - 7 * 86400000).map((t) => this.view(t));
    return {
      running: q("status = 'running' AND ? IS NOT NULL", 'ends_at', 50),
      upcoming: q("status = 'upcoming' AND starts_at > ? - 86400000", 'starts_at', 50),
      finished: q("status = 'finished' AND ends_at > ?", 'ends_at DESC', 20),
    };
  }

  // Buchholz for each player: the sum of their opponents' scores.
  buchholz(tid) {
    const score = new Map(this.db.prepare('SELECT user_id, score FROM tournament_players WHERE tournament_id = ?').all(tid).map((r) => [r.user_id, r.score]));
    const out = new Map();
    for (const p of this.db.prepare('SELECT white_id, black_id FROM tournament_pairings WHERE tournament_id = ? AND black_id IS NOT NULL AND result IS NOT NULL').all(tid)) {
      out.set(p.white_id, (out.get(p.white_id) ?? 0) + (score.get(p.black_id) ?? 0));
      out.set(p.black_id, (out.get(p.black_id) ?? 0) + (score.get(p.white_id) ?? 0));
    }
    return out;
  }

  standings(tid) {
    const t = this.db.prepare('SELECT format, pool FROM tournaments WHERE id = ?').get(tid);
    const cat = ratingKey(this.db, t.pool);
    const swiss = t.format === 'swiss';
    const bh = swiss ? this.buchholz(tid) : null;
    const rows = this.db.prepare(`
      SELECT p.*, u.username FROM tournament_players p JOIN users u ON u.id = p.user_id
      WHERE p.tournament_id = ? AND u.banned_at IS NULL`).all(tid)
      .map((r) => ({ ...r, rating: getRating(this.db, r.user_id, cat).rating, bh: bh?.get(r.user_id) ?? 0 }));
    rows.sort((a, b) => b.score - a.score || (swiss ? b.bh - a.bh : b.wins - a.wins) || (swiss ? b.rating - a.rating : a.games - b.games) || a.joined_at - b.joined_at);
    return rows.slice(0, 200).map((r, i) => ({
      rank: i + 1,
      userId: r.user_id,
      username: r.username,
      look: this.games.looks.of(r.user_id),
      rating: r.rating,
      score: r.score,
      buchholz: swiss ? r.bh : undefined,
      games: r.games,
      wins: r.wins, draws: r.draws, losses: r.losses,
      onStreak: !swiss && r.streak >= 2,
      sheet: r.sheet,
      withdrawn: !!r.withdrawn,
      playing: !!this.games.activeGameFor(r.user_id),
    }));
  }

  pairingsView(tid) {
    const rows = this.db.prepare(`SELECT p.*, w.username AS wn, b.username AS bn FROM tournament_pairings p
      LEFT JOIN users w ON w.id = p.white_id LEFT JOIN users b ON b.id = p.black_id
      WHERE p.tournament_id = ? ORDER BY p.round, p.id`).all(tid);
    const rounds = {};
    for (const r of rows) {
      (rounds[r.round] ??= []).push({
        white: r.wn ? { username: r.wn, look: this.games.looks.of(r.white_id) } : null,
        black: r.bn ? { username: r.bn, look: this.games.looks.of(r.black_id) } : null,
        gameId: r.game_id, result: r.result, bye: r.black_id == null,
      });
    }
    return rounds;
  }

  detail(id, viewer) {
    const t = this.row(id);
    const me = viewer ? this.db.prepare('SELECT * FROM tournament_players WHERE tournament_id = ? AND user_id = ?').get(t.id, viewer.id) : null;
    const live = [];
    for (const g of this.games.live.values()) {
      if (g.tournamentId === t.id && g.status === 'active') {
        const s = this.games.state(g);
        live.push({ id: g.id, white: s.white, black: s.black, moves: g.moves.length });
      }
    }
    const active = viewer ? this.games.activeGameFor(viewer.id) : null;
    let myPairing = null;
    if (viewer && t.format === 'swiss' && t.current_round) {
      const p = this.db.prepare('SELECT * FROM tournament_pairings WHERE tournament_id = ? AND round = ? AND (white_id = ? OR black_id = ?)')
        .get(t.id, t.current_round, viewer.id, viewer.id);
      if (p) myPairing = { bye: p.black_id == null, gameId: p.game_id, result: p.result };
    }
    const pending = t.format === 'swiss' && t.current_round
      ? this.db.prepare('SELECT COUNT(*) AS n FROM tournament_pairings WHERE tournament_id = ? AND round = ? AND result IS NULL').get(t.id, t.current_round).n : 0;
    return {
      tournament: this.view(t),
      standings: this.standings(t.id),
      games: live.slice(0, 12),
      pairings: t.format === 'swiss' ? this.pairingsView(t.id) : null,
      roundPending: pending,
      nextRoundAt: t.format === 'swiss' && t.round_done_at && t.current_round < t.rounds ? t.round_done_at + this.roundGapMs : null,
      me: me ? {
        joined: !me.withdrawn,
        score: me.score,
        onStreak: t.format !== 'swiss' && me.streak >= 2,
        gameId: active?.tournamentId === t.id ? active.id : null,
        pairing: myPairing,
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
    const format = body.format === 'swiss' ? 'swiss' : 'arena';
    const minutes = Number(body.minutes), inc = Number(body.increment);
    if (!(minutes >= 0.5 && minutes <= 60)) throw new HttpError(400, 'Clock: between half a minute and 60 minutes.');
    if (!(Number.isInteger(inc) && inc >= 0 && inc <= 30)) throw new HttpError(400, 'Increment: 0 to 30 seconds.');
    const initialMs = Math.round(minutes * 60000), incMs = inc * 1000;
    let rounds = 0, lengthMs;
    if (format === 'swiss') {
      rounds = Number(body.rounds);
      if (!(Number.isInteger(rounds) && rounds >= 3 && rounds <= 15)) throw new HttpError(400, 'Rounds: 3 to 15.');
      // a guess for the schedule: two full clocks plus 40 moves of increment, and the break
      lengthMs = rounds * (2 * initialMs + 80 * incMs + this.roundGapMs);
    } else {
      const duration = Number(body.duration);
      if (!(Number.isInteger(duration) && duration >= 10 && duration <= 360)) throw new HttpError(400, 'Length: 10 minutes to 6 hours.');
      lengthMs = duration * 60000;
    }
    const now = this.now();
    let starts = body.startsAt == null || body.startsAt === '' ? now + 5 * 60000 : Number(body.startsAt);
    if (!Number.isFinite(starts)) throw new HttpError(400, 'Pick a start time.');
    if (starts < now - 60000) throw new HttpError(400, 'The start time has already passed.');
    if (starts > now + 60 * 86400000) throw new HttpError(400, 'Start within the next 60 days.');
    starts = Math.max(starts, now);
    const open = this.db.prepare("SELECT COUNT(*) AS n FROM tournaments WHERE status IN ('upcoming', 'running')").get().n;
    if (open >= MAX_OPEN) throw new HttpError(409, 'There are already plenty of tournaments planned. Finish or cancel some first.');
    const id = randomId(8);
    const description = cleanBody(body.description, 600);
    this.db.prepare(`INSERT INTO tournaments (id, name, description, format, rounds, initial_ms, increment_ms, rated, pool, starts_at, ends_at, status, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'upcoming', ?, ?)`)
      .run(id, name, description, format, rounds, initialMs, incMs, body.rated === false ? 0 : 1, body.pool === 'alltime' ? 'alltime' : 'season', starts, starts + lengthMs, actor.id, now);
    this.mod.log(actor, 'tournament-create', null, { id, name, format });
    if (body.announce && this.announce) {
      this.announce(actor, { to: 'everyone', title: `New tournament: ${name}`, body: description, link: `/tournament/${id}` });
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
    if (t.format === 'swiss' && t.status === 'running' && t.current_round >= t.rounds) {
      throw new HttpError(409, 'The last round has started; it is too late to join.');
    }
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

  // The arena page calls this while it is open, so only players who are
  // actually looking at it get paired.
  markReady(user, id) {
    const row = this.db.prepare('SELECT withdrawn FROM tournament_players WHERE tournament_id = ? AND user_id = ?').get(String(id), user.id);
    if (!row || row.withdrawn) return false;
    let m = this.ready.get(String(id));
    if (!m) { m = new Map(); this.ready.set(String(id), m); }
    m.set(user.id, this.now());
    return true;
  }

  // Called when any game ends, is aborted or cancelled.
  onGameEnded(g) {
    if (!g.tournamentId || !g.white || !g.black) return;
    const t = this.db.prepare('SELECT format, status FROM tournaments WHERE id = ?').get(g.tournamentId);
    if (!t || t.status === 'cancelled') return;
    if (t.format === 'swiss') return this.swissGameEnded(g);
    if (g.status !== 'ended') return;
    const s = g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5;
    this.score(g.tournamentId, g.white.id, s, true);
    this.score(g.tournamentId, g.black.id, 1 - s, true);
  }

  swissGameEnded(g) {
    const p = this.db.prepare('SELECT id, result FROM tournament_pairings WHERE game_id = ?').get(g.id);
    if (!p || p.result) return;
    let s; // White's score
    if (g.status === 'ended') s = g.result === '1-0' ? 1 : g.result === '0-1' ? 0 : 0.5;
    else if (g.reason === 'White did not move') s = 0; // forfeits
    else if (g.reason === 'Black did not move') s = 1;
    else if (g.status === 'cancelled') {
      const banned = (id) => !!this.db.prepare('SELECT banned_at FROM users WHERE id = ?').get(id)?.banned_at;
      s = banned(g.white.id) ? 0 : banned(g.black.id) ? 1 : 0.5;
    } else s = 0.5; // closed by the owner
    const result = s === 1 ? '1-0' : s === 0 ? '0-1' : '1/2-1/2';
    this.db.prepare('UPDATE tournament_pairings SET result = ? WHERE id = ?').run(result, p.id);
    this.score(g.tournamentId, g.white.id, s, false);
    this.score(g.tournamentId, g.black.id, 1 - s, false);
  }

  score(tid, uid, s, streaks, mark = null) {
    const p = this.db.prepare('SELECT streak FROM tournament_players WHERE tournament_id = ? AND user_id = ?').get(tid, uid);
    if (!p) return;
    const onStreak = streaks && p.streak >= 2;
    const base = s === 1 ? 2 : s === 0.5 ? 1 : 0;
    const pts = onStreak ? base * 2 : base;
    const streak = s === 1 ? p.streak + 1 : 0;
    // the score sheet: one mark per game, newest last
    this.db.prepare(`UPDATE tournament_players SET score = score + ?, games = games + 1,
      wins = wins + ?, draws = draws + ?, losses = losses + ?, streak = ?, sheet = substr(sheet || ?, -60)
      WHERE tournament_id = ? AND user_id = ?`)
      .run(pts, s === 1 ? 1 : 0, s === 0.5 ? 1 : 0, s === 0 ? 1 : 0, streak, mark ?? String(pts), tid, uid);
  }

  tick() {
    const now = this.now();
    for (const t of this.db.prepare("SELECT id, name FROM tournaments WHERE status = 'upcoming' AND starts_at <= ?").all(now)) {
      this.db.prepare("UPDATE tournaments SET status = 'running' WHERE id = ?").run(t.id);
      for (const p of this.db.prepare('SELECT user_id FROM tournament_players WHERE tournament_id = ? AND withdrawn = 0').all(t.id)) {
        this.notifyUser(p.user_id, 'tournament', { id: t.id, name: t.name, started: true });
      }
    }
    for (const t of this.db.prepare("SELECT * FROM tournaments WHERE status = 'running' AND format = 'arena' AND ends_at <= ?").all(now)) {
      this.finish(t);
    }
    const paused = this.maintenance();
    for (const t of this.db.prepare("SELECT * FROM tournaments WHERE status = 'running'").all()) {
      if (t.format === 'swiss') this.swissTick(t, now, paused);
      else if (!paused) this.pair(t, now);
    }
  }

  finish(t) {
    this.db.prepare("UPDATE tournaments SET status = 'finished', ends_at = MIN(ends_at, ?) WHERE id = ?").run(this.now(), t.id);
    this.ready.delete(t.id);
    const top = this.standings(t.id).find((p) => !p.withdrawn || p.games);
    if (top && top.games > 0) {
      this.db.prepare('UPDATE tournaments SET winner_id = ? WHERE id = ?').run(top.userId, t.id);
      this.notifyUser(top.userId, 'tournament', { id: t.id, name: t.name, won: true });
    }
  }

  // ----------------------------------------------------------------- swiss

  swissTick(t, now, paused) {
    if (t.current_round === 0) {
      if (!paused) this.startRound(t, 1);
      return;
    }
    const pending = this.db.prepare('SELECT COUNT(*) AS n FROM tournament_pairings WHERE tournament_id = ? AND round = ? AND result IS NULL').get(t.id, t.current_round).n;
    if (pending) return;
    if (t.round_done_at == null) {
      this.db.prepare('UPDATE tournaments SET round_done_at = ? WHERE id = ?').run(now, t.id);
      if (t.current_round >= t.rounds) this.finish(t);
      return;
    }
    if (t.current_round >= t.rounds) return this.finish(t);
    if (!paused && now - t.round_done_at >= this.roundGapMs) this.startRound(t, t.current_round + 1);
  }

  startRound(t, n) {
    const cat = ratingKey(this.db, t.pool);
    const players = this.db.prepare(`SELECT p.user_id AS uid, p.score FROM tournament_players p JOIN users u ON u.id = p.user_id
      WHERE p.tournament_id = ? AND p.withdrawn = 0 AND u.banned_at IS NULL`).all(t.id)
      .map((p) => ({ ...p, rating: getRating(this.db, p.uid, cat).rating }));
    if (players.length < 2) {
      if (n === 1) this.db.prepare("UPDATE tournaments SET status = 'cancelled' WHERE id = ?").run(t.id);
      else this.finish(t);
      return;
    }
    players.sort((a, b) => b.score - a.score || b.rating - a.rating);
    const met = new Set(this.db.prepare('SELECT white_id, black_id FROM tournament_pairings WHERE tournament_id = ? AND black_id IS NOT NULL').all(t.id)
      .map((p) => [p.white_id, p.black_id].sort((x, y) => x - y).join(':')));
    const hadBye = new Set(this.db.prepare('SELECT white_id FROM tournament_pairings WHERE tournament_id = ? AND black_id IS NULL').all(t.id).map((p) => p.white_id));
    const whites = (uid) => this.db.prepare('SELECT COUNT(*) AS n FROM tournament_pairings WHERE tournament_id = ? AND white_id = ?').get(t.id, uid).n;
    const blacks = (uid) => this.db.prepare('SELECT COUNT(*) AS n FROM tournament_pairings WHERE tournament_id = ? AND black_id = ?').get(t.id, uid).n;

    this.db.prepare('UPDATE tournaments SET current_round = ?, round_done_at = NULL WHERE id = ?').run(n, t.id);
    const key = (a, b) => (a.uid < b.uid ? `${a.uid}:${b.uid}` : `${b.uid}:${a.uid}`);
    // Pair down the standings, nobody twice against the same opponent.
    // Backtracks when a choice leaves the rest unpairable; gives up after a
    // while (big fields) and then allows a repeat rather than stalling.
    let steps = 0;
    const match = (list) => {
      if (!list.length) return [];
      if (++steps > 20000) return null;
      const [a, ...rest] = list;
      for (let j = 0; j < rest.length; j++) {
        if (met.has(key(a, rest[j]))) continue;
        const sub = match(rest.filter((_, k) => k !== j));
        if (sub) return [[a, rest[j]], ...sub];
      }
      return null;
    };
    const greedy = (list) => {
      const out = [];
      const left = [...list];
      while (left.length > 1) {
        const a = left.shift();
        let j = left.findIndex((b) => !met.has(key(a, b)));
        if (j < 0) j = 0;
        out.push([a, left.splice(j, 1)[0]]);
      }
      return out;
    };
    let bye = null, pairs = null;
    if (players.length % 2) {
      // the bye goes to the lowest-ranked player who has not had one,
      // as long as everyone else can still be paired
      const order = [...players].reverse().sort((a, b) => Number(hadBye.has(a.uid)) - Number(hadBye.has(b.uid)));
      for (const cand of order) {
        steps = 0;
        const m = match(players.filter((p) => p !== cand));
        if (m) { bye = cand; pairs = m; break; }
      }
      if (!bye) { bye = order[0]; pairs = greedy(players.filter((p) => p !== bye)); }
    } else {
      pairs = match(players) ?? greedy(players);
    }
    if (bye) {
      this.db.prepare("INSERT INTO tournament_pairings (tournament_id, round, white_id, black_id, game_id, result) VALUES (?, ?, ?, NULL, NULL, 'bye')").run(t.id, n, bye.uid);
      this.score(t.id, bye.uid, 1, false, 'B');
      this.notifyUser(bye.uid, 'tournament', { id: t.id, name: t.name, bye: true, round: n });
    }
    pairs.forEach(([a, b], i) => {
      const balA = whites(a.uid) - blacks(a.uid), balB = whites(b.uid) - blacks(b.uid);
      const aWhite = balA < balB || (balA === balB && (n + i) % 2 === 0);
      const [w, k] = aWhite ? [a, b] : [b, a];
      const g = this.startGame(t, w.uid, k.uid);
      this.db.prepare('INSERT INTO tournament_pairings (tournament_id, round, white_id, black_id, game_id) VALUES (?, ?, ?, ?, ?)')
        .run(t.id, n, w.uid, k.uid, g.id);
    });
  }

  // ----------------------------------------------------------------- arena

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
      waiting.push({ uid, score: p.score, rating: getRating(this.db, uid, ratingKey(this.db, t.pool)).rating });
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
      // whoever has had White less often gets it
      const whites = (uid) => this.db.prepare('SELECT COUNT(*) AS n FROM games WHERE tournament_id = ? AND white_id = ?').get(t.id, uid).n;
      const aWhite = whites(a.uid) < whites(pick.uid) || (whites(a.uid) === whites(pick.uid) && Math.random() < 0.5);
      this.startGame(t, aWhite ? a.uid : pick.uid, aWhite ? pick.uid : a.uid);
      this.lastOpponent.set(`${t.id}:${a.uid}`, pick.uid);
      this.lastOpponent.set(`${t.id}:${pick.uid}`, a.uid);
      ready.delete(a.uid);
      ready.delete(pick.uid);
    }
  }

  startGame(t, whiteId, blackId) {
    this.lobby.cancelSeek(whiteId, false);
    this.lobby.cancelSeek(blackId, false);
    const g = this.games.create({
      whiteId, blackId, initialMs: t.initial_ms, incrementMs: t.increment_ms, rated: !!t.rated, tournamentId: t.id, pool: t.pool,
    });
    this.lobby.broadcastSeeks();
    this.notifyUser(whiteId, 'paired', { gameId: g.id, tournamentId: t.id });
    this.notifyUser(blackId, 'paired', { gameId: g.id, tournamentId: t.id });
    return g;
  }
}
