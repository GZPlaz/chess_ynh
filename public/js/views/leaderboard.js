import { settings } from '../settings.js';
import { get } from '../api.js';
import { html, el, icon, avatar, nameTag, CATEGORY_NAMES } from '../dom.js';
import { store } from '../app.js';

export default function leaderboard(root, { query }) {
  let cat = ['bullet', 'blitz', 'rapid', 'computer'].includes(query.get('c')) ? query.get('c') : settings.get('displayRating');
  const page = el(html`<div class="page page-narrow">
    <div class="page-title"><h1>Leaderboard</h1><span class="muted">The strongest players on this server.</span></div>
    <div class="seg" style="margin-bottom:16px">${['bullet', 'blitz', 'rapid', 'computer'].map((c) => html`<button data-c="${c}">${icon(c, 15)} ${CATEGORY_NAMES[c]}</button>`)}</div>
    <div class="card card-flush"><table class="table"><thead><tr><th style="width:56px">#</th><th>Player</th><th class="r">Rating</th><th class="r">Games</th><th class="r">Best</th></tr></thead><tbody></tbody></table></div>
  </div>`);
  root.append(page);
  async function load() {
    history.replaceState(null, '', `/leaderboard?c=${cat}`);
    page.querySelectorAll('[data-c]').forEach((b) => b.classList.toggle('on', b.dataset.c === cat));
    const tbody = page.querySelector('tbody');
    const { players } = await get(`/api/leaderboard?category=${cat}`);
    if (!players.length) { tbody.innerHTML = '<tr><td colspan="5" class="faint">Nobody has finished a rated game at this speed yet. Be the first.</td></tr>'; return; }
    tbody.innerHTML = String(html`${players.map((p, i) => html`<tr${p.username === store.me?.username ? html` style="background:#2f2a1f"` : ''}>
      <td class="num faint">${i + 1}</td>
      <td><span class="who">${avatar(p.username, 28, null, p.look)} ${nameTag(p.username, p.look)}</span></td>
      <td class="r num"><b>${p.rating}</b>${p.games < 10 ? html`<span class="faint">?</span>` : ''}</td>
      <td class="r num muted">${p.games}</td>
      <td class="r num faint">${p.peak}</td></tr>`)}`);
  }
  page.querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => { cat = b.dataset.c; load(); }; });
  load();
}
