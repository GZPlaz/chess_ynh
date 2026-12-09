import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openDb } from './db.js';
import {
  hashPassword, verifyPassword, verifyDummy, validateUsername, validatePassword,
  createSession, sessionCookie, clearCookie, userFromRequest, destroySession,
} from './auth.js';
import { GameManager } from './games.js';
import { Lobby } from './lobby.js';
import { getRatings } from './ratings.js';
import { BOTS } from '../shared/bots.js';
import { Chess } from '../shared/chess.js';
import {
  HttpError, sendJson, readJson, RateLimiter, CATEGORIES, TIME_CONTROLS, sha256,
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
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
};
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; " +
    "worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};

export function createApp({ dbPath = ':memory:', trustProxy = false, log = () => {} } = {}) {
  const db = openDb(dbPath);
  const userStreams = new Map(); // userId -> Set<res>
  const anonStreams = new Set();
  const loginLimiter = new RateLimiter(20, 60000);
  const registerLimiter = new RateLimiter(6, 60 * 60000);
  const chatLimiter = new RateLimiter(20, 30000);

  function notifyUser(userId, event, data) {
    const set = userStreams.get(userId);
    if (!set) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of set) res.write(payload);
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
    },
  });
  const lobby = new Lobby(db, games, { notifyUser, broadcastSeeks });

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
        activeGameId: active?.id ?? null,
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
    const user = userFromRequest(db, { headers: { cookie: `rk_session=${token}` } });
    return meView(user);
  });

  route('POST', '/api/auth/login', async (ctx) => {
    if (!loginLimiter.check(ctx.ip)) throw new HttpError(429, 'Too many attempts. Wait a minute and try again.');
    const { username, password } = await ctx.body();
    if (typeof username !== 'string' || typeof password !== 'string' || password.length > 200) {
      throw new HttpError(400, 'Enter your username and password.');
    }
    const row = db.prepare('SELECT id, password_hash FROM users WHERE username = ?').get(username);
    if (!row) { verifyDummy(password); throw new HttpError(401, 'Wrong username or password.'); }
    if (!verifyPassword(password, row.password_hash)) throw new HttpError(401, 'Wrong username or password.');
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
    const row = db.prepare('SELECT id, username, bio, created_at FROM users WHERE username = ?').get(ctx.params.name);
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
    const history = {};
    for (const c of CATEGORIES) {
      history[c] = db.prepare('SELECT rating, at FROM rating_history WHERE user_id = ? AND category = ? ORDER BY at, id')
        .all(row.id, c).map((r) => ({ rating: r.rating, at: r.at }));
    }
    const active = games.activeGameFor(row.id);
    return {
      username: row.username,
      bio: row.bio,
      createdAt: row.created_at,
      ratings: getRatings(db, row.id),
      stats: { wins: stats.wins || 0, losses: stats.losses || 0, draws: stats.draws || 0, total: stats.total || 0 },
      botStats: { wins: botStats.wins || 0, total: botStats.total || 0 },
      history,
      playingNow: active ? active.id : null,
      online: userStreams.has(row.id),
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
      SELECT * FROM games WHERE (white_id = ? OR black_id = ?) AND status != 'aborted' AND created_at < ? ${extra}
      ORDER BY created_at DESC LIMIT ?`).all(row.id, row.id, before, limit);
    return { games: rows.map((r) => games.summary(r, row.id)), more: rows.length === limit };
  });

  route('GET', '/api/leaderboard', (ctx) => {
    const cat = ctx.query.get('category') || 'blitz';
    if (!CATEGORIES.includes(cat)) throw new HttpError(400, 'Unknown category');
    const rows = db.prepare(`
      SELECT u.username, r.rating, r.games, r.peak FROM ratings r JOIN users u ON u.id = r.user_id
      WHERE r.category = ? AND r.games > 0 ORDER BY r.rating DESC, r.games DESC LIMIT 100`).all(cat);
    return { category: cat, players: rows };
  });

  route('GET', '/api/stats', () => {
    let playing = 0;
    for (const g of games.live.values()) if (g.status === 'active') playing++;
    const players = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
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
    if (!chatLimiter.check(String(user.id))) throw new HttpError(429, 'Slow down a little.');
    games.chat(g, user, body.text);
  });

  route('POST', '/api/bot-games', async (ctx) => {
    const user = requireUser(ctx);
    const body = await ctx.body();
    const id = games.recordBotGame(user, body);
    return { id };
  });

  // lobby
  route('GET', '/api/seeks', () => ({ seeks: lobby.publicSeeks() }));
  route('POST', '/api/seeks', async (ctx) => {
    const user = requireUser(ctx);
    if (!userStreams.has(user.id)) throw new HttpError(409, 'Connection not ready yet, try again in a second.');
    const { tc, rated } = await ctx.body();
    return lobby.createSeek(user, tc, rated !== false);
  });
  route('DELETE', '/api/seeks', (ctx) => { lobby.cancelSeek(requireUser(ctx).id); return { ok: true }; });
  route('POST', '/api/seeks/:id/accept', (ctx) => lobby.acceptSeek(requireUser(ctx), ctx.params.id));

  route('POST', '/api/challenges', async (ctx) => {
    const user = requireUser(ctx);
    const body = await ctx.body();
    return { challenge: lobby.createChallenge(user, { tc: body.tc, rated: body.rated === true, color: body.color }) };
  });
  route('GET', '/api/challenges/:code', (ctx) => {
    const c = lobby.getChallenge(ctx.params.code);
    return { challenge: lobby.challengeView(c), mine: ctx.user?.id === c.userId };
  });
  route('POST', '/api/challenges/:code/accept', (ctx) => lobby.acceptChallenge(requireUser(ctx), ctx.params.code));
  route('DELETE', '/api/challenges/:code', (ctx) => { lobby.cancelChallenge(requireUser(ctx), ctx.params.code); return { ok: true }; });

  // personal event stream: pairing notifications and lobby updates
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

  const indexHtml = () => fs.readFileSync(path.join(ROOT, 'public', 'index.html'));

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
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache',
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
    for (const set of userStreams.values()) for (const r of set) r.end();
    for (const r of anonStreams) r.end();
    db.close();
  });

  // housekeeping: expired sessions
  const sweep = setInterval(() => {
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
  }, 3600000);
  sweep.unref();

  server.closeAllStreams = () => {
    for (const set of games.watchers.values()) for (const w of set) w.res.end();
    for (const set of userStreams.values()) for (const r of set) r.end();
    for (const r of anonStreams) r.end();
  };

  return { server, db, games, lobby };
}
