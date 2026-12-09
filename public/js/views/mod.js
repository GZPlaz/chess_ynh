// Moderation desk: open reports, player lookup, and the audit log.
// What each button does is checked again on the server; the page only
// hides controls the signed-in account is not allowed to use.

import { get, post } from '../api.js';
import { html, raw, el, icon, avatar, timeAgo, toast, modal, copyText, CATEGORY_NAMES } from '../dom.js';
import { store, navigate, isStaff, refreshMe } from '../app.js';
import { gameRow } from './profile.js';

const ROLE_NAMES = { user: 'Player', mod: 'Moderator', admin: 'Admin', owner: 'Owner' };
const RATED = ['bullet', 'blitz', 'rapid', 'computer'];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default async function modView(root, { query }) {
  if (!isStaff(store.me)) {
    root.append(el(html`<div class="page page-narrow empty-state"><h1>Staff only</h1>
      <p>This page is for moderators and admins.</p><a class="btn" href="/">Back to the start</a></div>`));
    return;
  }
  const me = store.me;
  let tab = query.get('user') ? 'users' : 'reports';
  let reportStatus = 'open';

  const page = el(html`<div class="page mod">
    <div class="page-title row between">
      <h1>${icon('shield', 22)} Moderation</h1>
      <span class="role-badge role-${me.role}">${ROLE_NAMES[me.role]}</span>
    </div>
    <div class="tabs mod-tabs">
      <button data-tab="reports">Reports <span class="badge" hidden></span></button>
      <button data-tab="users">Players</button>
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
          <div class="label">${icon(c, 14)} ${CATEGORY_NAMES[c]}</div>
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
          <select class="input" name="category" style="width:auto">${RATED.map((c) => html`<option value="${c}">${CATEGORY_NAMES[c]}</option>`)}</select>
          <input class="input num" name="rating" type="number" min="100" max="3500" step="1" style="width:110px" value="${u.ratings.bullet.rating}">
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
        act(() => post(`/api/admin/users/${enc}/rating`, { category, rating }), `${CATEGORY_NAMES[category]} rating set to ${rating}.`)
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

  function describeAction(a) {
    const d = a.details || {};
    switch (a.action) {
      case 'ban': return html`<span class="act act-bad">banned</span> <span class="small muted">“${d.reason}”, ${plural(d.gamesCancelled, 'rated game')} cancelled, ${plural(d.refunds, 'rating refund')}</span>`;
      case 'unban': return html`<span class="act">unbanned</span>`;
      case 'dismiss report': return html`<span class="act">dismissed a report about</span>${d.note ? html` <span class="small muted">“${d.note}”</span>` : ''}`;
      case 'set rating': return html`<span class="act">set ${CATEGORY_NAMES[d.category] || d.category} rating</span> <span class="small muted num">${d.from} → ${d.to} for</span>`;
      case 'set role': return html`<span class="act">changed role</span> <span class="small muted">${ROLE_NAMES[d.from]} → ${ROLE_NAMES[d.to]} for</span>`;
      case 'mute': return html`<span class="act">muted</span>`;
      case 'unmute': return html`<span class="act">unmuted</span>`;
      case 'sign out': return html`<span class="act">signed out everywhere:</span>`;
      case 'reset password': return html`<span class="act">reset the password of</span>`;
      case 'rename': return html`<span class="act">renamed</span> <span class="small muted">${d.from} → ${d.to}:</span>`;
      case 'edit bio': return html`<span class="act">edited the bio of</span>`;
      case 'reset ratings': return html`<span class="act act-bad">reset all ratings of</span>`;
      case 'delete account': return html`<span class="act act-bad">deleted the account</span>`;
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
