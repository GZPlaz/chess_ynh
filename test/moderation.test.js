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
async function playRated(white, black, loser) {
  let r = await white.call('POST', '/api/challenges', { tc: '3+2', color: 'white', rated: true, pool: 'season' });
  r = await black.call('POST', `/api/challenges/${r.body.challenge.code}/accept`);
  const id = r.body.gameId;
  await white.call('POST', `/api/games/${id}/move`, { uci: 'e2e4', ply: 0 });
  await black.call('POST', `/api/games/${id}/move`, { uci: 'e7e5', ply: 1 });
  if (loser) await loser.call('POST', `/api/games/${id}/resign`);
  return id;
}

const blitz = async (c) => (await c.call('GET', '/api/me')).body.user.ratings.season;

test('reports, bans, refunds, roles, ratings and engine assist', async () => {
  const app = await start();
  try {
    const owner = client(app.base), alice = client(app.base), bob = client(app.base), carl = client(app.base), mia = client(app.base);
    let r = await owner.call('POST', '/api/auth/register', { username: 'olive', password: 'password0' });
    assert.equal(r.body.user.role, 'owner', 'first account becomes owner');
    for (const [c, n] of [[alice, 'alice'], [bob, 'bob'], [carl, 'carl'], [mia, 'mia']]) {
      r = await c.call('POST', '/api/auth/register', { username: n, password: `password-${n}` });
      assert.equal(r.body.user.role, 'user');
    }

    // alice beats bob and loses to carl; then starts a game with bob that is still going
    const g1 = await playRated(alice, bob, bob);
    const g2 = await playRated(carl, alice, alice);
    assert.equal((await blitz(bob)).rating, 1180);
    assert.equal((await blitz(carl)).rating, 1221);
    const live = await playRated(alice, bob, null);

    // reports
    r = await bob.call('POST', '/api/reports', { username: 'alice', reason: 'cheating', details: 'too accurate', gameId: g1 });
    assert.equal(r.status, 200);
    r = await bob.call('POST', '/api/reports', { username: 'alice', reason: 'abuse' });
    assert.equal(r.status, 409, 'one open report per pair');
    r = await bob.call('POST', '/api/reports', { username: 'bob', reason: 'other' });
    assert.equal(r.status, 400);
    r = await bob.call('POST', '/api/reports', { username: 'alice', reason: 'nonsense' });
    assert.equal(r.status, 400);
    r = await carl.call('POST', '/api/reports', { username: 'alice', reason: 'abuse', gameId: 'notagame' });
    assert.equal(r.status, 200);

    // plain users cannot see the desk
    r = await mia.call('GET', '/api/mod/reports');
    assert.equal(r.status, 403);
    r = await owner.call('POST', '/api/admin/users/mia/role', { role: 'mod' });
    assert.equal(r.status, 200);
    r = await mia.call('GET', '/api/mod/reports');
    assert.equal(r.body.reports.length, 2);
    assert.equal(r.body.reports[0].gameId, g1);
    assert.equal(r.body.reports[1].gameId, null, 'unknown game ids are dropped');
    assert.equal((await mia.call('GET', '/api/me')).body.user.openReports, 2);

    // mods cannot touch ratings, roles or people above them
    r = await mia.call('POST', '/api/admin/users/bob/rating', { category: 'season', rating: 2000 });
    assert.equal(r.status, 403);
    r = await mia.call('POST', '/api/mod/users/olive/ban', { reason: 'x' });
    assert.equal(r.status, 403);
    r = await mia.call('GET', '/api/mod/users/alice');
    assert.equal(r.body.user.can.ban, true);
    assert.equal(r.body.user.can.rating, false);
    assert.equal(r.body.user.assist, undefined, 'mods do not see engine assist');

    // ban through a report
    const reportId = (await mia.call('GET', '/api/mod/reports')).body.reports[0].id;
    r = await mia.call('POST', `/api/mod/reports/${reportId}/resolve`, { action: 'ban', note: 'engine' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal((await mia.call('GET', '/api/mod/reports')).body.reports.length, 0, 'ban closes all open reports');

    // opponents get their rating back and the game no longer counts
    assert.deepEqual(await blitz(bob), { rating: 1200, games: 0, peak: 1200 });
    const c = await blitz(carl);
    assert.equal(c.rating, 1200);
    assert.equal(c.games, 0);
    for (const id of [g1, g2, live]) {
      r = await bob.call('GET', `/api/games/${id}`);
      assert.equal(r.body.game.status, 'cancelled', id);
      assert.equal(r.body.game.reason, 'player banned');
    }
    r = await bob.call('GET', '/api/me');
    assert.equal(r.body.user.activeGameId, null, 'the live game was cancelled');
    r = await bob.call('GET', '/api/users/bob/games');
    assert.equal(r.body.games.length, 0, 'cancelled games are hidden from history');

    // alice is signed out and cannot sign back in
    r = await alice.call('GET', '/api/me');
    assert.equal(r.body.user, null);
    r = await alice.call('POST', '/api/auth/login', { username: 'alice', password: 'password-alice' });
    assert.equal(r.status, 403);
    assert.match(r.body.error, /engine/);
    r = await bob.call('GET', '/api/users/alice');
    assert.equal(r.body.banned, true);
    r = await bob.call('GET', '/api/leaderboard?pool=season');
    assert.deepEqual(r.body.players, [], 'banned players leave the leaderboard and refunded games no longer count');

    // banning twice fails; unban restores login only
    r = await mia.call('POST', '/api/mod/users/alice/ban', { reason: 'again' });
    assert.equal(r.status, 409);
    r = await mia.call('POST', '/api/mod/users/alice/unban');
    assert.equal(r.status, 200);
    r = await alice.call('POST', '/api/auth/login', { username: 'alice', password: 'password-alice' });
    assert.equal(r.status, 200);
    r = await alice.call('GET', `/api/games/${g1}`);
    assert.equal(r.body.game.status, 'cancelled');

    // admins: ratings and appointing mods, but not admins
    await owner.call('POST', '/api/admin/users/carl/role', { role: 'admin' });
    r = await carl.call('POST', '/api/admin/users/bob/rating', { category: 'season', rating: 1650 });
    assert.equal(r.status, 200);
    assert.equal((await blitz(bob)).rating, 1650);
    r = await carl.call('POST', '/api/admin/users/bob/rating', { category: 'season', rating: 99999 });
    assert.equal(r.status, 400);
    r = await carl.call('POST', '/api/admin/users/bob/rating', { category: 'chess960', rating: 1500 });
    assert.equal(r.status, 400);
    r = await carl.call('POST', '/api/admin/users/mia/role', { role: 'admin' });
    assert.equal(r.status, 403);
    r = await carl.call('POST', '/api/admin/users/olive/rating', { category: 'season', rating: 900 });
    assert.equal(r.status, 403, 'admins cannot edit the owner');
    r = await carl.call('POST', '/api/admin/users/mia/role', { role: 'user' });
    assert.equal(r.status, 200);
    r = await mia.call('GET', '/api/mod/reports');
    assert.equal(r.status, 403);

    // engine assist is the owner's switch alone
    r = await carl.call('POST', '/api/owner/users/bob/assist', { enabled: true });
    assert.equal(r.status, 403);
    r = await owner.call('POST', '/api/owner/users/bob/assist', { enabled: true });
    assert.equal(r.status, 200);
    assert.equal((await bob.call('GET', '/api/me')).body.user.assist, true);
    r = await carl.call('GET', '/api/mod/users/bob');
    assert.equal(r.body.user.assist, true);
    assert.equal(r.body.user.can.assist, false);

    // audit log: assist entries are for the owner's eyes
    const ownerLog = (await owner.call('GET', '/api/mod/audit')).body.entries.map((e) => e.action);
    const adminLog = (await carl.call('GET', '/api/mod/audit')).body.entries.map((e) => e.action);
    assert.ok(ownerLog.includes('assist'));
    assert.ok(!adminLog.includes('assist'));
    assert.ok(adminLog.includes('ban') && adminLog.includes('unban') && adminLog.includes('set rating'));
  } finally {
    await app.stop();
  }
});

test('OWNER_USERNAME picks the owner', async () => {
  const app = createApp({ dbPath: ':memory:', ownerName: 'zed' });
  await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const a = client(base), z = client(base);
    let r = await a.call('POST', '/api/auth/register', { username: 'first', password: 'password1' });
    assert.equal(r.body.user.role, 'owner');
    r = await z.call('POST', '/api/auth/register', { username: 'zed', password: 'password2' });
    assert.equal(r.body.user.role, 'owner');
    r = await a.call('GET', '/api/me');
    assert.equal(r.body.user.role, 'admin', 'the stand-in owner steps down to admin');
  } finally {
    app.server.closeAllConnections();
    await new Promise((r) => app.server.close(r));
  }
});

test('advanced account controls and bot game clean-up', async () => {
  const app = await start();
  try {
    const owner = client(app.base), admin = client(app.base), mod = client(app.base), pat = client(app.base), quinn = client(app.base);
    await owner.call('POST', '/api/auth/register', { username: 'olga', password: 'password0' });
    for (const [c, n] of [[admin, 'adam'], [mod, 'moe'], [pat, 'pat'], [quinn, 'quinn']]) {
      await c.call('POST', '/api/auth/register', { username: n, password: `password-${n}` });
    }
    await owner.call('POST', '/api/admin/users/adam/role', { role: 'admin' });
    await owner.call('POST', '/api/admin/users/moe/role', { role: 'mod' });

    // mute: mods may, and chat is refused
    let r = await mod.call('POST', '/api/mod/users/pat/mute', { muted: true });
    assert.equal(r.status, 200);
    r = await pat.call('POST', '/api/challenges', { tc: '5+0', color: 'white', rated: false });
    r = await quinn.call('POST', `/api/challenges/${r.body.challenge.code}/accept`);
    const gid = r.body.gameId;
    r = await pat.call('POST', `/api/games/${gid}/chat`, { text: 'hi' });
    assert.equal(r.status, 403);
    await quinn.call('POST', `/api/games/${gid}/abort`);

    // account controls are for admins
    r = await mod.call('POST', '/api/admin/users/pat/signout');
    assert.equal(r.status, 403);
    r = await admin.call('POST', '/api/admin/users/olga/password');
    assert.equal(r.status, 403, 'nobody touches the owner');

    // password reset signs out and the temporary password works
    r = await admin.call('POST', '/api/admin/users/pat/password');
    const temp = r.body.password;
    assert.match(temp, /^.{4}-.{4}-.{4}$/);
    assert.equal((await pat.call('GET', '/api/me')).body.user, null);
    r = await pat.call('POST', '/api/auth/login', { username: 'pat', password: 'password-pat' });
    assert.equal(r.status, 401);
    r = await pat.call('POST', '/api/auth/login', { username: 'pat', password: temp });
    assert.equal(r.status, 200);

    // rename, bio, sign out
    r = await admin.call('POST', '/api/admin/users/pat/rename', { username: 'quinn' });
    assert.equal(r.status, 409);
    r = await admin.call('POST', '/api/admin/users/pat/rename', { username: 'patricia' });
    assert.equal(r.status, 200);
    assert.equal((await pat.call('GET', '/api/me')).body.user.username, 'patricia');
    await admin.call('POST', '/api/admin/users/patricia/bio', { bio: '' });
    r = await admin.call('POST', '/api/admin/users/patricia/signout');
    assert.equal((await pat.call('GET', '/api/me')).body.user, null);

    // rating reset
    await admin.call('POST', '/api/admin/users/quinn/rating', { category: 'season', rating: 1900 });
    r = await admin.call('POST', '/api/admin/users/quinn/reset-ratings');
    assert.equal(r.status, 200);
    assert.equal((await quinn.call('GET', '/api/me')).body.user.ratings.season.rating, 1200);

    // delete: owner only, with typed confirmation
    r = await admin.call('POST', '/api/owner/users/quinn/delete', { confirm: 'quinn' });
    assert.equal(r.status, 403);
    r = await owner.call('POST', '/api/owner/users/quinn/delete', { confirm: 'quin' });
    assert.equal(r.status, 400);
    r = await owner.call('POST', '/api/owner/users/quinn/delete', { confirm: 'quinn' });
    assert.equal(r.status, 200);
    r = await owner.call('GET', '/api/users/quinn');
    assert.equal(r.status, 404);
    const log = (await owner.call('GET', '/api/mod/audit')).body.entries;
    assert.ok(log.some((e) => e.action === 'delete account' && e.target === 'quinn'));

    // bot games are swept after 12 hours; the rating they earned stays
    await admin.call('POST', '/api/bot-games', { botId: 'felix', color: 'w', moves: ['e2e4', 'e7e5', 'f1c4', 'b8c6', 'd1h5', 'g8f6', 'h5f7'], result: '1-0', reason: 'checkmate', rated: true });
    const before = (await admin.call('GET', '/api/me')).body.user.ratings.season;
    app.db.prepare('UPDATE games SET created_at = created_at - 13 * 3600000 WHERE bot_id IS NOT NULL').run();
    app.sweep();
    r = await admin.call('GET', '/api/users/adam/games?type=computer');
    assert.equal(r.body.games.length, 0);
    assert.deepEqual((await admin.call('GET', '/api/me')).body.user.ratings.season, before);
  } finally {
    await app.stop();
  }
});
