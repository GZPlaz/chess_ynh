// Moderation desk: open reports, player lookup, site messages and the audit log.
// What each button does is checked again on the server; the page only
// hides controls the signed-in account is not allowed to use.

import { get, post, del } from '../api.js';
import { html, raw, el, icon, avatar, timeAgo, toast, modal, copyText, CATEGORY_NAMES, POOL_NAMES } from '../dom.js';
import { store, navigate, isStaff, refreshMe } from '../app.js';
import { gameRow } from './profile.js';
import { COSMETICS, SLOTS } from '/shared/cosmetics.js';

const ROLE_NAMES = { user: 'Player', mod: 'Moderator', admin: 'Admin', owner: 'Owner' };
const RATED = ['alltime', 'season'];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default async function modView(root, { query }) {
  if (!isStaff(store.me)) {
    root.append(el(html`<div class="page page-narrow empty-state"><h1>Staff only</h1>
      <p>This page is for moderators and admins.</p><a class="btn" href="/">Back to the start</a></div>`));
    return;
  }
  const me = store.me;
  const isAdmin = me.role === 'admin' || me.role === 'owner';
  const isOwner = me.role === 'owner';
  let tab = query.get('user') ? 'users' : query.get('tab') === 'site' && isAdmin ? 'site' : 'reports';
  let reportStatus = 'open';

  const page = el(html`<div class="page mod">
    <div class="page-title row between">
      <h1>${icon('shield', 22)} Moderation</h1>
      <span class="role-badge role-${me.role}">${ROLE_NAMES[me.role]}</span>
    </div>
    <div class="tabs mod-tabs">
      <button data-tab="reports">Reports <span class="badge" hidden></span></button>
      <button data-tab="users">Players</button>
      ${isAdmin ? html`<button data-tab="site">Site</button>` : ''}
      <button data-tab="audit">Log</button>
    </div>
    <div class="mod-body"></div>
  </div>`);
  root.append(page);
  const body = page.querySelector('.mod-body');
  const badge = page.querySelector('.badge');

  function setTab(t) {
    tab = t;
    page.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    if (t === 'reports') showReports();
    else if (t === 'users') showUsers(query.get('user'));
    else if (t === 'site') showSite();
    else showAudit();
  }
  page.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { query.delete('user'); setTab(b.dataset.tab); }; });

  // ---------------------------------------------------------------- reports

  async function showReports() {
    body.innerHTML = String(html`<div class="row between row-wrap report-bar">
      <div class="seg"><button data-s="open">Open</button><button data-s="closed">Closed</button></div>
      <span class="small faint">Oldest first. Banning a player closes every open report about them.</span>
    </div><div class="reports"><div class="empty-state small">Loading…</div></div>`);
    body.querySelectorAll('[data-s]').forEach((b) => {
      b.classList.toggle('on', b.dataset.s === reportStatus);
      b.onclick = () => { reportStatus = b.dataset.s; showReports(); };
    });
    let list;
    try { ({ reports: list } = await get(`/api/mod/reports?status=${reportStatus}`)); } catch (e) { toast(e.message, 'error'); return; }
    if (tab !== 'reports') return;
    if (reportStatus === 'open') { badge.hidden = !list.length; badge.textContent = list.length; }
    const box = body.querySelector('.reports');
    if (!list.length) {
      box.innerHTML = String(html`<div class="empty-state">${reportStatus === 'open' ? 'Nothing waiting. Nice and quiet.' : 'No closed reports yet.'}</div>`);
      return;
    }
    box.innerHTML = list.map((r) => String(html`<div class="report card" data-id="${r.id}">
      <div class="row between">
        <div class="row" style="gap:10px">
          ${avatar(r.target, 34)}
          <div>
            <a href="/mod?user=${encodeURIComponent(r.target)}" data-user="${r.target}"><strong>${r.target}</strong></a>
            ${r.targetBanned ? html`<span class="role-badge role-banned">banned</span>` : ''}
            ${r.openAgainst > 1 ? html`<span class="pill">${r.openAgainst} open reports</span>` : ''}
            <div class="small muted">${r.reasonText} · reported by <a href="/u/${r.reporter}">${r.reporter}</a> · ${timeAgo(r.createdAt)}</div>
          </div>
        </div>
        ${r.gameId ? html`<a class="btn btn-sm" href="/game/${r.gameId}">${icon('eye', 15)} Game</a>` : ''}
      </div>
      ${r.details ? html`<blockquote>${r.details}</blockquote>` : ''}
      ${r.status === 'open' ? html`<div class="row report-actions">
        <input class="input grow" placeholder="Note for the log (optional)" maxlength="500">
        <button class="btn" data-act="dismiss">Dismiss</button>
        <button class="btn btn-danger" data-act="ban" ${r.targetBanned ? 'disabled' : ''}>Ban ${r.target}</button>
      </div>` : html`<div class="small faint report-closed">${r.status === 'banned' ? 'Player banned' : 'Dismissed'} by ${r.resolver || '?'} ${r.resolvedAt ? timeAgo(r.resolvedAt) : ''}${r.resolution ? html` · “${r.resolution}”` : ''}</div>`}
    </div>`)).join('');
    box.onclick = async (e) => {
      const u = e.target.closest('[data-user]');
      if (u) { e.preventDefault(); query.set('user', u.dataset.user); history.replaceState(null, '', `/mod?user=${encodeURIComponent(u.dataset.user)}`); setTab('users'); return; }
      const b = e.target.closest('[data-act]');
      if (!b) return;
      const card = b.closest('.report');
      const note = card.querySelector('input').value;
      const r = list.find((x) => String(x.id) === card.dataset.id);
      if (b.dataset.act === 'ban' && !(await confirmBan(r.target))) return;
      b.disabled = true;
      try {
        await post(`/api/mod/reports/${card.dataset.id}/resolve`, { action: b.dataset.act, note });
        toast(b.dataset.act === 'ban' ? `${r.target} is banned. Their games were cancelled.` : 'Report dismissed.', 'good');
        refreshMe().catch(() => {});
        showReports();
      } catch (err) { toast(err.message, 'error'); b.disabled = false; }
    };
  }

  function confirmDialog(title, text, yes) {
    return new Promise((resolve) => {
      let answered = false;
      const box = el(html`<div><h2>${title}</h2><p>${text}</p>
        <div class="row" style="justify-content:flex-end;margin-top:14px">
          <button class="btn btn-ghost" data-no>Cancel</button><button class="btn btn-danger" data-yes>${yes}</button>
        </div></div>`);
      const m = modal(box, { onClose: () => { if (!answered) resolve(false); } });
      box.querySelector('[data-no]').onclick = () => m.close();
      box.querySelector('[data-yes]').onclick = () => { answered = true; resolve(true); m.close(); };
    });
  }

  function confirmBan(name) {
    return new Promise((resolve) => {
      let answered = false;
      const box = el(html`<div><h2>Ban ${name}?</h2>
        <p>They are signed out at once and cannot log in again. Every game they played is cancelled,
          and opponents get back the rating they lost against them (or give back what they won).</p>
        <p class="small faint">You can unban later, but cancelled games and rating refunds stay as they are.</p>
        <div class="row" style="justify-content:flex-end;margin-top:14px">
          <button class="btn btn-ghost" data-no>Cancel</button><button class="btn btn-danger" data-yes>Ban ${name}</button>
        </div></div>`);
      const m = modal(box, { onClose: () => { if (!answered) resolve(false); } });
      box.querySelector('[data-no]').onclick = () => m.close();
      box.querySelector('[data-yes]').onclick = () => { answered = true; resolve(true); m.close(); };
    });
  }

  // ------------------------------------------------------------------ users

  async function showUsers(initial) {
    body.innerHTML = String(html`<div class="mod-users">
      <div class="card card-flush user-search">
        <form class="card-head"><input class="input" type="search" placeholder="Find a player" aria-label="Find a player" value="${initial || ''}"></form>
        <ul class="list user-results"></ul>
      </div>
      <div class="user-detail"><div class="card empty-state small">Pick a player to see their record and the tools you have.</div></div>
    </div>`);
    const form = body.querySelector('form');
    const input = form.querySelector('input');
    const results = body.querySelector('.user-results');
    let timer;
    async function search() {
      try {
        const { users } = await get(`/api/mod/users?q=${encodeURIComponent(input.value.trim())}`);
        results.innerHTML = users.length ? users.map((u) => String(html`<li><a class="rowlink" href="/mod?user=${encodeURIComponent(u.username)}" data-name="${u.username}">
          ${avatar(u.username, 24)} <span class="grow">${u.username}</span>
          ${u.role !== 'user' ? html`<span class="role-badge role-${u.role}">${ROLE_NAMES[u.role]}</span>` : ''}
          ${u.banned ? html`<span class="role-badge role-banned">banned</span>` : ''}
          ${u.openReports ? html`<span class="pill">${u.openReports}</span>` : ''}</a></li>`)).join('')
          : '<li class="empty">Nobody by that name.</li>';
      } catch (e) { toast(e.message, 'error'); }
    }
    input.oninput = () => { clearTimeout(timer); timer = setTimeout(search, 180); };
    form.onsubmit = (e) => { e.preventDefault(); search(); };
    results.onclick = (e) => {
      const a = e.target.closest('[data-name]');
      if (!a) return;
      e.preventDefault();
      history.replaceState(null, '', `/mod?user=${encodeURIComponent(a.dataset.name)}`);
      showDetail(a.dataset.name);
    };
    search();
    if (initial) showDetail(initial);
  }

  async function showDetail(name) {
    const box = body.querySelector('.user-detail');
    if (!box) return;
    let u;
    try { ({ user: u } = await get(`/api/mod/users/${encodeURIComponent(name)}`)); } catch (e) {
      box.innerHTML = String(html`<div class="card empty-state small">${e.message}</div>`);
      return;
    }
    const isMe = u.username === me.username;
    box.innerHTML = String(html`<div class="stack">
      <div class="card">
        <div class="row" style="gap:14px">
          ${avatar(u.username, 52)}
          <div class="grow">
            <h2 style="margin:0"><a href="/u/${u.username}">${u.username}</a>
              <span class="role-badge role-${u.role}">${ROLE_NAMES[u.role]}</span>
              ${u.banned ? html`<span class="role-badge role-banned">banned</span>` : ''}</h2>
            <div class="small muted">Joined ${new Date(u.createdAt).toLocaleDateString()} · ${plural(u.gamesPlayed, 'game')} against people</div>
          </div>
        </div>
        ${u.banned ? html`<div class="notice notice-bad" style="margin-top:12px">Banned ${timeAgo(u.bannedAt)}: ${u.banReason}</div>` : ''}
        <div class="ratings" style="margin-top:14px">${RATED.map((c) => html`<div class="rcard">
          <div class="label">${icon(c, 14)} ${POOL_NAMES[c]}</div>
          <div class="rnum num">${u.ratings[c].rating}</div>
          <div class="rmeta num">${u.ratings[c].games} games · best ${u.ratings[c].peak}</div></div>`)}
        </div>
      </div>

      ${u.can.ban || u.can.unban ? html`<div class="card">
        <h3>${u.banned ? 'Lift the ban' : 'Ban'}</h3>
        ${u.can.ban ? html`<form class="row" data-form="ban">
          <input class="input grow" name="reason" maxlength="500" placeholder="Reason, shown to them when they try to log in" required>
          <button class="btn btn-danger">Ban and cancel games</button></form>
          <p class="small faint" style="margin:8px 0 0">Cancels all their games and reverses the rating opponents won or lost against them.</p>`
        : html`<div class="row"><span class="grow small muted">Unbanning lets them log in again. Cancelled games stay cancelled.</span>
          <button class="btn" data-act="unban">Unban</button></div>`}
      </div>` : ''}

      ${u.can.rating ? html`<div class="card">
        <h3>Ratings</h3>
        <form class="row row-wrap" data-form="rating">
          <select class="input" name="category" style="width:auto">${RATED.map((c) => html`<option value="${c}">${POOL_NAMES[c]}${c === 'season' ? ' (this season)' : ''}</option>`)}</select>
          <input class="input num" name="rating" type="number" min="100" max="3500" step="1" style="width:110px" value="${u.ratings.alltime.rating}">
          <button class="btn">Set rating</button>
        </form>
        <p class="small faint" style="margin:8px 0 0">Sets the rating outright. The change is logged and shows up on their rating chart.</p>
      </div>` : ''}

      ${u.can.role || u.can.assist ? html`<div class="card">
        <h3>Account</h3>
        ${u.can.role ? html`<form class="row" data-form="role">
          <span class="grow">Role</span>
          <select class="input" name="role" style="width:auto">${u.can.roles.map((r) => html`<option value="${r}" ${r === u.role ? 'selected' : ''}>${ROLE_NAMES[r]}</option>`)}</select>
          <button class="btn">Save</button></form>` : ''}
        ${u.can.assist ? html`<div class="row assist-row">
          <span class="grow">Engine assist <span class="small faint">· shows this player the engine's top move during their games, against people and bots</span></span>
          <button class="btn ${u.assist ? 'btn-danger' : ''}" data-act="assist">${u.assist ? 'Turn off' : 'Turn on'}</button></div>` : ''}
      </div>` : u.assist ? html`<div class="card small muted">${icon('bulb', 15)} The owner has turned on engine assist for this account.</div>` : ''}

      ${u.can.mute || u.can.account ? html`<div class="card advanced">
        <h3>Account controls</h3>
        ${u.can.mute ? html`<div class="ctl">
          <div class="grow"><b>Chat</b><div class="small faint">${u.muted ? 'Muted: they cannot send chat messages in games.' : 'They can chat in their games.'}</div></div>
          <button class="btn" data-act="mute">${u.muted ? 'Unmute' : 'Mute chat'}</button></div>` : ''}
        ${u.can.account ? html`
        <div class="ctl">
          <div class="grow"><b>Sessions</b><div class="small faint">${u.sessions ? `${plural(u.sessions, 'active session')}, last login ${timeAgo(u.lastLogin)}` : 'Not logged in anywhere.'}</div></div>
          <button class="btn" data-act="signout" ${u.sessions ? '' : 'disabled'}>Sign out everywhere</button></div>
        <div class="ctl">
          <div class="grow"><b>Password</b><div class="small faint">Sets a temporary password and signs them out. Give it to them privately.</div></div>
          <button class="btn" data-act="password">Reset password</button></div>
        <form class="ctl" data-form="rename">
          <div class="grow"><b>Username</b><div class="small faint">Their games and ratings move with them.</div></div>
          <input class="input" name="username" value="${u.username}" maxlength="20" style="width:170px" required>
          <button class="btn">Rename</button></form>
        <form class="ctl ctl-stack" data-form="bio">
          <div class="row between"><b>Bio</b><button class="btn btn-sm">Save bio</button></div>
          <input class="input" name="bio" value="${u.bio}" maxlength="300" placeholder="Empty">
        </form>
        <div class="ctl">
          <div class="grow"><b>Ratings</b><div class="small faint">Back to 1200 in every category, with the rating history cleared.</div></div>
          <button class="btn btn-danger" data-act="reset-ratings">Reset all ratings</button></div>` : ''}
      </div>` : ''}

      ${me.role === 'owner' && !isMe ? html`<div class="card gifts">
        <h3>${icon('star', 16)} Cosmetics</h3>
        <p class="small faint" style="margin-top:0">Give ${u.username} any cosmetic, including prizes and pieces of your own collection. They can wear it from their Customise page.</p>
        <div class="gift-list small muted">Loading…</div>
        <form class="row row-wrap" data-form="gift" style="margin-top:10px">
          <select class="input" name="slot" style="width:auto">${SLOTS.map((sl) => html`<option value="${sl}">${COSMETICS[sl].label}</option>`)}</select>
          <select class="input grow" name="item"></select>
          <button class="btn">Give</button>
        </form>
      </div>` : ''}

      ${u.can.remove ? html`<div class="card danger-zone">
        <h3>Delete account</h3>
        <p class="small muted">Cancels their games, gives opponents their rating back, and removes the account for good. Their old games stay, shown as “(deleted)”. This cannot be undone.</p>
        <form class="row" data-form="delete">
          <input class="input grow" name="confirm" placeholder="Type ${u.username} to confirm" autocomplete="off">
          <button class="btn btn-danger">Delete ${u.username}</button></form>
      </div>` : ''}

      <div class="card card-flush">
        <div class="card-head"><h3>Reports about ${u.username}</h3></div>
        ${u.reports.length ? html`<ul class="list">${u.reports.map((r) => html`<li>
          <div class="row between"><span><strong>${r.reasonText}</strong> <span class="faint small">from <a href="/u/${r.reporter}">${r.reporter}</a> · ${timeAgo(r.createdAt)}</span></span>
            <span class="small ${r.status === 'open' ? '' : 'faint'}">${r.status}</span></div>
          ${r.details ? html`<div class="small muted">${r.details}</div>` : ''}
          ${r.gameId ? html`<a class="small" href="/game/${r.gameId}">Reported game</a>` : ''}</li>`)}</ul>`
        : html`<div class="empty-state small">No reports.</div>`}
      </div>

      <div class="card card-flush">
        <div class="card-head"><h3>Recent games</h3></div>
        <table class="table games"><tbody>${u.games.length ? u.games.map((g) => gameRowWithStatus(g)) : html`<tr><td class="faint">No games against people.</td></tr>`}</tbody></table>
      </div>
    </div>`);

    box.querySelector('tbody').onclick = (e) => {
      const tr = e.target.closest('tr[data-id]');
      if (tr && !e.target.closest('a')) navigate(`/game/${tr.dataset.id}`);
    };
    const enc = encodeURIComponent(u.username);
    const act = async (fn, okMsg) => {
      try { await fn(); toast(okMsg, 'good'); showDetail(u.username); } catch (err) { toast(err.message, 'error'); }
    };
    box.querySelector('[data-form="ban"]')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const reason = e.target.reason.value;
      if (!(await confirmBan(u.username))) return;
      act(() => post(`/api/mod/users/${enc}/ban`, { reason }), `${u.username} is banned. Their games were cancelled.`);
    });
    box.querySelector('[data-act="unban"]')?.addEventListener('click', () => act(() => post(`/api/mod/users/${enc}/unban`), `${u.username} can log in again.`));
    const rf = box.querySelector('[data-form="rating"]');
    if (rf) {
      rf.category.onchange = () => { rf.rating.value = u.ratings[rf.category.value].rating; };
      rf.onsubmit = (e) => {
        e.preventDefault();
        const category = rf.category.value, rating = parseInt(rf.rating.value, 10);
        act(() => post(`/api/admin/users/${enc}/rating`, { category, rating }), `${POOL_NAMES[category]} rating set to ${rating}.`)
          .then(() => { if (isMe) refreshMe().catch(() => {}); });
      };
    }
    box.querySelector('[data-form="role"]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const role = e.target.role.value;
      act(() => post(`/api/admin/users/${enc}/role`, { role }), `${u.username} is now a ${ROLE_NAMES[role].toLowerCase()}.`);
    });
    box.querySelector('[data-act="mute"]')?.addEventListener('click', () => act(
      () => post(`/api/mod/users/${enc}/mute`, { muted: !u.muted }), u.muted ? `${u.username} can chat again.` : `${u.username} is muted.`));
    box.querySelector('[data-act="signout"]')?.addEventListener('click', () => act(
      () => post(`/api/admin/users/${enc}/signout`), `${u.username} is signed out everywhere.`));
    box.querySelector('[data-act="password"]')?.addEventListener('click', async () => {
      if (!(await confirmDialog(`Reset ${u.username}'s password?`, 'Their current password stops working and they are signed out. You will see a temporary password once.', 'Reset password'))) return;
      try {
        const { password } = await post(`/api/admin/users/${enc}/password`);
        const box2 = el(html`<div><h2>Temporary password</h2>
          <p class="muted small">Give this to ${u.username} privately. It will not be shown again. They can change it in Settings.</p>
          <div class="row"><code class="temp-pw grow">${password}</code><button class="btn" data-copy>Copy</button></div></div>`);
        modal(box2);
        box2.querySelector('[data-copy]').onclick = () => copyText(password);
        showDetail(u.username);
      } catch (err) { toast(err.message, 'error'); }
    });
    box.querySelector('[data-form="rename"]')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = e.target.username.value.trim();
      if (username === u.username) return;
      try {
        await post(`/api/admin/users/${enc}/rename`, { username });
        toast(`${u.username} is now ${username}.`, 'good');
        history.replaceState(null, '', `/mod?user=${encodeURIComponent(username)}`);
        showDetail(username);
      } catch (err) { toast(err.message, 'error'); }
    });
    box.querySelector('[data-form="bio"]')?.addEventListener('submit', (e) => {
      e.preventDefault();
      act(() => post(`/api/admin/users/${enc}/bio`, { bio: e.target.bio.value }), 'Bio saved.');
    });
    box.querySelector('[data-act="reset-ratings"]')?.addEventListener('click', async () => {
      if (!(await confirmDialog(`Reset ${u.username}'s ratings?`, 'Every rating goes back to 1200 and the rating history is cleared. Their games are kept.', 'Reset ratings'))) return;
      act(() => post(`/api/admin/users/${enc}/reset-ratings`), `${u.username}'s ratings are reset.`);
    });
    const gf = box.querySelector('[data-form="gift"]');
    if (gf) {
      const listEl = box.querySelector('.gift-list');
      const kindName = (i) => (i.owner ? ' · owner' : i.special ? ' · prize' : ` · ${i.games} games`);
      const fillItems = () => {
        gf.item.innerHTML = String(html`${COSMETICS[gf.slot.value].items.slice(1).map((i) => html`<option value="${i.id}">${i.name}${kindName(i)}</option>`)}`);
        const firstSpecial = COSMETICS[gf.slot.value].items.find((i) => i.special || i.owner);
        if (firstSpecial) gf.item.value = firstSpecial.id;
      };
      const showGrants = (grants) => {
        listEl.innerHTML = String(grants.length ? html`${grants.map((g) => html`<span class="gift-chip">${COSMETICS[g.slot]?.label}: <b>${g.name}</b>
          <button type="button" class="gift-x" data-revoke="${g.slot}:${g.item}" title="Take it back">&times;</button></span>`)}` : 'Nothing given yet.');
        listEl.querySelectorAll('[data-revoke]').forEach((b) => {
          b.onclick = async () => {
            const [slot, item] = b.dataset.revoke.split(':');
            try { showGrants((await post(`/api/owner/users/${enc}/cosmetics`, { slot, item, revoke: true })).grants); toast('Taken back.', 'good'); } catch (err) { toast(err.message, 'error'); }
          };
        });
      };
      gf.slot.onchange = fillItems;
      fillItems();
      get(`/api/owner/users/${enc}/cosmetics`).then((r) => showGrants(r.grants)).catch(() => { listEl.textContent = ''; });
      gf.onsubmit = async (e) => {
        e.preventDefault();
        try {
          const r = await post(`/api/owner/users/${enc}/cosmetics`, { slot: gf.slot.value, item: gf.item.value });
          showGrants(r.grants);
          toast(`Given to ${u.username}.`, 'good');
        } catch (err) { toast(err.message, 'error'); }
      };
    }
    box.querySelector('[data-form="delete"]')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await post(`/api/owner/users/${enc}/delete`, { confirm: e.target.confirm.value.trim() });
        toast(`${u.username} was deleted.`, 'good');
        history.replaceState(null, '', '/mod');
        showUsers('');
      } catch (err) { toast(err.message, 'error'); }
    });
    box.querySelector('[data-act="assist"]')?.addEventListener('click', () => act(
      () => post(`/api/owner/users/${enc}/assist`, { enabled: !u.assist }),
      `Engine assist ${u.assist ? 'off' : 'on'} for ${u.username}.`));
  }

  function gameRowWithStatus(g) {
    const row = gameRow(g);
    if (g.status !== 'cancelled') return row;
    return raw(String(row).replace('<tr class="click"', '<tr class="click cancelled" title="Cancelled after a ban"'));
  }

  // ------------------------------------------------------------------- site

  const KIND_NAMES = { info: 'Information', success: 'Good news', warning: 'Warning', danger: 'Urgent' };

  async function showSite() {
    body.innerHTML = '<div class="empty-state small">Loading…</div>';
    let sent, siteInfo, live, seasonInfo;
    try {
      [{ notifications: sent }, siteInfo, live, seasonInfo] = await Promise.all([
        get('/api/admin/notifications'),
        get('/api/site'),
        isOwner ? get('/api/owner/games') : Promise.resolve(null),
        get('/api/seasons'),
      ]);
    } catch (e) { toast(e.message, 'error'); return; }
    if (tab !== 'site') return;
    const paused = siteInfo.maintenance;

    body.innerHTML = String(html`<div class="site-admin">
      ${isOwner ? html`<div class="card ${paused ? 'paused' : ''}">
        <h3>${icon('power', 17)} Games</h3>
        <div class="ctl-row">
          <div class="grow"><b>${paused ? 'New games are paused' : 'New games are open'}</b>
            <div class="small faint">${paused ? html`Players see: “${paused}”. Seeks, challenges and rematches are refused until you open games again.`
              : 'Pause new games before updating the site. Games already in progress carry on unless you close them.'}</div></div>
          ${paused ? html`<button class="btn btn-primary" data-act="resume">Open games again</button>`
            : html`<button class="btn" data-act="pause">Pause new games…</button>`}
        </div>
        <h4 class="live-head">${plural(live.games.length, 'game')} in progress</h4>
        ${live.games.length ? html`<table class="table live-games"><tbody>${live.games.map((g) => html`<tr data-id="${g.id}">
          <td><a href="/game/${g.id}">${g.white} – ${g.black}</a></td>
          <td class="small muted">${g.rated ? 'Rated' : 'Casual'} ${CATEGORY_NAMES[g.category] || g.category}</td>
          <td class="small muted num">${plural(Math.ceil(g.moves / 2), 'move')}</td>
          <td class="small faint">${g.startedAt ? timeAgo(g.startedAt) : ''}</td>
          <td style="text-align:right"><button class="btn btn-sm" data-close="${g.id}">Close</button></td>
        </tr>`)}</tbody></table>` : html`<p class="small faint">Nobody is playing a live game right now.</p>`}
        <div class="row" style="margin-top:12px;justify-content:flex-end">
          <button class="btn btn-danger" data-act="close-all" ${live.games.length || !paused ? '' : 'disabled'}>Close all games…</button>
        </div>
        <p class="small faint" style="margin:8px 0 0">A closed game ends with no result and nobody's rating changes. Games against the computer run in the browser and are not affected.</p>
      </div>` : ''}

      ${isOwner ? seasonCard(seasonInfo) : ''}

      <div class="card">
        <h3>${icon('bell', 17)} Send a notification</h3>
        <form data-form="notify" class="site-form">
          <div class="row row-wrap">
            <label class="check"><input type="radio" name="to" value="everyone" checked> Everyone</label>
            <label class="check"><input type="radio" name="to" value="one"> One player</label>
            <input class="input" name="username" placeholder="Username" maxlength="20" style="width:180px" hidden>
          </div>
          <label class="field"><span>Title</span><input class="input" name="title" maxlength="120" required placeholder="Short and clear"></label>
          <label class="field"><span>Message <span class="faint">(optional)</span></span><textarea class="input" name="body" maxlength="1000" rows="3"></textarea></label>
          <label class="field"><span>Link <span class="faint">(optional: a page here like /leaderboard, or an https:// address)</span></span><input class="input" name="link" maxlength="300"></label>
          <div class="row" style="justify-content:flex-end"><button class="btn btn-primary">Send</button></div>
        </form>
        ${sent.length ? html`<h4 class="live-head">Sent</h4><table class="table sent"><tbody>${sent.map((n) => html`<tr>
          <td><b>${n.title}</b>${n.body ? html`<div class="small muted clamp">${n.body}</div>` : ''}</td>
          <td class="small muted">to ${n.to}</td>
          <td class="small faint">${n.from} · ${timeAgo(n.createdAt)}</td>
          <td style="text-align:right">${isOwner || n.from === me.username ? html`<button class="btn btn-sm btn-ghost" data-unsend="${n.id}" title="Delete for everyone">Delete</button>` : ''}</td>
        </tr>`)}</tbody></table>` : ''}
      </div>

      ${isOwner ? html`<div class="card">
        <h3>${icon('megaphone', 17)} Banners</h3>
        <p class="small faint" style="margin-top:0">Shown at the top of every page, to everyone. Players can hide one for themselves.</p>
        ${siteInfo.banners.length ? html`<div class="banner-list">${siteInfo.banners.map((b) => html`<div class="site-banner site-${b.kind}">
          ${icon('megaphone', 16)}<span class="site-text">${b.text}${b.link ? html` <span class="faint small">→ ${b.link}</span>` : ''}
          <span class="faint small"> · ${b.expiresAt ? `until ${new Date(b.expiresAt).toLocaleString()}` : 'until removed'}</span></span>
          <button class="btn btn-sm btn-ghost" data-unbanner="${b.id}">Remove</button></div>`)}</div>` : ''}
        <form data-form="banner" class="site-form">
          <label class="field"><span>Text</span><input class="input" name="text" maxlength="280" required placeholder="e.g. Weekend arena starts Saturday at 18:00 UTC"></label>
          <div class="row row-wrap">
            <label class="field"><span>Style</span><select class="input" name="kind">${Object.entries(KIND_NAMES).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
            <label class="field grow"><span>Link <span class="faint">(optional)</span></span><input class="input" name="link" maxlength="300" placeholder="/leaderboard or https://…"></label>
            <label class="field"><span>Hours <span class="faint">(empty: until removed)</span></span><input class="input num" name="hours" type="number" min="1" max="8760" style="width:150px"></label>
          </div>
          <div class="row" style="justify-content:flex-end"><button class="btn btn-primary">Put up banner</button></div>
        </form>
      </div>` : ''}
    </div>`);

    const refresh = () => showSite();
    wireSeason(body, refresh);
    const nf = body.querySelector('[data-form="notify"]');
    nf.querySelectorAll('[name="to"]').forEach((r) => { r.onchange = () => { nf.username.hidden = nf.to.value !== 'one'; nf.username.required = nf.to.value === 'one'; }; });
    nf.onsubmit = async (e) => {
      e.preventDefault();
      const to = nf.to.value === 'one' ? nf.username.value.trim() : 'everyone';
      const btn = nf.querySelector('button'); btn.disabled = true;
      try {
        await post('/api/admin/notifications', { to, title: nf.title.value, body: nf.body.value, link: nf.link.value });
        toast(to === 'everyone' ? 'Sent to everyone.' : `Sent to ${to}.`, 'good');
        refresh();
      } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
    };
    body.querySelectorAll('[data-unsend]').forEach((b) => {
      b.onclick = async () => {
        if (!(await confirmDialog('Delete this notification?', 'It disappears from every player’s list.', 'Delete'))) return;
        try { await del(`/api/admin/notifications/${b.dataset.unsend}`); refresh(); } catch (err) { toast(err.message, 'error'); }
      };
    });
    if (!isOwner) return;

    const bf = body.querySelector('[data-form="banner"]');
    bf.onsubmit = async (e) => {
      e.preventDefault();
      try {
        await post('/api/owner/banners', { text: bf.text.value, kind: bf.kind.value, link: bf.link.value, hours: bf.hours.value ? Number(bf.hours.value) : null });
        toast('Banner is up.', 'good');
        refresh();
      } catch (err) { toast(err.message, 'error'); }
    };
    body.querySelectorAll('[data-unbanner]').forEach((b) => {
      b.onclick = async () => {
        try { await del(`/api/owner/banners/${b.dataset.unbanner}`); toast('Banner removed.', 'good'); refresh(); } catch (err) { toast(err.message, 'error'); }
      };
    });
    body.querySelectorAll('[data-close]').forEach((b) => {
      b.onclick = async () => {
        const reason = await askReason('Close this game?', 'It ends with no result and no rating change. Both players see the reason.', 'Close game', false);
        if (reason == null) return;
        try { await post(`/api/owner/games/${b.dataset.close}/close`, { reason }); toast('Game closed.', 'good'); refresh(); } catch (err) { toast(err.message, 'error'); }
      };
    });
    body.querySelector('[data-act="close-all"]')?.addEventListener('click', async () => {
      const out = await askReason('Close all games?', `Ends ${plural(live.games.length, 'game')} in progress with no result and no rating change.`, 'Close all games', !paused);
      if (out == null) return;
      try {
        const r = await post('/api/owner/games/close-all', out);
        toast(`${plural(r.closed, 'game')} closed.${r.maintenance ? ' New games are paused.' : ''}`, 'good');
        refresh();
      } catch (err) { toast(err.message, 'error'); }
    });
    body.querySelector('[data-act="pause"]')?.addEventListener('click', async () => {
      const message = await askReason('Pause new games?', 'Nobody can start a game until you open games again. Games in progress carry on. Everyone sees a notice at the top of the page.', 'Pause new games', false, 'Message, e.g. “Updating the site, back in 10 minutes”');
      if (message == null) return;
      try { await post('/api/owner/maintenance', { on: true, message }); toast('New games are paused.', 'good'); refresh(); } catch (err) { toast(err.message, 'error'); }
    });
    body.querySelector('[data-act="resume"]')?.addEventListener('click', async () => {
      try { await post('/api/owner/maintenance', { on: false }); toast('Games are open again.', 'good'); refresh(); } catch (err) { toast(err.message, 'error'); }
    });
  }

  // Asks for a reason. With withPause, also offers to pause new games and
  // resolves to { reason, maintenance, message }; otherwise to the text.
  function askReason(title, text, yes, withPause, placeholder = 'Reason, shown to the players (optional)') {
    return new Promise((resolve) => {
      let answered = false;
      const box = el(html`<form><h2>${title}</h2><p>${text}</p>
        <input class="input" name="reason" maxlength="120" placeholder="${placeholder}">
        ${withPause ? html`<label class="check"><input type="checkbox" name="pause" checked> Also pause new games (for an update or restart)</label>` : ''}
        <div class="row" style="justify-content:flex-end;margin-top:14px">
          <button type="button" class="btn btn-ghost" data-no>Cancel</button><button class="btn btn-danger">${yes}</button>
        </div></form>`);
      const m = modal(box, { onClose: () => { if (!answered) resolve(null); } });
      box.querySelector('[data-no]').onclick = () => m.close();
      box.onsubmit = (e) => {
        e.preventDefault();
        answered = true;
        const reason = box.reason.value.trim();
        resolve(withPause ? { reason, maintenance: box.pause.checked, message: reason } : reason);
        m.close();
      };
      box.reason.focus();
    });
  }

  // ------------------------------------------------------------------ audit

  async function showAudit() {
    body.innerHTML = '<div class="empty-state small">Loading…</div>';
    let entries;
    try { ({ entries } = await get('/api/mod/audit')); } catch (e) { toast(e.message, 'error'); return; }
    if (tab !== 'audit') return;
    if (!entries.length) { body.innerHTML = '<div class="empty-state">Nothing logged yet.</div>'; return; }
    body.innerHTML = String(html`<div class="card card-flush" style="margin-top:16px"><table class="table audit"><tbody>
      ${entries.map((a) => html`<tr>
        <td class="small faint" style="white-space:nowrap">${timeAgo(a.at)}</td>
        <td><a href="/u/${a.actor}">${a.actor || '?'}</a></td>
        <td>${describeAction(a)}</td>
        <td>${a.target ? html`<a href="/mod?user=${encodeURIComponent(a.target)}" data-user="${a.target}">${a.target}</a>` : ''}</td>
      </tr>`)}</tbody></table></div>`);
    body.onclick = (e) => {
      const u = e.target.closest('[data-user]');
      if (!u || tab !== 'audit') return;
      e.preventDefault();
      query.set('user', u.dataset.user);
      history.replaceState(null, '', `/mod?user=${encodeURIComponent(u.dataset.user)}`);
      setTab('users');
    };
  }

  // Owner: the current season's name and end, or end it now.
  function seasonCard({ current, seasons }) {
    const local = (t) => { const d = new Date(t - new Date(t).getTimezoneOffset() * 60000); return d.toISOString().slice(0, 16); };
    const days = Math.max(0, Math.ceil((current.endsAt - Date.now()) / 86400000));
    return html`<div class="card season-card">
      <h3>${icon('season', 17)} Season</h3>
      <div class="ctl-row">
        <div class="grow"><b>${current.name}</b>
          <div class="small faint">Started ${new Date(current.startsAt).toLocaleDateString()} · ends ${new Date(current.endsAt).toLocaleString()} (${plural(days, 'day')} left)</div></div>
        <button class="btn btn-danger" data-act="season-end">End season now…</button>
      </div>
      <form data-form="season-name" class="row row-wrap" style="margin-top:12px;align-items:flex-end">
        <label class="field grow" style="margin:0"><span>Name</span><input class="input" name="name" maxlength="40" value="${current.name}" required></label>
        <button class="btn">Rename</button>
      </form>
      <form data-form="season-end" class="row row-wrap" style="margin-top:10px;align-items:flex-end">
        <label class="field grow" style="margin:0"><span>Ends</span><input class="input" type="datetime-local" name="endsAt" value="${local(current.endsAt)}" required></label>
        <button class="btn">Move end</button>
      </form>
      <p class="small faint" style="margin:10px 0 0">Seasons follow the calendar quarters on their own. When one ends, the next starts at once and everyone's seasonal rating starts again halfway between their all-time rating and 1200.
        ${seasons.length > 1 ? html`Past seasons stay on the <a href="/leaderboard?p=season&s=${seasons[1].id}">leaderboard</a>.` : ''}</p>
    </div>`;
  }

  function wireSeason(box, refresh) {
    const send = async (body, msg) => {
      try { await post('/api/owner/season', body); toast(msg, 'good'); refreshMe().catch(() => {}); refresh(); } catch (err) { toast(err.message, 'error'); }
    };
    const nameForm = box.querySelector('[data-form="season-name"]');
    if (!nameForm) return;
    nameForm.onsubmit = (e) => { e.preventDefault(); send({ action: 'rename', name: nameForm.name.value }, 'Season renamed.'); };
    const endForm = box.querySelector('[data-form="season-end"]');
    endForm.onsubmit = (e) => { e.preventDefault(); send({ action: 'end-date', endsAt: new Date(endForm.endsAt.value).getTime() }, 'End date moved.'); };
    box.querySelector('[data-act="season-end"]').onclick = async () => {
      if (!(await confirmDialog('End the season now?', 'The final seasonal standings are kept, and a new season starts straight away with soft-reset ratings for everyone. This cannot be undone.', 'End season'))) return;
      send({ action: 'end-now', confirm: true }, 'A new season has begun.');
    };
  }

  function describeAction(a) {
    const d = a.details || {};
    switch (a.action) {
      case 'ban': return html`<span class="act act-bad">banned</span> <span class="small muted">“${d.reason}”, ${plural(d.gamesCancelled, 'rated game')} cancelled, ${plural(d.refunds, 'rating refund')}</span>`;
      case 'unban': return html`<span class="act">unbanned</span>`;
      case 'dismiss report': return html`<span class="act">dismissed a report about</span>${d.note ? html` <span class="small muted">“${d.note}”</span>` : ''}`;
      case 'season-rename': return html`<span class="act">renamed the season</span> <span class="small muted">“${d.from}” → “${d.to}”</span>`;
      case 'season-end-date': return html`<span class="act">moved the end of</span> <span class="small muted">${d.name} to ${new Date(d.endsAt).toLocaleString()}</span>`;
      case 'season-end': return html`<span class="act act-bad">ended the season</span> <span class="small muted">${d.name}; ${d.next} began</span>`;
      case 'set rating': return html`<span class="act">set ${POOL_NAMES[d.category] || CATEGORY_NAMES[d.category] || d.category} rating</span> <span class="small muted num">${d.from} → ${d.to} for</span>`;
      case 'set role': return html`<span class="act">changed role</span> <span class="small muted">${ROLE_NAMES[d.from]} → ${ROLE_NAMES[d.to]} for</span>`;
      case 'mute': return html`<span class="act">muted</span>`;
      case 'unmute': return html`<span class="act">unmuted</span>`;
      case 'sign out': return html`<span class="act">signed out everywhere:</span>`;
      case 'reset password': return html`<span class="act">reset the password of</span>`;
      case 'rename': return html`<span class="act">renamed</span> <span class="small muted">${d.from} → ${d.to}:</span>`;
      case 'edit bio': return html`<span class="act">edited the bio of</span>`;
      case 'reset ratings': return html`<span class="act act-bad">reset all ratings of</span>`;
      case 'delete account': return html`<span class="act act-bad">deleted the account</span>`;
      case 'banner-add': return html`<span class="act">put up a banner</span> <span class="small muted">“${d.text}”</span>`;
      case 'banner-remove': return html`<span class="act">took down a banner</span> <span class="small muted">“${d.text}”</span>`;
      case 'notify': return html`<span class="act">sent a notification</span> <span class="small muted">“${d.title}”${d.to === 'everyone' ? ' to everyone' : ' to'}</span>`;
      case 'notify-delete': return html`<span class="act">deleted a notification</span> <span class="small muted">“${d.title}”</span>`;
      case 'close-game': return html`<span class="act act-bad">closed a game</span> <a class="small" href="/game/${d.gameId}">${d.gameId}</a> <span class="small muted">“${d.reason}”</span>`;
      case 'close-all': return html`<span class="act act-bad">closed all games</span> <span class="small muted">${plural(d.closed, 'game')}, “${d.reason}”</span>`;
      case 'maintenance-on': return html`<span class="act act-bad">paused new games</span>${d.message ? html` <span class="small muted">“${d.message}”</span>` : ''}`;
      case 'maintenance-off': return html`<span class="act">opened games again</span>`;
      case 'tournament-create': return html`<span class="act">created the tournament</span> <a class="small" href="/tournament/${d.id}">${d.name}</a>`;
      case 'tournament-start': return html`<span class="act">started the tournament</span> <a class="small" href="/tournament/${d.id}">${d.name}</a> <span class="small muted">early</span>`;
      case 'tournament-cancel': return html`<span class="act act-bad">cancelled the tournament</span> <a class="small" href="/tournament/${d.id}">${d.name}</a>`;
      case 'cosmetic-grant': return html`<span class="act">gave a cosmetic</span> <span class="small muted">“${d.name}” to</span>`;
      case 'cosmetic-revoke': return html`<span class="act">took back a cosmetic</span> <span class="small muted">“${d.name}” from</span>`;
      case 'assist': return html`<span class="act">${d.enabled ? 'turned on' : 'turned off'} engine assist for</span>`;
      default: return a.action;
    }
  }

  setTab(tab);
  // open report count for the tab badge, whatever tab we start on
  if (tab !== 'reports') get('/api/mod/reports').then(({ reports }) => { badge.hidden = !reports.length; badge.textContent = reports.length; }).catch(() => {});
  document.title = 'Moderation · Rookery';
  return () => { document.title = 'Rookery'; };
}
