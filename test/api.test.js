import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';

async function start() {
  const app = createApp({ dbPath: ':memory:' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  return { ...app, base, stop: () => new Promise((r) => { app.server.closeAllStreams(); app.server.closeAllConnections(); app.server.close(r); }) };
}

function client(base) {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-rookery': '1', cookie, ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json };
  };
  // Opens the personal event stream (needed before seeking) and collects events.
  const events = [];
  let controller;
  const listen = async () => {
    controller = new AbortController();
    const res = await fetch(base + '/api/events', { headers: { cookie }, signal: controller.signal });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value);
          let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
            const ev = /event: (.*)/.exec(chunk)?.[1];
            const data = /data: (.*)/.exec(chunk)?.[1];
            if (ev) events.push({ ev, data: JSON.parse(data) });
          }
        }
      } catch {}
    })();
    await new Promise((r) => setTimeout(r, 50));
  };
  return { call, listen, events, close: () => controller?.abort() };
}

test('accounts, pairing, a rated game and Elo', async () => {
  const app = await start();
  try {
    const a = client(app.base), b = client(app.base);
    let r = await a.call('POST', '/api/auth/register', { username: 'alice', password: 'correct horse' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.user.ratings.season.rating, 1200);
    r = await b.call('POST', '/api/auth/register', { username: 'ALICE', password: 'whatever123' });
    assert.equal(r.status, 409);
    r = await b.call('POST', '/api/auth/register', { username: 'bob', password: 'short' });
    assert.equal(r.status, 400);
    r = await b.call('POST', '/api/auth/register', { username: 'bob', password: 'longenough' });
    assert.equal(r.status, 200);

    // CSRF header required
    r = await a.call('POST', '/api/seeks', { tc: '5+0' }, { 'x-rookery': '' });
    assert.equal(r.status, 403);

    await a.listen(); await b.listen();
    r = await a.call('POST', '/api/seeks', { tc: '5+0', rated: true });
    assert.ok(r.body.seekId);
    r = await b.call('POST', '/api/seeks', { tc: '5+0', rated: true });
    const gameId = r.body.gameId;
    assert.ok(gameId, JSON.stringify(r.body));
    await new Promise((res) => setTimeout(res, 50));
    assert.ok(a.events.some((e) => e.ev === 'paired' && e.data.gameId === gameId));

    r = await a.call('GET', `/api/games/${gameId}`);
    const g = r.body.game;
    assert.equal(g.status, 'active');
    const white = r.body.you === 'w' ? a : b;
    const black = white === a ? b : a;

    // wrong turn, illegal move
    r = await black.call('POST', `/api/games/${gameId}/move`, { uci: 'e7e5', ply: 0 });
    assert.equal(r.status, 409);
    r = await white.call('POST', `/api/games/${gameId}/move`, { uci: 'e2e5', ply: 0 });
    assert.equal(r.status, 400);

    // cannot seek while playing
    r = await white.call('POST', '/api/seeks', { tc: '3+0' });
    assert.equal(r.status, 409);

    // Fool's mate: white loses
    const seq = [[white, 'f2f3'], [black, 'e7e5'], [white, 'g2g4'], [black, 'd8h4']];
    for (let i = 0; i < seq.length; i++) {
      r = await seq[i][0].call('POST', `/api/games/${gameId}/move`, { uci: seq[i][1], ply: i });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    }
    assert.equal(r.body.game.status, 'ended');
    assert.equal(r.body.game.result, '0-1');
    assert.equal(r.body.game.reason, 'checkmate');
    assert.deepEqual(r.body.game.sans, ['f3', 'e5', 'g4', 'Qh4#']);
    assert.equal(r.body.game.white.ratingDiff, -20);
    assert.equal(r.body.game.black.ratingDiff, 20);

    const whiteName = white === a ? 'alice' : 'bob';
    r = await a.call('GET', `/api/users/${whiteName}`);
    assert.equal(r.body.ratings.season.rating, 1180);
    assert.equal(r.body.stats.losses, 1);
    assert.equal(r.body.history.season.length, 2, 'where the season started them, then the game');

    r = await a.call('GET', '/api/leaderboard?pool=season');
    assert.equal(r.body.players.length, 2);
    assert.equal(r.body.players[0].rating, 1220);

    r = await a.call('GET', `/api/games/${gameId}/pgn`);
    assert.match(r.body, /1\. f3 e5 2\. g4 Qh4# 0-1/);

    // rematch: both ask, colors swap
    r = await a.call('POST', `/api/games/${gameId}/rematch`);
    assert.equal(r.body.rematchId, null);
    r = await b.call('POST', `/api/games/${gameId}/rematch`);
    const re = r.body.rematchId;
    assert.ok(re);
    r = await white.call('GET', `/api/games/${re}`);
    assert.equal(r.body.you, 'b');

    // draw by agreement in the rematch
    const w2 = black, b2 = white;
    await w2.call('POST', `/api/games/${re}/move`, { uci: 'e2e4', ply: 0 });
    await b2.call('POST', `/api/games/${re}/move`, { uci: 'e7e5', ply: 1 });
    r = await w2.call('POST', `/api/games/${re}/draw`);
    assert.equal(r.body.game.drawOffer, 'w');
    r = await b2.call('POST', `/api/games/${re}/draw`);
    assert.equal(r.body.game.result, '1/2-1/2');
    assert.equal(r.body.game.reason, 'agreement');

    // logout
    r = await a.call('POST', '/api/auth/logout');
    r = await a.call('GET', '/api/me');
    assert.equal(r.body.user, null);
    r = await a.call('POST', '/api/auth/login', { username: 'Alice', password: 'wrong password' });
    assert.equal(r.status, 401);
    r = await a.call('POST', '/api/auth/login', { username: 'Alice', password: 'correct horse' });
    assert.equal(r.body.user.username, 'alice');
    a.close(); b.close();
  } finally {
    await app.stop();
  }
});

test('challenge links, abort and resign', async () => {
  const app = await start();
  try {
    const a = client(app.base), b = client(app.base);
    await a.call('POST', '/api/auth/register', { username: 'carol', password: 'password1' });
    await b.call('POST', '/api/auth/register', { username: 'dave', password: 'password2' });
    await a.listen();
    let r = await a.call('POST', '/api/challenges', { tc: '10+0', color: 'white', rated: false });
    const code = r.body.challenge.code;
    r = await a.call('POST', `/api/challenges/${code}/accept`);
    assert.equal(r.status, 400);
    r = await b.call('POST', `/api/challenges/${code}/accept`);
    const id = r.body.gameId;
    r = await a.call('GET', `/api/games/${id}`);
    assert.equal(r.body.you, 'w');
    assert.equal(r.body.game.rated, false);
    assert.equal(r.body.game.category, 'rapid');
    r = await b.call('POST', `/api/games/${id}/abort`);
    assert.equal(r.body.game.status, 'aborted');

    r = await a.call('POST', '/api/challenges', { tc: '3+2', color: 'black', rated: true });
    r = await b.call('POST', `/api/challenges/${r.body.challenge.code}/accept`);
    const id2 = r.body.gameId;
    await b.call('POST', `/api/games/${id2}/move`, { uci: 'd2d4', ply: 0 });
    await a.call('POST', `/api/games/${id2}/move`, { uci: 'd7d5', ply: 1 });
    r = await a.call('POST', `/api/games/${id2}/chat`, { text: 'good luck <b>' });
    assert.equal(r.status, 200);
    r = await b.call('GET', `/api/games/${id2}`);
    assert.equal(r.body.chat[0].text, 'good luck <b>');
    r = await a.call('POST', `/api/games/${id2}/resign`);
    assert.equal(r.body.game.result, '1-0');
    assert.equal(r.body.game.reason, 'resignation');
    a.close();
  } finally {
    await app.stop();
  }
});

test('bot games are validated and stored', async () => {
  const app = await start();
  try {
    const a = client(app.base);
    await a.call('POST', '/api/auth/register', { username: 'erin', password: 'password1' });
    let r = await a.call('POST', '/api/bot-games', { botId: 'felix', color: 'b', moves: ['f2f3', 'e7e5', 'g2g4', 'd8h4'], result: '1-0', reason: 'resignation' });
    assert.equal(r.status, 200); // checkmate overrides the claimed result
    r = await a.call('GET', `/api/games/${r.body.id}`);
    assert.equal(r.body.game.result, '0-1');
    assert.equal(r.body.game.white.username, 'Felix');
    r = await a.call('POST', '/api/bot-games', { botId: 'felix', color: 'w', moves: ['e2e5'], result: '1-0', reason: 'resignation' });
    assert.equal(r.status, 400);
    r = await a.call('GET', '/api/users/erin/games');
    assert.equal(r.body.games.length, 1);
    r = await a.call('GET', '/api/users/erin');
    assert.equal(r.body.botStats.wins, 1);
  } finally {
    await app.stop();
  }
});

test('the app shell loads the app once, under the URL the views import', async () => {
  const app = await start();
  try {
    const res = await fetch(app.base + '/play');
    const page = await res.text();
    // A second URL for app.js (say with ?v=) starts a second copy of the app: two screens.
    assert.equal((page.match(/<script[^>]*src="\/js\/app\.js"/g) || []).length, 1);
    assert.doesNotMatch(page, /app\.js\?/);
    assert.match(page, /<meta name="rookery-build" content="[0-9a-f]{12}">/);
    assert.ok(res.headers.get('x-rookery-build'));
    const js = await fetch(app.base + '/js/app.js');
    assert.equal(js.headers.get('cache-control'), 'no-store');
  } finally {
    await app.stop();
  }
});

test('static files and path traversal', async () => {
  const app = await start();
  try {
    let res = await fetch(app.base + '/shared/chess.js');
    assert.equal(res.status, 200);
    res = await fetch(app.base + '/shared/..%2fserver%2fapp.js');
    assert.notEqual(res.status, 200);
    res = await fetch(app.base + '/..%2f..%2fetc%2fpasswd');
    assert.equal(res.status, 404);
  } finally {
    await app.stop();
  }
});

test('bot games can be rated, in the pool the player picks', async () => {
  const app = await start();
  try {
    const a = client(app.base);
    await a.call('POST', '/api/auth/register', { username: 'fern', password: 'password1' });
    const scholar = ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7'];
    let r = await a.call('POST', '/api/bot-games', { botId: 'felix', color: 'w', moves: scholar, result: '1-0', reason: 'checkmate', rated: true });
    assert.equal(r.body.rated, true);
    assert.ok(r.body.ratingDiff > 0 && r.body.ratingDiff < 10, `beating an 850 bot from 1200 is worth little: ${r.body.ratingDiff}`);
    r = await a.call('GET', '/api/me');
    assert.equal(r.body.user.ratings.season.games, 1);
    assert.equal(r.body.user.ratings.alltime.games, 0, 'the other rating is untouched');
    // a second rated game inside a minute is recorded as casual
    r = await a.call('POST', '/api/bot-games', { botId: 'felix', color: 'w', moves: scholar, result: '1-0', reason: 'checkmate', rated: true });
    assert.equal(r.body.rated, false);
    // hints make a game casual
    app.db.prepare('UPDATE games SET ended_at = ended_at - 120000').run();
    r = await a.call('POST', '/api/bot-games', { botId: 'felix', color: 'w', moves: scholar, result: '1-0', reason: 'checkmate', rated: true, hints: 1 });
    assert.equal(r.body.rated, false);
    r = await a.call('POST', '/api/bot-games', { botId: 'archivist', color: 'w', moves: scholar.slice(0, 6), result: '0-1', reason: 'resignation', rated: true });
    assert.equal(r.body.rated, true);
    assert.ok(r.body.ratingDiff <= 0 && r.body.ratingDiff > -10, 'losing to the strongest bot costs little');
    r = await a.call('GET', '/api/leaderboard?pool=season');
    assert.equal(r.body.players[0].username, 'fern');
  } finally {
    await app.stop();
  }
});
