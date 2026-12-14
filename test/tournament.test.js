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


// White plays e4, Black plays e5, then `loser` resigns. Returns the game id.

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('admins create arena tournaments; ready players get paired and scored', async () => {
  const app = await start();
  try {
    const owner = client(app.base), a = client(app.base), b = client(app.base), c = client(app.base);
    await owner.call('POST', '/api/auth/register', { username: 'boss', password: 'password1' });
    await a.call('POST', '/api/auth/register', { username: 'anna', password: 'password1' });
    await b.call('POST', '/api/auth/register', { username: 'bert', password: 'password1' });
    await c.call('POST', '/api/auth/register', { username: 'cleo', password: 'password1' });

    let r = await a.call('POST', '/api/tournaments', { name: 'Nope', minutes: 3, increment: 2, duration: 30 });
    assert.equal(r.status, 403, 'players cannot create tournaments');
    r = await owner.call('POST', '/api/tournaments', { name: 'Friday Arena', minutes: 1.5, increment: 1, duration: 30, announce: true, description: 'Fast games!' });
    assert.equal(r.status, 200);
    const t = r.body.tournament;
    assert.equal(t.status, 'upcoming');
    assert.equal(t.category, 'bullet');
    r = await a.call('GET', '/api/notifications');
    assert.equal(r.body.notifications[0].link, `/tournament/${t.id}`);

    for (const p of [a, b]) { await p.listen(); await p.call('POST', `/api/tournaments/${t.id}/join`); }
    r = await a.call('GET', `/api/tournaments/${t.id}`);
    assert.equal(r.body.tournament.players, 2);
    assert.equal(r.body.me.joined, true);
    assert.equal(r.body.canManage, false);

    r = await a.call('POST', `/api/tournaments/${t.id}/start`);
    assert.equal(r.status, 403);
    await owner.call('POST', `/api/tournaments/${t.id}/start`);
    app.tournaments.tick();
    await wait(80);
    const paired = a.events.find((e) => e.ev === 'paired');
    assert.ok(paired, 'ready players are paired as soon as it starts');
    const gid = paired.data.gameId;
    r = await a.call('GET', `/api/games/${gid}`);
    assert.equal(r.body.game.tournamentId, t.id);
    assert.equal(r.body.game.rated, true);
    const white = r.body.game.white.username === 'anna' ? a : b;
    const black = white === a ? b : a;
    await white.call('POST', `/api/games/${gid}/move`, { uci: 'e2e4', ply: 0 });
    await black.call('POST', `/api/games/${gid}/move`, { uci: 'e7e5', ply: 1 });
    await black.call('POST', `/api/games/${gid}/resign`);

    r = await a.call('GET', `/api/tournaments/${t.id}`);
    const [first, second] = r.body.standings;
    assert.equal(first.username, white === a ? 'anna' : 'bert');
    assert.equal(first.score, 2);
    assert.equal(second.score, 0);
    assert.equal(first.sheet, '2');

    // after the game, players are paired again only when back on the tournament page
    app.tournaments.tick();
    assert.equal(a.events.filter((e) => e.ev === 'paired').length, 1);
    await a.call('POST', `/api/tournaments/${t.id}/ready`);
    await b.call('POST', `/api/tournaments/${t.id}/ready`);
    app.tournaments.tick();
    await wait(80);
    assert.equal(a.events.filter((e) => e.ev === 'paired').length, 2);

    // withdrawn players are not paired; the cancel button works
    await c.listen();
    await c.call('POST', `/api/tournaments/${t.id}/join`);
    await c.call('POST', `/api/tournaments/${t.id}/withdraw`);
    r = await c.call('GET', `/api/tournaments/${t.id}`);
    assert.equal(r.body.me.joined, false);
    await owner.call('POST', `/api/tournaments/${t.id}/cancel`);
    r = await owner.call('GET', '/api/tournaments');
    assert.equal(r.body.running.length, 0);
    r = await owner.call('GET', '/api/mod/audit');
    assert.ok(r.body.entries.some((e) => e.action === 'tournament-create'));
    for (const p of [a, b, c]) p.close();
  } finally {
    app.tournaments.stop();
    await app.stop();
  }
});

test('streaks double points', async () => {
  const app = await start();
  try {
    const o = client(app.base);
    await o.call('POST', '/api/auth/register', { username: 'boss', password: 'password1' });
    const r = await o.call('POST', '/api/tournaments', { name: 'Streaky', minutes: 3, increment: 0, duration: 20 });
    const tid = r.body.tournament.id;
    await o.call('POST', `/api/tournaments/${tid}/join`);
    const uid = app.db.prepare("SELECT id FROM users WHERE username = 'boss'").get().id;
    for (const s of [1, 1, 1, 0.5, 0, 1]) app.tournaments.score(tid, uid, s, true);
    const row = app.db.prepare('SELECT score, sheet FROM tournament_players WHERE user_id = ?').get(uid);
    assert.equal(row.sheet, '224202');
    assert.equal(row.score, 12);
  } finally {
    await app.stop();
  }
});

