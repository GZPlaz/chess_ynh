import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.js';
import { openDb } from '../server/db.js';
import { currentSeason, resolvePool, Seasons } from '../server/seasons.js';
import { getRatings } from '../server/ratings.js';
import { Moderation } from '../server/moderation.js';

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


// White plays e4, Black plays e5, then `loser` resigns. Returns the game id.

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('pool resolution: same pool, either, and dynamic games', () => {
  const p = (pool, alltime, season) => ({ pool, ratings: { alltime, season } });
  assert.deepEqual(resolvePool(p('alltime', 1500, 1300), p('alltime', 1200, 1200)), { pool: 'alltime', dynamic: false });
  assert.deepEqual(resolvePool(p('any', 1500, 1300), p('season', 1200, 1200)), { pool: 'season', dynamic: false });
  assert.deepEqual(resolvePool(p('alltime', 1200, 1200), p('any', 1500, 1300)), { pool: 'alltime', dynamic: false });
  // asked for different pools: the one where they are closest
  assert.deepEqual(resolvePool(p('alltime', 1500, 1300), p('season', 1200, 1200)), { pool: 'season', dynamic: true });
  assert.deepEqual(resolvePool(p('season', 1250, 1600), p('alltime', 1200, 1200)), { pool: 'alltime', dynamic: true });
  assert.deepEqual(resolvePool(p('any', 1200, 1200), p('any', 1200, 1200)), { pool: 'season', dynamic: true }, 'a tie goes to the season');
});

test('seasons follow the quarters and the owner can rename, move or end one', () => {
  const db = openDb(':memory:');
  const feb = Date.UTC(2027, 1, 10);
  const s1 = currentSeason(db, feb);
  assert.equal(s1.name, 'Winter 2027');
  assert.equal(s1.startsAt, Date.UTC(2027, 0, 1));
  assert.equal(s1.endsAt, Date.UTC(2027, 3, 1));
  assert.equal(currentSeason(db, feb + 86400000).id, s1.id, 'same season all quarter');
  const s2 = currentSeason(db, Date.UTC(2027, 3, 1));
  assert.equal(s2.name, 'Spring 2027');
  assert.notEqual(s2.id, s1.id);

  // owner controls
  let now = Date.UTC(2027, 4, 1);
  db.prepare("INSERT INTO users (username, password_hash, created_at, role) VALUES ('boss', 'x', 0, 'owner'), ('pete', 'x', 0, 'user')").run();
  const mod = new Moderation(db, { cancelForBan() {} }, { removeUser() {} }, {});
  const boss = mod.userByName('boss'), pete = mod.userByName('pete');
  const changes = [];
  const seasons = new Seasons(db, mod, { now: () => now, onChange: (s) => changes.push(s) });
  assert.throws(() => seasons.rename(pete, 'Mine'), /permission/);
  assert.equal(seasons.rename(boss, '  Season  of the Rook ').name, 'Season of the Rook');
  assert.throws(() => seasons.setEnd(boss, now + 60000), /hour/);
  assert.equal(seasons.setEnd(boss, Date.UTC(2027, 5, 15)).endsAt, Date.UTC(2027, 5, 15));
  const next = seasons.endNow(boss);
  assert.equal(next.startsAt, now);
  assert.equal(next.endsAt, Date.UTC(2027, 6, 1), 'runs to the next quarter');
  assert.equal(changes.length, 1);
  now = Date.UTC(2027, 5, 25);
  const late = seasons.endNow(boss);
  assert.equal(late.endsAt, Date.UTC(2027, 9, 1), 'too short a season runs on a quarter more');
  assert.match(late.name, /Summer 2027/);
  assert.equal(seasons.list().length, 4);
  db.close();
});

test('old speed ratings merge into one all-time rating', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rookery-')), 'old.db');
  let db = openDb(file);
  db.prepare("INSERT INTO users (id, username, password_hash, created_at) VALUES (1, 'old', 'x', 0), (2, 'new', 'x', 0)").run();
  const ins = db.prepare('INSERT INTO ratings (user_id, category, rating, games, peak) VALUES (?, ?, ?, ?, ?)');
  ins.run(1, 'bullet', 1500, 10, 1550);
  ins.run(1, 'blitz', 1650, 4, 1700);
  ins.run(1, 'rapid', 1900, 0, 1900); // never played: ignored
  db.prepare(`INSERT INTO games (id, white_id, black_id, initial_ms, increment_ms, rated, category, status, created_at)
    VALUES ('g1', 1, 2, 60000, 0, 1, 'bullet', 'ended', 0)`).run();
  db.exec('ALTER TABLE games DROP COLUMN rating_key; ALTER TABLE games DROP COLUMN pool; ALTER TABLE games DROP COLUMN dynamic;');
  db.close();
  db = openDb(file);
  assert.deepEqual({ ...db.prepare("SELECT rating, games, peak FROM ratings WHERE user_id = 1 AND category = 'alltime'").get() },
    { rating: 1650, games: 14, peak: 1700 });
  assert.equal(db.prepare("SELECT 1 FROM ratings WHERE user_id = 2 AND category = 'alltime'").get(), undefined);
  assert.equal(db.prepare("SELECT rating_key FROM games WHERE id = 'g1'").get().rating_key, 'alltime');
  const r = getRatings(db, 1);
  assert.equal(r.alltime.rating, 1650);
  assert.equal(r.season.rating, 1425, 'the season starts as a soft reset, halfway back to 1200');
  assert.equal(r.season.games, 0);
  db.close();
});

