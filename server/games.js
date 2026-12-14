// Live games: server-authoritative moves and clocks, draw offers,
// rematches, chat, and Elo updates when rated games end.

import { Chess, START_FEN } from '../shared/chess.js';
import { getBot } from '../shared/bots.js';
import { HttpError, randomId, categoryFor } from './util.js';
import { transaction } from './db.js';
import { eloChange, getRating, setRating } from './ratings.js';
import { Looks } from './looks.js';
import { ratingKey, getSeason } from './seasons.js';

export const FIRST_MOVE_MS = 30000;
const KEEP_ENDED_MS = 20 * 60000;

export class GameManager {
  constructor(db, { now = () => Date.now(), onGameEvent = () => {}, onRated = () => {} } = {}) {
    this.db = db;
    this.now = now;
    this.onGameEvent = onGameEvent;
    this.onRated = onRated;
    this.maintenance = () => null; // set by the app: a message while new games are paused // (userId, {gameId, moves, color, score}) after each rated game
    this.live = new Map(); // id -> game
    this.watchers = new Map(); // id -> Set<{res, userId}>
    this.userCache = new Map();
    this.looks = new Looks(db);
    this.loadActive();
  }

  // ------------------------------------------------------------ loading

  userInfo(id) {
    if (id == null) return null;
    const row = this.db.prepare('SELECT id, username FROM users WHERE id = ?').get(id);
    return row ? { id: row.id, username: row.username } : { id, username: '(deleted)' };
  }

  rowToGame(row) {
    const chess = new Chess(START_FEN);
    const moves = row.moves ? row.moves.split(' ') : [];
    for (const u of moves) chess.move(u);
    const bot = row.bot_id ? getBot(row.bot_id) : null;
    const g = {
      id: row.id,
      white: row.white_id != null ? this.userInfo(row.white_id) : null,
      black: row.black_id != null ? this.userInfo(row.black_id) : null,
      bot: bot ? { id: bot.id, name: bot.name, rating: bot.rating, color: row.white_id == null ? 'w' : 'b' } : null,
      initialMs: row.initial_ms,
      incrementMs: row.increment_ms,
      rated: !!row.rated,
      category: row.category,
      ratingKey: row.rating_key || row.category,
      pool: row.pool || null,
      dynamic: !!row.dynamic,
      chess,
      moves,
      clock: { w: row.white_ms, b: row.black_ms },
      lastMoveAt: row.last_move_at,
      status: row.status,
      result: row.result,
      reason: row.reason,
      ratings: { w: row.white_rating, b: row.black_rating },
      ratingDiff: { w: row.white_diff, b: row.black_diff },
      drawOffer: null,
      rematchOffer: null,
      rematchId: null,
      createdAt: row.created_at,
      endedAt: row.ended_at,
      tournamentId: row.tournament_id ?? null,
      timer: null,
    };
    return g;
  }

  loadActive() {
    const rows = this.db.prepare("SELECT * FROM games WHERE status = 'active'").all();
    for (const row of rows) {
      const g = this.rowToGame(row);
      // Give players a fair restart: the clock resumes from when the server came back.
      g.lastMoveAt = this.now();
      this.live.set(g.id, g);
      this.schedule(g);
    }
  }