test('cosmetics unlock with games played; owner has everything; staff get tags', async () => {
  const app = await start();
  try {
    const owner = client(app.base), p = client(app.base), m = client(app.base);
    await owner.call('POST', '/api/auth/register', { username: 'boss', password: 'password1' });
    await p.call('POST', '/api/auth/register', { username: 'pia', password: 'password1' });
    await m.call('POST', '/api/auth/register', { username: 'mona', password: 'password1' });
    await owner.call('POST', '/api/admin/users/mona/role', { role: 'mod' });

    let r = await p.call('GET', '/api/me/cosmetics');
    assert.equal(r.body.games, 0);
    assert.equal(r.body.slots.find((s) => s.slot === 'nameColor').items.find((i) => i.id === 'sand').unlocked, false);
    r = await p.call('POST', '/api/me/cosmetics', { nameColor: 'sand' });
    assert.equal(r.status, 403);
    r = await p.call('POST', '/api/me/cosmetics', { nameColor: 'holo' });
    assert.equal(r.status, 403);
    r = await p.call('GET', '/api/me/cosmetics');
    assert.ok(r.body.slots.every((s) => s.items.every((i) => i.kind === 'level')), 'owner and special items are hidden from players');

    // finishing games unlocks more
    const moves = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
    for (let i = 0; i < 3; i++) await p.call('POST', '/api/bot-games', { botId: 'felix', color: 'b', moves, result: '0-1', reason: 'checkmate' });
    r = await p.call('POST', '/api/me/cosmetics', { nameColor: 'sand', avatar: 'walnut' });
    assert.equal(r.status, 200);
    assert.equal(r.body.games, 3);
    r = await p.call('GET', '/api/users/pia');
    assert.deepEqual(r.body.look, { nameColor: 'sand', avatar: 'walnut' });

    // owner: all unlocked, including the exclusive set
    r = await owner.call('GET', '/api/me/cosmetics');
    assert.ok(r.body.slots.every((s) => s.items.every((i) => i.unlocked)));
    r = await owner.call('POST', '/api/me/cosmetics', { nameColor: 'holo', frame: 'holo', flair: 'crown', banner: 'aurora', avatar: 'holo' });
    assert.equal(r.status, 200);
    r = await owner.call('GET', '/api/leaderboard?category=computer');
    r = await p.call('GET', '/api/users/boss');
    assert.equal(r.body.look.role, 'owner');
    assert.equal(r.body.look.nameColor, 'holo');

    r = await p.call('GET', '/api/users/mona');
    assert.equal(r.body.look.role, 'mod');
    r = await p.call('GET', '/api/me');
    assert.equal(r.body.user.look.role, undefined, 'players have no tag');

    // an owner who stops being owner loses the exclusive items
    app.db.prepare("UPDATE users SET role = 'admin' WHERE username = 'boss'").run();
    r = await p.call('GET', '/api/users/boss');
    assert.equal(r.body.look.nameColor, undefined);
    assert.equal(r.body.look.role, 'admin');
  } finally {
    await app.stop();
  }
});

