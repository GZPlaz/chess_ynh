import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

import { openDb, ensureOwner } from './db.js';
import {
  hashPassword, verifyPassword, verifyDummy, validateUsername, validatePassword,
  createSession, sessionCookie, clearCookie, userFromRequest, destroySession,
} from './auth.js';
import { Moderation, REPORT_REASONS } from './moderation.js';
import { GameManager } from './games.js';
import { Lobby } from './lobby.js';
import { Site } from './site.js';
import { Placement } from './placement.js';
import { Tournaments } from './tournaments.js';
import { levelFor } from '../shared/cosmetics.js';
import { getRatings } from './ratings.js';
import { Seasons, seasonKey, normalizePool } from './seasons.js';
import { BOTS } from '../shared/bots.js';
import { Chess } from '../shared/chess.js';
import {
  HttpError, sendJson, readJson, RateLimiter, TIME_CONTROLS, sha256,
} from './util.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATIC_DIRS = [
  { prefix: '/shared/', dir: path.join(ROOT, 'shared') },
  { prefix: '/', dir: path.join(ROOT, 'public') },
];
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};
export const BOT_GAME_TTL_MS = 12 * 3600000;

// A fingerprint of the code sent to browsers. Every response carries it, so
// a page still running code from before an upgrade notices and reloads.
function buildId() {
  const h = crypto.createHash('sha256');
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'vendor') walk(f); } else { h.update(e.name); h.update(fs.readFileSync(f)); }
    }
  };
  for (const d of ['public', 'shared']) walk(path.join(ROOT, d));
  return h.digest('hex').slice(0, 12);
}
const BUILD = buildId();

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'wasm-unsafe-eval'; " +
    "worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

