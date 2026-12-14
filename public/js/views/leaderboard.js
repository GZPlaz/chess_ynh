import { settings } from '../settings.js';
import { get } from '../api.js';
import { html, el, icon, avatar, nameTag, POOL_NAMES } from '../dom.js';
import { store } from '../app.js';

const dateFmt = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

// Two boards: all-time, and seasonal (the current season, or a past one).
export default function leaderboard(root, { query }) {
  let pool = ['alltime', 'season'].includes(query.get('p')) ? query.get('p') : settings.get('displayRating');
  let seasonId = parseInt(query.get('s') || '', 10) || null;
  const page = el(html`<div class="page page-narrow">
    <div class="page-title"><h1>Leaderboard</h1><span class="muted">The strongest players on this server.</span></div>
    <div class="row between row-wrap" style="margin-bottom:16px;gap:10px">
      <div class="seg">${['alltime', 'season'].map((p) => html`<button data-p="${p}">${icon(p, 15)} ${p === 'season' ? 'This season' : POOL_NAMES[p]}</button>`)}</div>
      <select class="input season-pick" style="width:auto" aria-label="Season" hidden></select>
    </div>
    <p class="muted small season-line" style="margin:-4px 0 14px"></p>
    <div class="card card-flush"><table class="table"><thead><tr><th style="width:56px">#</th><th>Player</th><th class="r">Rating</th><th class="r">Games</th><th class="r">Best</th></tr></thead><tbody></tbody></table></div>
  </div>`);
  root.append(page);
  const pick = page.querySelector('.season-pick');
  async function load() {
    history.replaceState(null, '', `/leaderboard?p=${pool}${pool === 'season' && seasonId ? `&s=${seasonId}` : ''}`);
    page.querySelectorAll('[data-p]').forEach((b) => b.classList.toggle('on', b.dataset.p === pool));
    const tbody = page.querySelector('tbody');
    const r = await get(`/api/leaderboard?pool=${pool}${seasonId ? `&season=${seasonId}` : ''}`);
    const line = page.querySelector('.season-line');
    pick.hidden = pool !== 'season' || r.seasons.length < 2;
    if (pool === 'season') {
      pick.innerHTML = String(html`${r.seasons.map((s) => html`<option value="${s.id}" ${s.id === r.season.id ? 'selected' : ''}>${s.name}${s.id === r.current.id ? ' (now)' : ''}</option>`)}`);
      const live = r.season.id === r.current.id;
      line.textContent = live
        ? `${r.season.name}: ${dateFmt(r.season.startsAt)} to ${dateFmt(r.season.endsAt)}. Everyone starts the season halfway between their all-time rating and 1200.`
        : `${r.season.name}, finished ${dateFmt(r.season.endsAt)}. Final standings.`;
    } else {
      line.textContent = 'Every rated game ever played for the all-time rating, at any speed.';
    }
    const { players } = r;
    if (!players.length) {
      tbody.innerHTML = String(html`<tr><td colspan="5" class="faint">${pool === 'season' ? 'Nobody has finished a seasonal game yet. Be the first.' : 'Nobody has finished an all-time game yet. Be the first.'}</td></tr>`);
      return;
    }
    tbody.innerHTML = String(html`${players.map((p, i) => html`<tr${p.username === store.me?.username ? html` style="background:#2f2a1f"` : ''}>
      <td class="num faint">${i < 3 ? ['🥇', '🥈', '🥉'][i] : i + 1}</td>
      <td><span class="who">${avatar(p.username, 28, null, p.look)} ${nameTag(p.username, p.look)}</span></td>
      <td class="r num"><b>${p.rating}</b>${p.games < 10 ? html`<span class="faint" title="Provisional: fewer than 10 games">?</span>` : ''}</td>
      <td class="r num muted">${p.games}</td>
      <td class="r num faint">${p.peak}</td></tr>`)}`);
  }
  page.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { pool = b.dataset.p; seasonId = null; load(); }; });
  pick.onchange = () => { seasonId = Number(pick.value); load(); };
  load();
}