test('seeks for different ratings meet in a dynamic game; leaderboards per pool', async () => {
  const app = await start();
  try {
    const a = client(app.base), b = client(app.base), c = client(app.base);
    await a.call('POST', '/api/auth/register', { username: 'owen', password: 'password1' });
    await b.call('POST', '/api/auth/register', { username: 'ada', password: 'password1' });
    await c.call('POST', '/api/auth/register', { username: 'beau', password: 'password1' });
    await a.listen(); await b.listen(); await c.listen();
    // ada is strong all-time, so she starts the season ahead too; owen is new
    const ada = app.db.prepare("SELECT id FROM users WHERE username = 'ada'").get().id;
    app.db.prepare("INSERT INTO ratings (user_id, category, rating, games, peak) VALUES (?, 'alltime', 1500, 40, 1500)").run(ada);
    app.db.prepare('UPDATE users SET placed = 1').run();

    let r = await b.call('POST', '/api/seeks', { tc: '3+2', rated: true, pool: 'alltime' });
    assert.ok(r.body.seekId);
    r = await a.call('GET', '/api/seeks');
    assert.equal(r.body.seeks[0].pool, 'alltime');
    assert.equal(r.body.seeks[0].rating, 1500);
    r = await a.call('POST', '/api/seeks', { tc: '3+2', rated: true, pool: 'season' });
    const id = r.body.gameId;
    assert.ok(id, 'different pools still pair');
    r = await a.call('GET', `/api/games/${id}`);
    assert.equal(r.body.game.pool, 'season', 'closer in the season: 1350 vs 1200 beats 1500 vs 1200');
    assert.equal(r.body.game.dynamic, true);
    assert.ok(r.body.game.season);
    const w = r.body.game.white.username === 'owen' ? a : b, bl = w === a ? b : a;
    await w.call('POST', `/api/games/${id}/move`, { uci: 'e2e4', ply: 0 });
    await bl.call('POST', `/api/games/${id}/move`, { uci: 'e7e5', ply: 1 });
    r = await b.call('POST', `/api/games/${id}/resign`, {});
    assert.equal(r.status, 200);
    r = await a.call('GET', '/api/me');
    assert.equal(r.body.user.ratings.season.games, 1);
    assert.ok(r.body.user.ratings.season.rating > 1200, 'owen won the seasonal game');
    assert.equal(r.body.user.ratings.alltime.games, 0, 'all-time untouched');
    assert.ok(r.body.user.season.name);

    r = await a.call('GET', '/api/leaderboard?pool=season');
    assert.deepEqual(r.body.players.map((p) => p.username).sort(), ['ada', 'owen']);
    assert.equal(r.body.season.id, r.body.current.id);
    r = await a.call('GET', '/api/leaderboard?pool=alltime');
    assert.deepEqual(r.body.players.map((p) => p.username), ['ada']);

    // same pool: not dynamic; 'any' takes the other's pool
    await c.call('POST', '/api/seeks', { tc: '5+0', rated: true, pool: 'alltime' });
    r = await a.call('POST', '/api/seeks', { tc: '5+0', rated: true, pool: 'any' });
    r = await a.call('GET', `/api/games/${r.body.gameId}`);
    assert.equal(r.body.game.pool, 'alltime');
    assert.equal(r.body.game.dynamic, false);

    // the owner ends the season: a fresh one, everyone told
    const owner = a; // owen registered first
    r = await owner.call('POST', '/api/owner/season', { action: 'end-now' });
    assert.equal(r.status, 400, 'needs confirming');
    const before = (await owner.call('GET', '/api/seasons')).body.current;
    r = await owner.call('POST', '/api/owner/season', { action: 'end-now', confirm: true });
    assert.equal(r.status, 200);
    assert.notEqual(r.body.season.id, before.id);
    await wait(80);
    assert.ok(c.events.some((e) => e.ev === 'season'));
    r = await c.call('POST', '/api/owner/season', { action: 'rename', name: 'Mine' });
    assert.equal(r.status, 403);
    r = await a.call('GET', '/api/leaderboard?pool=season');
    assert.equal(r.body.players.length, 0, 'the new season starts empty');
    r = await a.call('GET', `/api/leaderboard?pool=season&season=${before.id}`);
    assert.equal(r.body.players.length, 2, 'past seasons stay viewable');
    r = await a.call('GET', '/api/users/owen');
    assert.equal(r.body.pastSeasons[0].id, before.id);
    a.close(); b.close(); c.close();
  } finally {
    await app.stop();
  }
});