export function createApp({ dbPath = ':memory:', trustProxy = false, ownerName = null, log = () => {}, placementMs = 150 } = {}) {
  const db = openDb(dbPath);
  ensureOwner(db, ownerName);
  const userStreams = new Map(); // userId -> Set<res>
  const anonStreams = new Set();
  const loginLimiter = new RateLimiter(20, 60000);
  const registerLimiter = new RateLimiter(6, 60 * 60000);
  const chatLimiter = new RateLimiter(20, 30000);
  const reportLimiter = new RateLimiter(5, 10 * 60000);

  function notifyUser(userId, event, data) {
    const set = userStreams.get(userId);
    if (!set) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of set) res.write(payload);
  }

  // To every open tab; usersOnly skips visitors who are not logged in.
  function broadcastAll(event, data, { usersOnly = false } = {}) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const set of userStreams.values()) for (const res of set) res.write(payload);
    if (!usersOnly) for (const res of anonStreams) res.write(payload);
  }

  function broadcastSeeks() {
    const payload = `event: seeks\ndata: ${JSON.stringify(lobby.publicSeeks())}\n\n`;
    for (const set of userStreams.values()) for (const res of set) res.write(payload);
  }

  const games = new GameManager(db, {
    onGameEvent(kind, g) {
      if (kind === 'started') {
        if (g.white) notifyUser(g.white.id, 'paired', { gameId: g.id });
        if (g.black) notifyUser(g.black.id, 'paired', { gameId: g.id });
      }
      if (kind === 'ended') tournaments?.onGameEnded(g);
    },
    // A player's first rated game sets their starting rating.
    onRated(userId, info) {
      placement.consider(userId, info).catch((e) => log('error', e));
    },
  });
  const placement = new Placement(db, {
    timeMs: placementMs,
    log,
    onPlaced(userId, result) { notifyUser(userId, 'placed', result); },
  });
  const lobby = new Lobby(db, games, { notifyUser, broadcastSeeks, maintenance: () => site.maintenance() });
  games.maintenance = () => site.maintenance();
  const mod = new Moderation(db, games, lobby, {
    // A banned player is signed out at once: close their event streams so open tabs notice.
    onBanned(userId) {
      notifyUser(userId, 'banned', {});
      for (const res of userStreams.get(userId) ?? []) res.end();
      userStreams.delete(userId);
      for (const set of games.watchers.values()) for (const w of set) if (w.userId === userId) w.res.end();
    },
    // Signed out by staff: open tabs drop back to logged-out.
    onSignedOut(userId) {
      notifyUser(userId, 'signedout', {});
      for (const res of userStreams.get(userId) ?? []) res.end();
      userStreams.delete(userId);
    },
  });
  const site = new Site(db, mod, { broadcast: broadcastAll, notifyUser });
  const tournaments = new Tournaments(db, games, lobby, mod, {
    notifyUser,
    isOnline: (uid) => userStreams.has(uid),
    maintenance: () => site.maintenance(),
    announce: (actor, n) => site.send(actor, n),
  });

  // A new season: everyone's page picks up the new seasonal ratings.
  const seasons = new Seasons(db, mod, { onChange: (s) => broadcastAll('season', { season: s }) });

  // ------------------------------------------------------------- helpers

  const isSecure = (req) => req.socket.encrypted || (trustProxy && req.headers['x-forwarded-proto'] === 'https');
  const clientIp = (req) => (trustProxy && req.headers['x-forwarded-for']?.split(',')[0].trim()) || req.socket.remoteAddress || '?';

  function requireUser(ctx) {
    if (!ctx.user) throw new HttpError(401, 'Please log in first.');
    return ctx.user;
  }

  function meView(user) {
    if (!user) return { user: null };
    const active = games.activeGameFor(user.id);
    return {
      user: {
        id: user.id,
        username: user.username,
        bio: user.bio,
        createdAt: user.createdAt,
        ratings: getRatings(db, user.id),
        season: seasons.current(),
        activeGameId: active?.id ?? null,
        role: user.role,
        assist: user.assist,
        openReports: mod.openReportCount(user),
        unread: site.unreadCount(user),
        placed: !!db.prepare('SELECT placed FROM users WHERE id = ?').get(user.id)?.placed,
        look: games.looks.of(user.id),
      },
    };
  }

  function loadGame(id) {
    const g = games.get(id);
    if (!g) throw new HttpError(404, 'Game not found.');
    return g;
  }

  function openStream(req, res) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 2000\n\n');
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    ping.unref?.();
    req.on('close', () => clearInterval(ping));
  }

  // --------------------------------------------------------------- routes

  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, handler });
  };

  // auth
  route('GET', '/api/me', (ctx) => meView(ctx.user));

  route('POST', '/api/auth/register', async (ctx) => {
    if (!registerLimiter.check(ctx.ip)) throw new HttpError(429, 'Too many new accounts from here. Try again later.');
    const { username, password } = await ctx.body();
    validateUsername(username);
    validatePassword(password);
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
      throw new HttpError(409, 'That username is taken.');
    }
    const info = db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
      .run(username, hashPassword(password), Date.now());
    const token = createSession(db, Number(info.lastInsertRowid));
    ctx.setCookie(sessionCookie(token, isSecure(ctx.req)));
    ensureOwner(db, ownerName);
    const user = userFromRequest(db, { headers: { cookie: `rk_session=${token}` } });
    return meView(user);
  });

  route('POST', '/api/auth/login', async (ctx) => {
    if (!loginLimiter.check(ctx.ip)) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
    const { username, password } = await ctx.body();
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > 200) {
      throw new HttpError(400, 'Enter your username and password.');
    }
    const row = db.prepare('SELECT id, password_hash, banned_at, ban_reason FROM users WHERE username = ?').get(username);
    if (!row) { verifyDummy(password); throw new HttpError(401, 'Wrong username or password.'); }
    if (!verifyPassword(password, row.password_hash)) throw new HttpError(401, 'Wrong username or password.');
    if (row.banned_at) throw new HttpError(403, `This account has been banned. Reason: ${row.ban_reason || 'breaking the rules'}.`);
    const token = createSession(db, row.id);
    ctx.setCookie(sessionCookie(token, isSecure(ctx.req)));
    return meView(userFromRequest(db, { headers: { cookie: `rk_session=${token}` } }));
  });

  route('POST', '/api/auth/logout', (ctx) => {
    if (ctx.user) {
      lobby.cancelSeek(ctx.user.id);
      destroySession(db, ctx.user.token);
    }
    ctx.setCookie(clearCookie(isSecure(ctx.req)));
    return { ok: true };
  });

  route('POST', '/api/me/password', async (ctx) => {
    const user = requireUser(ctx);
    const { current, next } = await ctx.body();
    const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    if (typeof current !== 'string' || !verifyPassword(current, row.password_hash)) {
      throw new HttpError(400, 'Your current password is not right.');
    }
    validatePassword(next);
    db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), user.id);
    // sign out everywhere else
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(user.id, sha256(user.token));
    return { ok: true };
  });

  route('PATCH', '/api/me', async (ctx) => {
    const user = requireUser(ctx);
    const { bio } = await ctx.body();
    if (typeof bio !== 'string') throw new HttpError(400, 'Bad bio');
    db.prepare('UPDATE users SET bio = ? WHERE id = ?').run(bio.replace(/[\u0000-\u0009\u000b-\u001f]/g, '').slice(0, 300), user.id);
    return { ok: true };
  });

  // profiles
  route('GET', '/api/users/:name', (ctx) => {
    const row = db.prepare('SELECT id, username, bio, created_at, role, banned_at, games_played FROM users WHERE username = ?').get(ctx.params.name);
    if (!row) throw new HttpError(404, 'No player by that name.');
    const stats = db.prepare(`
      SELECT
        SUM(CASE WHEN (white_id = $id AND result = '1-0') OR (black_id = $id AND result = '0-1') THEN 1 ELSE 0 END) AS wins,
        SUM(CASE WHEN (white_id = $id AND result = '0-1') OR (black_id = $id AND result = '1-0') THEN 1 ELSE 0 END) AS losses,
        SUM(CASE WHEN result = '1/2-1/2' THEN 1 ELSE 0 END) AS draws,
        COUNT(*) AS total
      FROM games WHERE (white_id = $id OR black_id = $id) AND status = 'ended' AND bot_id IS NULL`).get({ $id: row.id });
    const botStats = db.prepare(`
      SELECT
        SUM(CASE WHEN (white_id = $id AND result = '1-0') OR (black_id = $id AND result = '0-1') THEN 1 ELSE 0 END) AS wins,
        COUNT(*) AS total
      FROM games WHERE (white_id = $id OR black_id = $id) AND bot_id IS NOT NULL`).get({ $id: row.id });
    const season = seasons.current();
    const hist = (key) => db.prepare('SELECT rating, at FROM rating_history WHERE user_id = ? AND category = ? ORDER BY at, id')
      .all(row.id, key).map((r) => ({ rating: r.rating, at: r.at }));
    const history = { alltime: hist('alltime'), season: hist(seasonKey(season.id)) };
    for (const old of ['bullet', 'blitz', 'rapid', 'computer']) history[old] = history.alltime; // for pages on old code
    // Past seasons this player took part in, best first.
    const pastSeasons = db.prepare(`SELECT s.id, s.name, r.rating, r.games, r.peak FROM ratings r
      JOIN seasons s ON r.category = 'season:' || s.id
      WHERE r.user_id = ? AND r.games > 0 AND s.id != ? ORDER BY s.id DESC LIMIT 12`).all(row.id, season.id);
    const active = games.activeGameFor(row.id);
    return {
      username: row.username,
      bio: row.bio,
      createdAt: row.created_at,
      ratings: getRatings(db, row.id),
      season,
      pastSeasons,
      stats: { wins: stats.wins || 0, losses: stats.losses || 0, draws: stats.draws || 0, total: stats.total || 0 },
      botStats: { wins: botStats.wins || 0, total: botStats.total || 0 },
      history,
      playingNow: active ? active.id : null,
      online: userStreams.has(row.id),
      role: row.role,
      banned: !!row.banned_at,
      look: games.looks.of(row.id),
      gamesPlayed: row.games_played,
      level: levelFor(row.games_played).level,
    };
  });

  route('GET', '/api/users/:name/games', (ctx) => {
    const row = db.prepare('SELECT id FROM users WHERE username = ?').get(ctx.params.name);
    if (!row) throw new HttpError(404, 'No player by that name.');
    const limit = Math.min(50, Math.max(1, parseInt(ctx.query.get('limit') || '20', 10) || 20));
    const before = parseInt(ctx.query.get('before') || '0', 10) || Number.MAX_SAFE_INTEGER;
    const filter = ctx.query.get('type');
    let extra = '';
    if (filter === 'computer') extra = 'AND bot_id IS NOT NULL';
    else if (filter === 'live') extra = 'AND bot_id IS NULL';
    const rows = db.prepare(`
      SELECT * FROM games WHERE (white_id = ? OR black_id = ?) AND status NOT IN ('aborted', 'cancelled') AND created_at < ? ${extra}
      ORDER BY created_at DESC LIMIT ?`).all(row.id, row.id, before, limit);
    return { games: rows.map((r) => games.summary(r, row.id)), more: rows.length === limit };
  });

  // ?pool=alltime, or ?pool=season (the current one) with an optional &season=<id>.
  route('GET', '/api/leaderboard', (ctx) => {
    const pool = ctx.query.get('pool') === 'alltime' ? 'alltime' : 'season';
    const current = seasons.current();
    let season = null;
    if (pool === 'season') {
      const id = parseInt(ctx.query.get('season') || '', 10);
      season = (id && seasons.list().find((x) => x.id === id)) || current;
    }
    const key = pool === 'alltime' ? 'alltime' : seasonKey(season.id);
    const rows = db.prepare(`
      SELECT u.id, u.username, r.rating, r.games, r.peak FROM ratings r JOIN users u ON u.id = r.user_id
      WHERE r.category = ? AND r.games > 0 AND u.banned_at IS NULL ORDER BY r.rating DESC, r.games DESC LIMIT 100`).all(key);
    return {
      pool, season, current, seasons: seasons.list(),
      players: rows.map(({ id, ...r }) => ({ ...r, look: games.looks.of(id) })),
    };
  });

  route('GET', '/api/seasons', () => ({ current: seasons.current(), seasons: seasons.list() }));
  route('POST', '/api/owner/season', async (ctx) => {
    const b = await ctx.body();
    if (b.action === 'rename') return { season: seasons.rename(ctx.user, b.name) };
    if (b.action === 'end-date') return { season: seasons.setEnd(ctx.user, Number(b.endsAt)) };
    if (b.action === 'end-now') {
      if (b.confirm !== true) throw new HttpError(400, 'Confirm to end the season now.');
      return { season: seasons.endNow(ctx.user) };
    }
    throw new HttpError(400, 'Unknown action');
  });

  route('GET', '/api/stats', () => {
    let playing = 0;
    for (const g of games.live.values()) if (g.status === 'active') playing++;
    const players = db.prepare('SELECT COUNT(*) AS n FROM users WHERE banned_at IS NULL').get().n;
    const played = db.prepare("SELECT COUNT(*) AS n FROM games WHERE status = 'ended'").get().n;
    return { online: userStreams.size, playing, players, played };
  });

  route('GET', '/api/bots', () => ({ bots: BOTS.map(({ id, name, rating, color, bio }) => ({ id, name, rating, color, bio })) }));
  route('GET', '/api/time-controls', () => ({ timeControls: TIME_CONTROLS }));

  // live games list
  route('GET', '/api/games/live', () => {
    const list = [];
    for (const g of games.live.values()) {
      if (g.status !== 'active' || g.moves.length < 2) continue;
      const s = games.state(g);
      list.push({ id: g.id, white: s.white, black: s.black, fen: s.fen, category: g.category,
        initialMs: g.initialMs, incrementMs: g.incrementMs, rated: g.rated, moves: g.moves.length,
        lastMove: g.moves[g.moves.length - 1] });
    }
    list.sort((a, b) => ((b.white.rating || 0) + (b.black.rating || 0)) - ((a.white.rating || 0) + (a.black.rating || 0)));
    return { games: list.slice(0, 24) };
  });

  route('GET', '/api/games/:id', (ctx) => {
    const g = loadGame(ctx.params.id);
    return { game: games.state(g), you: games.colorOf(g, ctx.user?.id), chat: games.colorOf(g, ctx.user?.id) ? games.chatHistory(g) : [] };
  });

  route('GET', '/api/games/:id/pgn', (ctx) => {
    const g = loadGame(ctx.params.id);
    const s = games.state(g);
    const d = new Date(g.createdAt);
    const pad = (n) => String(n).padStart(2, '0');
    const headers = {
      Event: g.bot ? 'Game vs computer' : g.rated ? `Rated ${g.category} game` : `Casual ${g.category} game`,
      Site: ctx.origin + '/game/' + g.id,
      Date: `${d.getUTCFullYear()}.${pad(d.getUTCMonth() + 1)}.${pad(d.getUTCDate())}`,
      White: s.white.username,
      Black: s.black.username,
      Result: s.result,
    };
    if (s.white.rating) headers.WhiteElo = s.white.rating;
    if (s.black.rating) headers.BlackElo = s.black.rating;
    if (g.initialMs) headers.TimeControl = `${g.initialMs / 1000}+${g.incrementMs / 1000}`;
    if (s.reason) headers.Termination = s.reason;
    const replayed = new Chess();
    for (const u of g.moves) replayed.move(u);
    ctx.raw = { type: 'application/x-chess-pgn; charset=utf-8', body: replayed.pgn(headers), filename: `rookery-${g.id}.pgn` };
  });

  route('GET', '/api/games/:id/events', (ctx) => {
    const g = loadGame(ctx.params.id);
    openStream(ctx.req, ctx.res);
    const watcher = { res: ctx.res, userId: ctx.user?.id ?? null };
    const remove = games.addWatcher(g.id, watcher);
    ctx.res.write(`event: state\ndata: ${JSON.stringify(games.state(games.get(g.id)))}\n\n`);
    ctx.req.on('close', remove);
    ctx.streaming = true;
  });

  const gameAction = (name, fn) => route('POST', `/api/games/:id/${name}`, async (ctx) => {
    const user = requireUser(ctx);
    const g = loadGame(ctx.params.id);
    if (!games.live.has(g.id)) {
      if (name === 'rematch') throw new HttpError(409, 'This game is too old for a rematch.');
      throw new HttpError(409, 'This game is over.');
    }
    const body = await ctx.body();
    const out = await fn(g, user, body, ctx);
    return { ok: true, ...(out || {}), game: games.state(g) };
  });

  gameAction('move', (g, user, body) => { games.move(g, user, body.uci, body.ply); });
  gameAction('resign', (g, user) => { games.resign(g, user); });
  gameAction('abort', (g, user) => { games.abort(g, user); });
  gameAction('draw', (g, user) => { games.offerDraw(g, user); });
  gameAction('draw/decline', (g, user) => { games.declineDraw(g, user); });
  gameAction('rematch', (g, user) => ({ rematchId: games.rematch(g, user) }));
  gameAction('chat', (g, user, body) => {
    if (user.muted) throw new HttpError(403, 'A moderator has turned off chat for your account.');
    if (!chatLimiter.check(String(user.id))) throw new HttpError(429, 'Slow down a little.');
    games.chat(g, user, body.text);
  });

  route('POST', '/api/bot-games', async (ctx) => {
    const user = requireUser(ctx);
    const body = await ctx.body();
    return games.recordBotGame(user, body);
  });

  // lobby
  route('GET', '/api/seeks', () => ({ seeks: lobby.publicSeeks() }));
  route('POST', '/api/seeks', async (ctx) => {
    const user = requireUser(ctx);
    if (!userStreams.has(user.id)) throw new HttpError(409, 'Connection not ready yet, try again in a second.');
    const { tc, rated, pool } = await ctx.body();
    return lobby.createSeek(user, tc, rated !== false, normalizePool(pool, 'any'));
  });
  route('DELETE', '/api/seeks', (ctx) => { lobby.cancelSeek(requireUser(ctx).id); return { ok: true }; });
  route('POST', '/api/seeks/:id/accept', (ctx) => lobby.acceptSeek(requireUser(ctx), ctx.params.id));

  route('POST', '/api/challenges', async (ctx) => {
    const user = requireUser(ctx);
    const body = await ctx.body();
    return { challenge: lobby.createChallenge(user, { tc: body.tc, rated: body.rated === true, color: body.color, pool: body.pool }) };
  });
  route('GET', '/api/challenges/:code', (ctx) => {
    const c = lobby.getChallenge(ctx.params.code);
    return { challenge: lobby.challengeView(c), mine: ctx.user?.id === c.userId };
  });
  route('POST', '/api/challenges/:code/accept', (ctx) => lobby.acceptChallenge(requireUser(ctx), ctx.params.code));
  route('DELETE', '/api/challenges/:code', (ctx) => { lobby.cancelChallenge(requireUser(ctx), ctx.params.code); return { ok: true }; });

  // personal event stream: pairing notifications and lobby updates
  // reports and moderation
  route('GET', '/api/report-reasons', () => ({ reasons: REPORT_REASONS }));
  route('POST', '/api/reports', async (ctx) => {
    const user = requireUser(ctx);
    if (!reportLimiter.check(String(user.id))) throw new HttpError(429, 'Slow down a little before sending another report.');
    mod.fileReport(user, await ctx.body());
    return { ok: true };
  });

  route('GET', '/api/mod/reports', (ctx) => ({ reports: mod.listReports(ctx.user, ctx.query.get('status') === 'closed' ? 'closed' : 'open') }));
  route('POST', '/api/mod/reports/:id/resolve', async (ctx) => { mod.resolveReport(ctx.user, ctx.params.id, await ctx.body()); return { ok: true }; });
  route('GET', '/api/mod/users', (ctx) => ({ users: mod.searchUsers(ctx.user, ctx.query.get('q')) }));
  route('GET', '/api/mod/users/:name', (ctx) => ({ user: mod.userDetail(ctx.user, ctx.params.name) }));
  route('POST', '/api/mod/users/:name/ban', async (ctx) => mod.ban(ctx.user, ctx.params.name, (await ctx.body()).reason));
  route('POST', '/api/mod/users/:name/unban', (ctx) => { mod.unban(ctx.user, ctx.params.name); return { ok: true }; });
  route('GET', '/api/mod/audit', (ctx) => ({ entries: mod.auditLog(ctx.user) }));
  route('POST', '/api/admin/users/:name/rating', async (ctx) => {
    const { category, rating } = await ctx.body();
    mod.setRating(ctx.user, ctx.params.name, category, rating);
    return { ok: true };
  });
  route('POST', '/api/admin/users/:name/role', async (ctx) => { mod.setRole(ctx.user, ctx.params.name, (await ctx.body()).role); return { ok: true }; });
  route('POST', '/api/mod/users/:name/mute', async (ctx) => { mod.setMuted(ctx.user, ctx.params.name, !!(await ctx.body()).muted); return { ok: true }; });
  route('POST', '/api/admin/users/:name/signout', (ctx) => { mod.signOutEverywhere(ctx.user, ctx.params.name); return { ok: true }; });
  route('POST', '/api/admin/users/:name/password', (ctx) => ({ password: mod.resetPassword(ctx.user, ctx.params.name) }));
  route('POST', '/api/admin/users/:name/rename', async (ctx) => ({ username: mod.rename(ctx.user, ctx.params.name, (await ctx.body()).username) }));
  route('POST', '/api/admin/users/:name/bio', async (ctx) => { mod.setBio(ctx.user, ctx.params.name, (await ctx.body()).bio); return { ok: true }; });
  route('POST', '/api/admin/users/:name/reset-ratings', (ctx) => { mod.resetRatings(ctx.user, ctx.params.name); return { ok: true }; });
  route('POST', '/api/owner/users/:name/delete', async (ctx) => { mod.deleteAccount(ctx.user, ctx.params.name, (await ctx.body()).confirm); return { ok: true }; });
  route('POST', '/api/owner/users/:name/assist', async (ctx) => { mod.setAssist(ctx.user, ctx.params.name, !!(await ctx.body()).enabled); return { ok: true }; });

  // site: banners, maintenance, notifications, closing games
  route('GET', '/api/site', () => site.publicView());
  route('POST', '/api/owner/banners', async (ctx) => site.addBanner(ctx.user, await ctx.body()));
  route('DELETE', '/api/owner/banners/:id', (ctx) => { site.removeBanner(ctx.user, ctx.params.id); return { ok: true }; });
  route('POST', '/api/owner/maintenance', async (ctx) => {
    const { on, message } = await ctx.body();
    site.setMaintenance(ctx.user, !!on, message);
    if (on) lobby.clearAll();
    return site.publicView();
  });
  route('GET', '/api/owner/games', (ctx) => {
    mod.require(ctx.user, 'owner');
    return { games: games.activeGames(), maintenance: site.maintenance() };
  });
  const closeReason = (r) => (typeof r === 'string' && r.trim() ? r.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 120) : 'closed by the site owner');
  route('POST', '/api/owner/games/close-all', async (ctx) => {
    mod.require(ctx.user, 'owner');
    const { reason, maintenance, message } = await ctx.body();
    // Pause first, so nobody starts a new game in the gap.
    if (maintenance) { site.setMaintenance(ctx.user, true, message || reason); lobby.clearAll(); }
    const why = closeReason(reason);
    const closed = games.closeAll(why);
    mod.log(ctx.user, 'close-all', null, { closed, reason: why });
    return { closed, maintenance: site.maintenance() };
  });
  route('POST', '/api/owner/games/:id/close', async (ctx) => {
    mod.require(ctx.user, 'owner');
    const why = closeReason((await ctx.body()).reason);
    if (!games.close(ctx.params.id, why)) throw new HttpError(409, 'That game is not in progress.');
    mod.log(ctx.user, 'close-game', null, { gameId: ctx.params.id, reason: why });
    return { ok: true };
  });
  route('GET', '/api/notifications', (ctx) => site.list(requireUser(ctx)));
  route('POST', '/api/notifications/read', (ctx) => { site.markRead(requireUser(ctx)); return { ok: true }; });
  route('GET', '/api/admin/notifications', (ctx) => ({ notifications: site.sent(ctx.user) }));
  route('POST', '/api/admin/notifications', async (ctx) => ({ notification: site.send(ctx.user, await ctx.body()) }));
  route('DELETE', '/api/admin/notifications/:id', (ctx) => { site.removeNotification(ctx.user, ctx.params.id); return { ok: true }; });

  // profile cosmetics
  route('GET', '/api/me/cosmetics', (ctx) => games.looks.mine(requireUser(ctx).id));
  route('POST', '/api/me/cosmetics', async (ctx) => games.looks.set(requireUser(ctx).id, await ctx.body()));

  // the owner hands out cosmetics
  route('GET', '/api/owner/users/:name/cosmetics', (ctx) => {
    mod.require(ctx.user, 'owner');
    const u = mod.userByName(ctx.params.name);
    return { grants: games.looks.grants(u.id) };
  });
  route('POST', '/api/owner/users/:name/cosmetics', async (ctx) => {
    mod.require(ctx.user, 'owner');
    const u = mod.userByName(ctx.params.name);
    const { slot, item, revoke } = await ctx.body();
    const it = revoke ? games.looks.revoke(u.id, String(slot), String(item)) : games.looks.grant(ctx.user.id, u.id, String(slot), String(item));
    mod.log(ctx.user, revoke ? 'cosmetic-revoke' : 'cosmetic-grant', u, { slot, item, name: it?.name ?? item });
    if (!revoke) notifyUser(u.id, 'gift', { slot, item, name: it.name });
    return { grants: games.looks.grants(u.id) };
  });

  // tournaments
  route('GET', '/api/tournaments', () => tournaments.list());
  route('POST', '/api/tournaments', async (ctx) => ({ tournament: tournaments.create(requireUser(ctx), await ctx.body()) }));
  route('GET', '/api/tournaments/:id', (ctx) => tournaments.detail(ctx.params.id, ctx.user));
  route('POST', '/api/tournaments/:id/join', (ctx) => tournaments.join(requireUser(ctx), ctx.params.id));
  route('POST', '/api/tournaments/:id/withdraw', (ctx) => tournaments.withdraw(requireUser(ctx), ctx.params.id));
  route('POST', '/api/tournaments/:id/ready', (ctx) => ({ ready: tournaments.markReady(requireUser(ctx), ctx.params.id) }));
  route('POST', '/api/tournaments/:id/start', (ctx) => { tournaments.startNow(ctx.user, ctx.params.id); return { ok: true }; });
  route('POST', '/api/tournaments/:id/cancel', (ctx) => { tournaments.cancel(ctx.user, ctx.params.id); return { ok: true }; });

  route('GET', '/api/events', (ctx) => {
    openStream(ctx.req, ctx.res);
    ctx.streaming = true;
    const user = ctx.user;
    if (!user) {
      anonStreams.add(ctx.res);
      ctx.req.on('close', () => anonStreams.delete(ctx.res));
      return;
    }
    let set = userStreams.get(user.id);
    if (!set) { set = new Set(); userStreams.set(user.id, set); }
    set.add(ctx.res);
    ctx.res.write(`event: seeks\ndata: ${JSON.stringify(lobby.publicSeeks())}\n\n`);
    ctx.req.on('close', () => {
      set.delete(ctx.res);
      if (!set.size) {
        userStreams.delete(user.id);
        // Drop the seek if the player does not come back quickly.
        const t = setTimeout(() => { if (!userStreams.has(user.id)) lobby.cancelSeek(user.id); }, 4000);
        t.unref?.();
      }
    });
  });

  // ---------------------------------------------------------------- static

  // The app shell names the build (code files are sent no-store, so they are
  // always fresh).
  const indexHtml = () => fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8')
    .replace('<script type="module" src="/js/app.js"></script>',
      // app.js keeps its plain URL: the views import it by that URL, and a
      // second URL would start a second copy of the whole app.
      `<meta name="rookery-build" content="${BUILD}">\n  <script type="module" src="/js/app.js"></script>`)
    .replace('href="/css/app.css"', `href="/css/app.css?v=${BUILD}"`);

  function serveStatic(req, res, pathname) {
    let decoded;
    try { decoded = decodeURIComponent(pathname); } catch { decoded = '/'; }
    if (decoded.includes('\0')) return false;
    for (const { prefix, dir } of STATIC_DIRS) {
      if (!decoded.startsWith(prefix)) continue;
      const rel = decoded.slice(prefix.length);
      const file = path.resolve(dir, '.' + path.sep + rel);
      if (!file.startsWith(dir + path.sep)) continue;
      let stat;
      try { stat = fs.statSync(file); } catch { continue; }
      if (!stat.isFile()) continue;
      const ext = path.extname(file).toLowerCase();
      // Vendored files carry their version in the name, so they never change.
      // The site's own code is never stored, so a browser can't keep running
      // an old copy after an upgrade (Safari reused cached modules).
      const cache = decoded.startsWith('/vendor/') ? 'public, max-age=31536000, immutable' : 'no-store';
      const etag = `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304, { ETag: etag, 'Cache-Control': cache, ...SECURITY_HEADERS });
        res.end();
        return true;
      }
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': cache,
        ETag: etag,
        ...SECURITY_HEADERS,
      });
      if (req.method === 'HEAD') res.end();
      else fs.createReadStream(file).pipe(res);
      return true;
    }
    return false;
  }

  // -------------------------------------------------------------- dispatch

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { error: 'Method not allowed' });
      if (serveStatic(req, res, pathname)) return;
      // SPA routes get the app shell; anything that looks like a file is a 404.
      if (path.extname(pathname)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
        return res.end('Not found');
      }
      const html = indexHtml();
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
      return res.end(html);
    }

    // CSRF: state-changing requests must carry our header, which a cross-site
    // form or image cannot set without a CORS preflight we never grant.
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-rookery'] !== '1') {
      return sendJson(res, 403, { error: 'Missing request header.' });
    }

    const cookies = [];
    const host = req.headers.host || 'localhost';
    const ctx = {
      req, res,
      query: url.searchParams,
      ip: clientIp(req),
      origin: `${isSecure(req) ? 'https' : 'http'}://${host}`,
      user: userFromRequest(db, req),
      params: {},
      body: () => readJson(req),
      setCookie: (c) => cookies.push(c),
      streaming: false,
      raw: null,
    };

    for (const r of routes) {
      if (r.method !== req.method && !(r.method === 'GET' && req.method === 'HEAD')) continue;
      const m = r.re.exec(pathname);
      if (!m) continue;
      r.keys.forEach((k, i) => { try { ctx.params[k] = decodeURIComponent(m[i + 1]); } catch { ctx.params[k] = m[i + 1]; } });
      const out = await r.handler(ctx);
      if (ctx.streaming) return;
      const extra = { ...SECURITY_HEADERS };
      if (cookies.length) extra['Set-Cookie'] = cookies;
      if (ctx.raw) {
        res.writeHead(200, {
          'Content-Type': ctx.raw.type,
          'Content-Disposition': `attachment; filename="${ctx.raw.filename}"`,
          'Cache-Control': 'no-store',
          ...extra,
        });
        return res.end(ctx.raw.body);
      }
      return sendJson(res, 200, out ?? { ok: true }, extra);
    }
    sendJson(res, 404, { error: 'Not found' });
  }

  const server = http.createServer((req, res) => {
    res.setHeader('X-Rookery-Build', BUILD);
    handle(req, res).catch((err) => {
      if (err instanceof HttpError) {
        if (!res.headersSent) sendJson(res, err.status, { error: err.message, ...err.extra });
        return;
      }
      log('error', err);
      if (!res.headersSent) sendJson(res, 500, { error: 'Something went wrong on our side.' });
      else res.end();
    });
  });

  server.on('close', () => {
    games.shutdown();
    placement.close();
    tournaments.stop();
    clearInterval(seasonTimer);
    for (const set of userStreams.values()) for (const r of set) r.end();
    for (const r of anonStreams) r.end();
    db.close();
  });

  // housekeeping: expired sessions, and bot games older than 12 hours.
  // Deleting a bot game keeps the rating it earned; only the game record goes.
  function sweepOld() {
    const now = Date.now();
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
    db.prepare('DELETE FROM games WHERE bot_id IS NOT NULL AND created_at < ?').run(now - BOT_GAME_TTL_MS);
  }
  sweepOld();
  const sweep = setInterval(sweepOld, 10 * 60000);
  sweep.unref();
  const seasonTimer = setInterval(() => seasons.tick(), 60000);
  seasonTimer.unref();

  server.closeAllStreams = () => {
    for (const set of games.watchers.values()) for (const w of set) w.res.end();
    for (const set of userStreams.values()) for (const r of set) r.end();
    for (const r of anonStreams) r.end();
  };

  return { server, db, games, lobby, mod, site, placement, tournaments, seasons, sweep: sweepOld };
}
