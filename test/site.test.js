import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.js';

async function start() {
  const app = createApp({ dbPath: ':memory:', placementMs: 60 });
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


// White plays e4, Black plays e5, then `loser` resigns. Returns the game id.

const OPERA = ['e2e4', 'e7e5', 'g1f3', 'd7d6', 'd2d4', 'c8g4', 'd4e5', 'g4f3', 'd1f3', 'd6e5', 'f1c4', 'g8f6', 'f3b3', 'd8e7',
  'b1c3', 'c7c6', 'c1g5', 'b7b5', 'c3b5', 'c6b5', 'c4b5', 'b8d7', 'e1c1', 'a8d8', 'd1d7', 'd8d7', 'h1d1', 'e7e6', 'b5d7',
  'f6d7', 'b3b8', 'd7b8', 'd1d8'];

async function waitFor(fn, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

test('the first rated game places a new player by how well they played', async () => {
  const app = await start();
  try {
    const morphy = client(app.base), duke = client(app.base), quick = client(app.base);
    await morphy.call('POST', '/api/auth/register', { username: 'owner1', password: 'password1' }); // first account is the owner
    await morphy.call('POST', '/api/auth/register', { username: 'morphy', password: 'password1' });
    await duke.call('POST', '/api/auth/register', { username: 'duke', password: 'password1' });
    await quick.call('POST', '/api/auth/register', { username: 'quick', password: 'password1' });
    let r = await morphy.call('GET', '/api/me');
    assert.equal(r.body.user.placed, false);
    await morphy.listen();

    // Too short to judge: stays unplaced.
    const scholar = ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7'];
    r = await quick.call('POST', '/api/bot-games', { botId: 'felix', color: 'w', moves: scholar, result: '1-0', reason: 'checkmate', rated: true });
    assert.equal(r.body.rated, true);

    r = await morphy.call('POST', '/api/bot-games', { botId: 'felix', color: 'w', moves: OPERA, result: '1-0', reason: 'checkmate', rated: true });
    assert.equal(r.body.rated, true);
    await duke.call('POST', '/api/bot-games', { botId: 'felix', color: 'b', moves: OPERA, result: '0-1', reason: 'checkmate', rated: true });

    const m = await waitFor(async () => { const x = (await morphy.call('GET', '/api/me')).body.user; return x.placed && x; });
    const d = await waitFor(async () => { const x = (await duke.call('GET', '/api/me')).body.user; return x.placed && x; });
    assert.ok(m.ratings.computer.rating > d.ratings.computer.rating + 300, `${m.ratings.computer.rating} vs ${d.ratings.computer.rating}`);
    assert.ok(m.ratings.computer.rating >= 1500, `Morphy plays well: ${m.ratings.computer.rating}`);
    assert.equal(m.ratings.blitz.rating, m.ratings.computer.rating, 'unplayed categories start from the placement too');
    assert.equal(m.ratings.blitz.games, 0);
    assert.equal(m.ratings.computer.games, 1);
    const ev = morphy.events.find((e) => e.ev === 'placed');
    assert.equal(ev?.data.rating, m.ratings.computer.rating);

    await new Promise((res) => setTimeout(res, 200));
    r = await quick.call('GET', '/api/me');
    assert.equal(r.body.user.placed, false, 'a 4-move game is too short to judge');
    morphy.close();
  } finally {
    await app.stop();
  }
});

test('banners, notifications, closing games and maintenance', async () => {
  const app = await start();
  try {
    const owner = client(app.base), admin = client(app.base), a = client(app.base), b = client(app.base), anon = client(app.base);
    await owner.call('POST', '/api/auth/register', { username: 'boss', password: 'password1' });
    await admin.call('POST', '/api/auth/register', { username: 'adam', password: 'password1' });
    await a.call('POST', '/api/auth/register', { username: 'alice', password: 'password1' });
    await b.call('POST', '/api/auth/register', { username: 'bobby', password: 'password1' });
    await owner.call('POST', '/api/admin/users/adam/role', { role: 'admin' });

    // banners: owner only, links checked, public to read
    let r = await admin.call('POST', '/api/owner/banners', { text: 'hi' });
    assert.equal(r.status, 403);
    r = await owner.call('POST', '/api/owner/banners', { text: 'Bad link', link: 'javascript:alert(1)' });
    assert.equal(r.status, 400);
    r = await owner.call('POST', '/api/owner/banners', { text: 'Tournament on Saturday!', kind: 'success', link: '/leaderboard', hours: 2 });
    assert.equal(r.status, 200);
    const bannerId = r.body.id;
    r = await anon.call('GET', '/api/site');
    assert.equal(r.body.banners.length, 1);
    assert.equal(r.body.banners[0].link, '/leaderboard');
    assert.equal(r.body.maintenance, null);

    // notifications: admins can send, players cannot
    await a.listen();
    r = await a.call('POST', '/api/admin/notifications', { to: 'everyone', title: 'x' });
    assert.equal(r.status, 403);
    r = await admin.call('POST', '/api/admin/notifications', { to: 'alice', title: 'Welcome', body: 'Glad you are here.' });
    assert.equal(r.status, 200);
    r = await owner.call('POST', '/api/admin/notifications', { to: 'everyone', title: 'Update tonight', link: 'https://example.org/notes' });
    assert.equal(r.status, 200);
    r = await a.call('GET', '/api/me');
    assert.equal(r.body.user.unread, 2);
    r = await b.call('GET', '/api/notifications');
    assert.deepEqual(r.body.notifications.map((n) => n.title), ['Update tonight'], 'private notices stay private');
    await new Promise((res) => setTimeout(res, 50));
    assert.equal(a.events.filter((e) => e.ev === 'notification').length, 2);
    await a.call('POST', '/api/notifications/read');
    r = await a.call('GET', '/api/me');
    assert.equal(r.body.user.unread, 0);
    r = await admin.call('GET', '/api/admin/notifications');
    assert.equal(r.body.notifications.length, 2);

    // closing one game: no result, no rating change
    let c = await a.call('POST', '/api/challenges', { tc: '3+2', color: 'white', rated: true });
    c = await b.call('POST', `/api/challenges/${c.body.challenge.code}/accept`);
    const g1 = c.body.gameId;
    await a.call('POST', `/api/games/${g1}/move`, { uci: 'e2e4', ply: 0 });
    await b.call('POST', `/api/games/${g1}/move`, { uci: 'e7e5', ply: 1 });
    r = await admin.call('GET', '/api/owner/games');
    assert.equal(r.status, 403);
    r = await owner.call('GET', '/api/owner/games');
    assert.equal(r.body.games.length, 1);
    r = await owner.call('POST', `/api/owner/games/${g1}/close`, { reason: 'testing' });
    assert.equal(r.status, 200);
    r = await a.call('GET', `/api/games/${g1}`);
    assert.equal(r.body.game.status, 'aborted');
    assert.equal(r.body.game.result, '*');
    r = await a.call('GET', '/api/me');
    assert.equal(r.body.user.ratings.blitz.games, 0);

    // close everything and pause new games
    c = await a.call('POST', '/api/challenges', { tc: '3+2', color: 'white', rated: false });
    c = await b.call('POST', `/api/challenges/${c.body.challenge.code}/accept`);
    r = await owner.call('POST', '/api/owner/games/close-all', { reason: 'Updating the site', maintenance: true, message: 'Back in 10 minutes' });
    assert.equal(r.body.closed, 1);
    assert.equal(r.body.maintenance, 'Back in 10 minutes');
    r = await a.call('POST', '/api/challenges', { tc: '3+2' });
    assert.equal(r.status, 503);
    r = await anon.call('GET', '/api/site');
    assert.equal(r.body.maintenance, 'Back in 10 minutes');
    r = await owner.call('POST', '/api/owner/maintenance', { on: false });
    assert.equal(r.body.maintenance, null);
    r = await a.call('POST', '/api/challenges', { tc: '3+2' });
    assert.equal(r.status, 200);

    r = await owner.call('DELETE', `/api/owner/banners/${bannerId}`);
    assert.equal(r.status, 200);
    r = await anon.call('GET', '/api/site');
    assert.equal(r.body.banners.length, 0);
    r = await owner.call('GET', '/api/mod/audit');
    const actions = r.body.entries.map((e) => e.action);
    for (const x of ['banner-add', 'banner-remove', 'notify', 'close-game', 'close-all', 'maintenance-on', 'maintenance-off']) assert.ok(actions.includes(x), x);
    a.close();
  } finally {
    await app.stop();
  }
});