test('swiss: rounds, byes, no repeat opponents, Buchholz, winner tag', async () => {
  const app = await start();
  try {
    const names = ['boss', 'ann', 'ben', 'cat', 'dan'];
    const cs = {};
    for (const n of names) { cs[n] = client(app.base); await cs[n].call('POST', '/api/auth/register', { username: n, password: 'password1' }); }
    let r = await cs.boss.call('POST', '/api/tournaments', { name: 'Swiss Cup', format: 'swiss', rounds: 3, minutes: 3, increment: 0 });
    assert.equal(r.status, 200);
    const tid = r.body.tournament.id;
    assert.equal(r.body.tournament.format, 'swiss');
    for (const n of names) await cs[n].call('POST', `/api/tournaments/${tid}/join`);
    app.tournaments.roundGapMs = 0;
    await cs.boss.call('POST', `/api/tournaments/${tid}/start`);
    const byName = (id) => app.db.prepare('SELECT username FROM users WHERE id = ?').get(id).username;
    const seen = new Set();
    for (let round = 1; round <= 3; round++) {
      app.tournaments.tick();
      const t = app.db.prepare('SELECT current_round FROM tournaments WHERE id = ?').get(tid);
      assert.equal(t.current_round, round);
      const pairs = app.db.prepare('SELECT * FROM tournament_pairings WHERE tournament_id = ? AND round = ?').all(tid, round);
      assert.equal(pairs.length, 3, 'two games and a bye');
      assert.equal(pairs.filter((p) => p.black_id == null).length, 1);
      for (const p of pairs.filter((x) => x.black_id)) {
        const key = [p.white_id, p.black_id].sort().join(':');
        assert.ok(!seen.has(key), 'nobody meets the same opponent twice');
        seen.add(key);
        // White wins every game
        await cs[byName(p.white_id)].call('POST', `/api/games/${p.game_id}/move`, { uci: 'e2e4', ply: 0 });
        await cs[byName(p.black_id)].call('POST', `/api/games/${p.game_id}/resign`);
      }
      app.tournaments.tick(); // notices the round is done
    }
    const byes = app.db.prepare('SELECT white_id FROM tournament_pairings WHERE tournament_id = ? AND black_id IS NULL').all(tid).map((p) => p.white_id);
    assert.equal(new Set(byes).size, 3, 'a different player gets each bye');
    app.tournaments.tick();
    r = await cs.ann.call('GET', `/api/tournaments/${tid}`);
    assert.equal(r.body.tournament.status, 'finished');
    const st = r.body.standings;
    assert.equal(st.reduce((a, p) => a + p.score, 0), 2 * 9, 'six games and three byes, a point each');
    assert.ok(st.every((p) => typeof p.buchholz === 'number'));
    assert.equal(r.body.tournament.winner, st[0].username);
    assert.deepEqual(Object.keys(r.body.pairings), ['1', '2', '3']);
    r = await cs.ann.call('GET', `/api/users/${st[0].username}`);
    assert.equal(r.body.look.wins, 1, 'the winner gets a trophy tag');
    // tournament games cannot be aborted
    r = await cs.ann.call('POST', '/api/tournaments', { name: 'x', minutes: 3, increment: 0, duration: 20 });
    assert.equal(r.status, 403);
  } finally {
    await app.stop();
  }
});

test('the owner grants cosmetics; rating tags follow established ratings', async () => {
  const app = await start();
  try {
    const owner = client(app.base), p = client(app.base);
    await owner.call('POST', '/api/auth/register', { username: 'boss', password: 'password1' });
    await p.call('POST', '/api/auth/register', { username: 'pia', password: 'password1' });
    await p.listen();
    let r = await p.call('POST', '/api/owner/users/boss/cosmetics', { slot: 'nameColor', item: 'holo' });
    assert.equal(r.status, 403);
    r = await owner.call('POST', '/api/owner/users/pia/cosmetics', { slot: 'nameColor', item: 'holo' });
    assert.equal(r.status, 200);
    await owner.call('POST', '/api/owner/users/pia/cosmetics', { slot: 'frame', item: 'champion' });
    r = await p.call('GET', '/api/me/cosmetics');
    const nc = r.body.slots.find((s) => s.slot === 'nameColor').items;
    assert.ok(nc.find((i) => i.id === 'holo' && i.unlocked && i.granted));
    assert.ok(!nc.find((i) => i.id === 'molten'), 'other owner items stay hidden');
    r = await p.call('POST', '/api/me/cosmetics', { nameColor: 'holo', frame: 'champion' });
    assert.equal(r.status, 200);
    await new Promise((res) => setTimeout(res, 50));
    assert.ok(p.events.some((e) => e.ev === 'gift'));
    r = await owner.call('POST', '/api/owner/users/pia/cosmetics', { slot: 'nameColor', item: 'holo', revoke: true });
    assert.equal(r.body.grants.length, 1);
    r = await p.call('GET', '/api/users/pia');
    assert.equal(r.body.look.nameColor, undefined, 'revoked: back to plain');
    assert.equal(r.body.look.frame, 'champion');

    // rating tags need an established rating
    const uid = app.db.prepare("SELECT id FROM users WHERE username = 'pia'").get().id;
    app.db.prepare("INSERT INTO ratings (user_id, category, rating, games, peak) VALUES (?, 'blitz', 2050, 5, 2050)").run(uid);
    r = await p.call('GET', '/api/users/pia');
    assert.equal(r.body.look.rank, undefined, 'five games is not enough');
    app.db.prepare("UPDATE ratings SET games = 12 WHERE user_id = ?").run(uid);
    r = await p.call('GET', '/api/users/pia');
    assert.equal(r.body.look.rank, 'master');
    await p.call('POST', '/api/me/cosmetics', { hideRatingTag: true });
    r = await p.call('GET', '/api/users/pia');
    assert.equal(r.body.look.rank, undefined, 'players can hide it');
    p.close();
  } finally {
    await app.stop();
  }
});