  get(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9]{6,16}$/.test(id)) return null;
    const live = this.live.get(id);
    if (live) return live;
    const row = this.db.prepare('SELECT * FROM games WHERE id = ?').get(id);
    return row ? this.rowToGame(row) : null;
  }

  activeGameFor(userId) {
    for (const g of this.live.values()) {
      if (g.status === 'active' && (g.white?.id === userId || g.black?.id === userId)) return g;
    }
    return null;
  }

  // ----------------------------------------------------------- creating

  // pool: 'alltime' or 'season', the rating a rated game counts for.
  // dynamic: the players asked for different pools and the server chose.
  create({ whiteId, blackId, initialMs, incrementMs, rated, tournamentId = null, pool = 'season', dynamic = false }) {
    const now = this.now();
    const category = categoryFor(initialMs, incrementMs);
    if (pool !== 'alltime') pool = 'season';
    const key = ratingKey(this.db, pool, now);
    const wr = getRating(this.db, whiteId, key).rating;
    const br = getRating(this.db, blackId, key).rating;
    let id;
    do { id = randomId(8); } while (this.db.prepare('SELECT 1 FROM games WHERE id = ?').get(id));
    this.db.prepare(`
      INSERT INTO games (id, white_id, black_id, initial_ms, increment_ms, rated, category, status,
                         white_ms, black_ms, last_move_at, white_rating, black_rating, created_at, tournament_id,
                         rating_key, pool, dynamic)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, whiteId, blackId, initialMs, incrementMs, rated ? 1 : 0, category, initialMs, initialMs, now, wr, br, now, tournamentId,
      key, pool, rated && dynamic ? 1 : 0);
    const g = this.rowToGame(this.db.prepare('SELECT * FROM games WHERE id = ?').get(id));
    this.live.set(id, g);
    this.schedule(g);
    return g;
  }

  // A finished game against a computer, played in the browser.
  recordBotGame(user, { botId, color, moves, result, reason, initialMs = 0, incrementMs = 0, rated = false, hints = 0, takebacks = 0, pool = 'season' }) {
    const bot = getBot(botId);
    if (!bot) throw new HttpError(400, 'Unknown bot');
    if (color !== 'w' && color !== 'b') throw new HttpError(400, 'Bad color');
    if (!Array.isArray(moves) || moves.length > 1200 || !moves.every((m) => typeof m === 'string' && m.length <= 5)) {
      throw new HttpError(400, 'Bad moves');
    }
    if (!['1-0', '0-1', '1/2-1/2'].includes(result)) throw new HttpError(400, 'Bad result');
    const chess = new Chess();
    for (const u of moves) if (!chess.move(u)) throw new HttpError(400, `Illegal move ${u}`);
    const st = chess.status();
    const allowedReasons = ['resignation', 'timeout', 'checkmate', 'stalemate', 'insufficient material',
      'threefold repetition', 'fifty-move rule', 'agreement', 'timeout vs insufficient material'];
    if (!allowedReasons.includes(reason)) throw new HttpError(400, 'Bad reason');
    if (st.over) { result = st.result; reason = st.reason; }
    else if (['checkmate', 'stalemate', 'insufficient material', 'threefold repetition', 'fifty-move rule'].includes(reason)) {
      throw new HttpError(400, 'Result does not match the position');
    }
    if (moves.length < 2 && reason !== 'resignation') throw new HttpError(400, 'Game too short');
    const now = this.now();
    const id = randomId(8);
    const im = Number.isInteger(initialMs) && initialMs >= 0 && initialMs <= 3 * 3600000 ? initialMs : 0;
    const inc = Number.isInteger(incrementMs) && incrementMs >= 0 && incrementMs <= 180000 ? incrementMs : 0;
    // Rated against the bot's fixed rating, in the pool the player picked.
    // Hints, takebacks and very short games make it casual, and so does a
    // flood of games: at most one rated bot game per minute.
    const recent = this.db.prepare(`SELECT 1 FROM games WHERE bot_id IS NOT NULL AND rated = 1 AND ended_at > ?
      AND (white_id = ? OR black_id = ?)`).get(now - 60000, user.id, user.id);
    const isRated = rated === true && hints === 0 && takebacks === 0 && moves.length >= 6 && !recent;
    if (pool !== 'alltime') pool = 'season';
    const key = ratingKey(this.db, pool, now);
    const mine = getRating(this.db, user.id, key);
    let diff = null;
    transaction(this.db, () => {
      if (isRated) {
        const s = result === '1/2-1/2' ? 0.5 : (result === '1-0') === (color === 'w') ? 1 : 0;
        diff = eloChange(mine.rating, mine.games, bot.rating, s);
        setRating(this.db, user.id, key, Math.max(100, mine.rating + diff), id, now);
      }
      const w = color === 'w', ur = isRated ? mine.rating : null;
      this.db.prepare(`
        INSERT INTO games (id, white_id, black_id, bot_id, initial_ms, increment_ms, rated, category, moves, status,
                           result, reason, white_rating, black_rating, white_diff, black_diff, created_at, ended_at, rating_key, pool)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'computer', ?, 'ended', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, w ? user.id : null, w ? null : user.id, bot.id, im, inc, isRated ? 1 : 0,
        moves.join(' '), result, reason, w ? ur : bot.rating, w ? bot.rating : ur, w ? diff : null, w ? null : diff, now, now,
        isRated ? key : null, isRated ? pool : null);
      this.db.prepare('UPDATE users SET games_played = games_played + 1 WHERE id = ?').run(user.id);
    });
    if (isRated) {
      const s = result === '1/2-1/2' ? 0.5 : (result === '1-0') === (color === 'w') ? 1 : 0;
      this.onRated(user.id, { gameId: id, moves: moves.slice(), color, score: s });
    }
    return { id, rated: isRated, ratingDiff: diff, rating: isRated ? Math.max(100, mine.rating + diff) : null, pool: isRated ? pool : null };
  }

  // -------------------------------------------------------------- state

  colorOf(g, userId) {
    if (userId == null) return null;
    if (g.white?.id === userId) return 'w';
    if (g.black?.id === userId) return 'b';
    return null;
  }

  clockView(g) {
    if (!g.initialMs) return null;
    const running = g.status === 'active' && g.moves.length >= 2 ? g.chess.turnColor() : null;
    const out = { w: g.clock.w, b: g.clock.b, running };
    if (running) out[running] = Math.max(0, out[running] - (this.now() - g.lastMoveAt));
    return out;
  }

  playerView(g, color) {
    const p = color === 'w' ? g.white : g.black;
    if (p) return { username: p.username, rating: g.ratings[color], ratingDiff: g.ratingDiff[color] ?? null, look: this.looks.of(p.id) };
    if (g.bot) return { username: g.bot.name, rating: g.bot.rating, bot: g.bot.id, ratingDiff: null };
    return { username: '?', rating: null, ratingDiff: null };
  }

  state(g) {
    const sans = g.chess.sanHistory;
    const firstMoveLeft = g.status === 'active' && g.moves.length < 2
      ? Math.max(0, g.lastMoveAt + FIRST_MOVE_MS - this.now()) : null;
    return {
      id: g.id,
      white: this.playerView(g, 'w'),
      black: this.playerView(g, 'b'),
      initialMs: g.initialMs,
      incrementMs: g.incrementMs,
      rated: g.rated,
      category: g.category,
      ...this.poolInfo(g.rated, g.pool, g.ratingKey, g.dynamic),
      moves: g.moves,
      sans,
      fen: g.chess.fen(),
      turn: g.chess.turnColor(),
      status: g.status,
      result: g.result,
      reason: g.reason,
      clock: this.clockView(g),
      firstMoveLeft,
      drawOffer: g.drawOffer,
      rematchOffer: g.rematchOffer,
      rematchId: g.rematchId,
      createdAt: g.createdAt,
      endedAt: g.endedAt,
      tournamentId: g.tournamentId,
    };
  }

  summary(row, viewerId) {
    const bot = row.bot_id ? getBot(row.bot_id) : null;
    const side = (id, rating, diff, isWhite) => {
      if (id != null) {
        const u = this.userInfo(id);
        return { username: u.username, rating, ratingDiff: diff, look: this.looks.of(id) };
      }
      if (bot && ((isWhite && row.white_id == null) || (!isWhite && row.black_id == null))) {
        return { username: bot.name, rating: bot.rating, bot: bot.id, ratingDiff: null };
      }
      return { username: '?', rating: null, ratingDiff: null };
    };
    const moves = row.moves ? row.moves.split(' ').length : 0;
    return {
      id: row.id,
      white: side(row.white_id, row.white_rating, row.white_diff, true),
      black: side(row.black_id, row.black_rating, row.black_diff, false),
      result: row.result,
      reason: row.reason,
      status: row.status,
      category: row.category,
      ...this.poolInfo(!!row.rated, row.pool, row.rating_key, !!row.dynamic),
      initialMs: row.initial_ms,
      incrementMs: row.increment_ms,
      rated: !!row.rated,
      moves: Math.ceil(moves / 2),
      createdAt: row.created_at,
      endedAt: row.ended_at,
      viewerColor: viewerId == null ? null : row.white_id === viewerId ? 'w' : row.black_id === viewerId ? 'b' : null,
    };
  }

  // Which rating a game counts for, for display.
  poolInfo(rated, pool, key, dynamic) {
    if (!rated || !pool) return { pool: null };
    const season = key?.startsWith('season:') ? getSeason(this.db, Number(key.slice(7))) : null;
    return { pool, dynamic: !!dynamic, season: season ? season.name : null };
  }

  // -------------------------------------------------------------- persist

  persist(g) {
    this.db.prepare(`
      UPDATE games SET moves = ?, status = ?, result = ?, reason = ?, white_ms = ?, black_ms = ?, last_move_at = ?,
        white_diff = ?, black_diff = ?, ended_at = ? WHERE id = ?
    `).run(g.moves.join(' '), g.status, g.result, g.reason ?? null, g.clock.w, g.clock.b, g.lastMoveAt,
      g.ratingDiff.w ?? null, g.ratingDiff.b ?? null, g.endedAt ?? null, g.id);
  }

  // ---------------------------------------------------------------- clocks

  schedule(g) {
    clearTimeout(g.timer);
    g.timer = null;
    if (g.status !== 'active') return;
    const now = this.now();
    let delay;
    if (g.moves.length < 2) delay = g.lastMoveAt + FIRST_MOVE_MS - now;
    else delay = g.clock[g.chess.turnColor()] - (now - g.lastMoveAt);
    g.timer = setTimeout(() => this.checkTime(g), Math.max(0, delay) + 25);
    g.timer.unref?.();
  }

  // Ends the game if the side to move has run out of time. Returns true if it ended.
  checkTime(g) {
    if (g.status !== 'active') return false;
    const now = this.now();
    if (g.moves.length < 2) {
      if (now >= g.lastMoveAt + FIRST_MOVE_MS) {
        this.end(g, '*', g.moves.length === 0 ? 'White did not move' : 'Black did not move', true);
        return true;
      }
    } else {
      const turn = g.chess.turnColor();
      const left = g.clock[turn] - (now - g.lastMoveAt);
      if (left <= 0) {
        g.clock[turn] = 0;
        g.lastMoveAt = now;
        const winner = turn === 'w' ? 'b' : 'w';
        const winnerSide = winner === 'w' ? 0 : 8;
        if (g.chess.cannotWin(winnerSide)) this.end(g, '1/2-1/2', 'timeout vs insufficient material');
        else this.end(g, winner === 'w' ? '1-0' : '0-1', 'timeout');
        return true;
      }
    }
    this.schedule(g);
    return false;
  }

  // ---------------------------------------------------------------- actions

  requireActive(g) {
    if (g.status !== 'active') throw new HttpError(409, 'This game is over.');
  }

  requirePlayer(g, user) {
    const c = this.colorOf(g, user?.id);
    if (!c) throw new HttpError(403, 'You are not playing in this game.');
    return c;
  }

  move(g, user, uci, ply) {
    const color = this.requirePlayer(g, user);
    if (this.checkTime(g)) throw new HttpError(409, 'Time is up.');
    this.requireActive(g);
    if (g.chess.turnColor() !== color) throw new HttpError(409, 'It is not your turn.');
    if (ply != null && ply !== g.moves.length) throw new HttpError(409, 'Out of sync, reloading.');
    if (typeof uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new HttpError(400, 'Bad move.');
    const now = this.now();
    const clocksRunning = g.moves.length >= 2;
    const info = g.chess.move(uci);
    if (!info) throw new HttpError(400, 'Illegal move.');
    if (clocksRunning) {
      g.clock[color] = Math.max(0, g.clock[color] - (now - g.lastMoveAt)) + g.incrementMs;
    }
    g.moves.push(info.uci);
    g.lastMoveAt = now;
    if (g.drawOffer && g.drawOffer !== color) g.drawOffer = null; // moving declines a pending offer
    const st = g.chess.status();
    if (st.over) {
      this.end(g, st.result, st.reason);
    } else {
      this.persist(g);
      this.schedule(g);
      this.broadcast(g);
    }
    return info;
  }

  resign(g, user) {
    const color = this.requirePlayer(g, user);
    this.requireActive(g);
    if (g.moves.length < 2 && !g.tournamentId) return this.abort(g, user);
    this.end(g, color === 'w' ? '0-1' : '1-0', 'resignation');
  }

  abort(g, user) {
    this.requirePlayer(g, user);
    this.requireActive(g);
    if (g.tournamentId) throw new HttpError(409, 'Tournament games cannot be aborted. You can resign instead.');
    if (g.moves.length >= 2) throw new HttpError(409, 'Too late to abort, you can resign instead.');
    this.end(g, '*', 'aborted', true);
  }

  offerDraw(g, user) {
    const color = this.requirePlayer(g, user);
    this.requireActive(g);
    if (g.moves.length < 2) throw new HttpError(409, 'Play a move first.');
    if (g.drawOffer && g.drawOffer !== color) {
      this.end(g, '1/2-1/2', 'agreement');
      return;
    }
    g.drawOffer = color;
    this.broadcast(g);
  }

  declineDraw(g, user) {
    const color = this.requirePlayer(g, user);
    if (g.drawOffer && g.drawOffer !== color) {
      g.drawOffer = null;
      this.broadcast(g);
    }
  }

  rematch(g, user) {
    const color = this.requirePlayer(g, user);
    if (g.status === 'active') throw new HttpError(409, 'The game is still going.');
    if (g.status === 'cancelled') throw new HttpError(409, 'This game was cancelled.');
    if (g.bot) throw new HttpError(400, 'Not a live game.');
    if (g.tournamentId) throw new HttpError(409, 'Tournament games have no rematch: head back to the tournament.');
    if (g.rematchId) return g.rematchId;
    const paused = this.maintenance();
    if (paused) throw new HttpError(503, `New games are paused: ${paused}`);
    if (!this.live.has(g.id)) throw new HttpError(409, 'This game is too old for a rematch.');
    if (g.rematchOffer && g.rematchOffer !== color) {
      const ng = this.create({
        whiteId: g.black.id, blackId: g.white.id,
        initialMs: g.initialMs, incrementMs: g.incrementMs, rated: g.rated, pool: g.pool || 'season', dynamic: g.dynamic,
      });
      g.rematchId = ng.id;
      g.rematchOffer = null;
      this.broadcast(g);
      this.onGameEvent('started', ng);
      return ng.id;
    }
    g.rematchOffer = color;
    this.broadcast(g);
    return null;
  }

  chat(g, user, text) {
    this.requirePlayer(g, user);
    if (typeof text !== 'string') throw new HttpError(400, 'Bad message');
    const clean = text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
    if (!clean) return;
    const at = this.now();
    this.db.prepare('INSERT INTO chat (game_id, user_id, text, at) VALUES (?, ?, ?, ?)').run(g.id, user.id, clean, at);
    this.sendTo(g.id, 'chat', { username: user.username, text: clean, at, look: this.looks.of(user.id) }, (w) => this.colorOf(g, w.userId) !== null);
  }

  chatHistory(g) {
    return this.db.prepare(`
      SELECT u.id, u.username, c.text, c.at FROM chat c JOIN users u ON u.id = c.user_id
      WHERE c.game_id = ? ORDER BY c.id DESC LIMIT 100`).all(g.id).reverse()
      .map((r) => ({ username: r.username, text: r.text, at: r.at, look: this.looks.of(r.id) }));
  }

  end(g, result, reason, aborted = false) {
    clearTimeout(g.timer);
    g.timer = null;
    const now = this.now();
    g.status = aborted ? 'aborted' : 'ended';
    g.result = result;
    g.reason = reason;
    g.endedAt = now;
    g.drawOffer = null;
    transaction(this.db, () => {
      if (g.rated && !aborted && g.white && g.black) {
        const wr = getRating(this.db, g.white.id, g.ratingKey);
        const br = getRating(this.db, g.black.id, g.ratingKey);
        const s = result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5;
        const dw = eloChange(wr.rating, wr.games, br.rating, s);
        const db = eloChange(br.rating, br.games, wr.rating, 1 - s);
        setRating(this.db, g.white.id, g.ratingKey, Math.max(100, wr.rating + dw), g.id, now);
        setRating(this.db, g.black.id, g.ratingKey, Math.max(100, br.rating + db), g.id, now);
        g.ratingDiff = { w: dw, b: db };
      }
      if (!aborted) {
        for (const p of [g.white, g.black]) if (p) this.db.prepare('UPDATE users SET games_played = games_played + 1 WHERE id = ?').run(p.id);
      }
      this.persist(g);
    });
    this.broadcast(g);
    this.onGameEvent('ended', g);
    if (g.rated && !aborted && g.white && g.black) {
      const s = result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5;
      this.onRated(g.white.id, { gameId: g.id, moves: g.moves.slice(), color: 'w', score: s });
      this.onRated(g.black.id, { gameId: g.id, moves: g.moves.slice(), color: 'b', score: 1 - s });
    }
    const t = setTimeout(() => {
      if (this.live.get(g.id) === g && g.status !== 'active') this.live.delete(g.id);
    }, KEEP_ENDED_MS);
    t.unref?.();
  }

  // Live games in progress, for the owner's games list.
  activeGames() {
    return [...this.live.values()].filter((g) => g.status === 'active').map((g) => ({
      id: g.id,
      white: g.white?.username ?? null,
      black: g.black?.username ?? null,
      rated: !!g.rated,
      category: g.category,
      moves: g.moves.length,
      startedAt: g.createdAt ?? null,
      spectators: this.spectators(g.id),
    }));
  }

  // Closes a game with no result and no rating change.
  close(id, reason) {
    const g = this.live.get(id);
    if (!g || g.status !== 'active') return false;
    this.end(g, '*', reason, true);
    return true;
  }

  closeAll(reason) {
    let n = 0;
    for (const g of [...this.live.values()]) if (g.status === 'active') { this.end(g, '*', reason, true); n++; }
    return n;
  }

  // Keeps names in games held in memory in step with a renamed account.
  renameUser(userId, username) {
    for (const g of this.live.values()) {
      if (g.white?.id === userId) g.white.username = username;
      if (g.black?.id === userId) g.black.username = username;
    }
  }

  // A banned player's games are cancelled. The database rows and the rating
  // refunds are handled by the moderation code; this updates games held in
  // memory so players and spectators see the change straight away.
  cancelForBan(userId) {
    const now = this.now();
    for (const g of this.live.values()) {
      if (g.white?.id !== userId && g.black?.id !== userId) continue;
      if (g.status !== 'active' && g.status !== 'ended') continue;
      clearTimeout(g.timer);
      g.timer = null;
      const wasActive = g.status === 'active';
      g.status = 'cancelled';
      g.reason = 'player banned';
      if (wasActive) g.result = '*';
      g.endedAt ??= now;
      g.drawOffer = null;
      g.rematchOffer = null;
      this.broadcast(g);
      if (wasActive) this.onGameEvent('ended', g);
    }
  }

  // ------------------------------------------------------------ streaming

  addWatcher(id, watcher) {
    let set = this.watchers.get(id);
    if (!set) { set = new Set(); this.watchers.set(id, set); }
    set.add(watcher);
    return () => {
      set.delete(watcher);
      if (!set.size) this.watchers.delete(id);
    };
  }

  sendTo(id, event, data, filter = () => true) {
    const set = this.watchers.get(id);
    if (!set) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const w of set) if (filter(w)) w.res.write(payload);
  }

  broadcast(g) {
    this.sendTo(g.id, 'state', this.state(g));
  }

  spectators(id) {
    return this.watchers.get(id)?.size ?? 0;
  }

  shutdown() {
    for (const g of this.live.values()) clearTimeout(g.timer);
  }
}
