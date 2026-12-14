// Tournament list, and the form admins use to create one.

import { get, post } from '../api.js';
import { html, el, icon, tcLabel, toast, modal, CATEGORY_NAMES, POOL_NAMES } from '../dom.js';
import { store, navigate } from '../app.js';

export function when(ts) {
  return new Date(ts).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

export function countdown(ms) {
  if (ms <= 0) return '0:00';
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

const canCreate = () => ['admin', 'owner'].includes(store.me?.role);

export default async function tournaments(root) {
  const page = el(html`<div class="page page-narrow">
    <div class="page-title row between">
      <div><h1>Tournaments</h1><span class="muted">Arenas for as many games as you can fit in, Swiss events with fixed rounds.</span></div>
      ${canCreate() ? html`<button class="btn btn-primary" data-new>${icon('plus')} New tournament</button>` : ''}
    </div>
    <div class="t-lists"><div class="empty-state small">Loading…</div></div>
    <div class="card t-rules">
      <h3>${icon('trophy', 17)} Arena</h3>
      <ul class="small muted">
        <li>Join, keep the tournament page open, and you are paired as soon as someone is free, closest score first.</li>
        <li>A win is worth 2 points and a draw 1. Win two in a row and you are on a streak 🔥: every win or draw after that counts double until you stop winning.</li>
        <li>When a game ends you come back here for the next one. Leave any time with Withdraw; your points stay.</li>
        <li>Games that started before the end still count when they finish.</li>
      </ul>
      <h3 style="margin-top:18px">${icon('list', 17)} Swiss</h3>
      <ul class="small muted">
        <li>A fixed number of rounds. Everyone plays every round, against someone on a similar score they have not met yet.</li>
        <li>A win is 1 point, a draw ½. With an odd number of players, one player sits out each round and gets a free point (a bye).</li>
        <li>You are paired even if you are not on the page: keep an eye on it, because not moving in time loses the game.</li>
        <li>The next round starts shortly after the last game of the round ends. Ties are broken by the strength of your opponents (Buchholz).</li>
      </ul>
    </div>
  </div>`);
  root.append(page);
  page.querySelector('[data-new]')?.addEventListener('click', () => openCreate());
  const lists = page.querySelector('.t-lists');

  const row = (t) => html`<a class="t-row card" href="/tournament/${t.id}">
    <span class="t-icon">${icon(t.category, 22)}</span>
    <span class="grow"><b>${t.name}</b>
      <span class="small muted"><span class="fmt fmt-${t.format}">${t.format === 'swiss' ? 'Swiss' : 'Arena'}</span> ${tcLabel(t.initialMs, t.incrementMs)} ${CATEGORY_NAMES[t.category]} · ${t.rated ? `rated, ${POOL_NAMES[t.pool].toLowerCase()}` : 'casual'} · ${t.format === 'swiss' ? `${t.rounds} rounds` : `${Math.round((t.endsAt - t.startsAt) / 60000)} min`} · ${t.players} ${t.players === 1 ? 'player' : 'players'}${t.winner ? html` · 🏆 ${t.winner}` : ''}</span></span>
    <span class="t-when small">${t.status === 'running' ? (t.format === 'swiss' ? html`<span class="live-dot"></span> round ${t.round} of ${t.rounds}` : html`<span class="live-dot"></span> ends in ${countdown(t.endsAt - Date.now())}`)
      : t.status === 'upcoming' ? html`starts ${t.startsAt - Date.now() < 3600000 ? `in ${countdown(t.startsAt - Date.now())}` : when(t.startsAt)}` : html`finished ${when(t.endsAt)}`}</span>
  </a>`;

  async function load() {
    let d;
    try { d = await get('/api/tournaments'); } catch (e) { lists.innerHTML = String(html`<div class="empty-state">${e.message}</div>`); return; }
    const section = (title, list, empty) => html`<h2 class="t-h">${title}</h2>${list.length ? list.map(row) : html`<p class="faint small">${empty}</p>`}`;
    lists.innerHTML = String(html`
      ${section('Playing now', d.running, 'Nothing running at the moment.')}
      ${section('Coming up', d.upcoming, canCreate() ? 'Nothing planned. Create one!' : 'Nothing planned yet. Check back soon.')}
      ${d.finished.length ? section('Recently finished', d.finished, '') : ''}`);
  }
  load();
  const timer = setInterval(load, 5000);
  document.title = 'Tournaments · Rookery';
  return () => { clearInterval(timer); document.title = 'Rookery'; };
}

function openCreate() {
  const pad = (n) => String(n).padStart(2, '0');
  const soon = new Date(Date.now() + 10 * 60000);
  const local = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())}T${pad(soon.getHours())}:${pad(soon.getMinutes())}`;
  const box = el(html`<form class="t-create"><h2>New tournament</h2>
    <div class="seg t-format" style="margin-bottom:14px"><button type="button" data-fmt="arena" class="on">Arena</button><button type="button" data-fmt="swiss">Swiss</button></div>
    <label class="field"><span>Name</span><input class="input" name="name" maxlength="60" required placeholder="e.g. Sunday Blitz Arena"></label>
    <label class="field"><span>Description <span class="faint">(optional)</span></span><textarea class="input" name="description" rows="2" maxlength="600" placeholder="Prizes, rules, anything players should know"></textarea></label>
    <div class="row row-wrap t-grid">
      <label class="field"><span>Clock (minutes)</span><input class="input num" name="minutes" type="number" min="0.5" max="60" step="0.5" value="3" required></label>
      <label class="field"><span>Increment (seconds)</span><input class="input num" name="increment" type="number" min="0" max="30" step="1" value="2" required></label>
      <label class="field" data-arena><span>Length (minutes)</span><input class="input num" name="duration" type="number" min="10" max="360" step="5" value="45" required></label>
      <label class="field" data-swiss hidden><span>Rounds</span><input class="input num" name="rounds" type="number" min="3" max="15" step="1" value="5"></label>
    </div>
    <div class="row row-wrap t-grid">
      <label class="field grow"><span>Starts</span><input class="input" name="start" type="datetime-local" value="${local}" required></label>
      <div class="row row-wrap" style="gap:14px;align-items:center">
        <label class="check"><input type="checkbox" name="rated" checked> Rated</label>
        <select class="input" name="pool" style="width:auto" aria-label="Which rating">${['season', 'alltime'].map((p) => html`<option value="${p}">Counts for ${POOL_NAMES[p].toLowerCase()}</option>`)}</select>
      </div>
    </div>
    <label class="check"><input type="checkbox" name="announce" checked> Send a notification to everyone</label>
    <p class="small faint t-cat"></p>
    <div class="row" style="justify-content:flex-end;margin-top:10px"><button type="button" class="btn btn-ghost" data-no>Cancel</button><button class="btn btn-primary">Create</button></div>
  </form>`);
  const m = modal(box, { className: 'modal-wide' });
  let format = 'arena';
  box.querySelectorAll('[data-fmt]').forEach((b) => {
    b.onclick = () => {
      format = b.dataset.fmt;
      box.querySelectorAll('[data-fmt]').forEach((x) => x.classList.toggle('on', x === b));
      box.querySelector('[data-arena]').hidden = format !== 'arena';
      box.duration.required = format === 'arena';
      box.querySelector('[data-swiss]').hidden = format !== 'swiss';
      box.rounds.required = format === 'swiss';
      catLine();
    };
  });
  const catLine = () => {
    const min = Number(box.minutes.value), inc = Number(box.increment.value);
    const est = min * 60 + 40 * inc;
    const cat = est < 180 ? 'Bullet' : est < 480 ? 'Blitz' : 'Rapid';
    box.pool.hidden = !box.rated.checked;
    let line = `${cat}${box.rated.checked ? `, for players’ ${box.pool.value === 'season' ? 'seasonal' : 'all-time'} ratings` : ', casual (no rating change)'}.`;
    if (format === 'swiss') {
      const per = 2 * min + (80 * inc) / 60 + 0.25;
      line += ` ${box.rounds.value} rounds take up to about ${Math.round(per * Number(box.rounds.value))} minutes.`;
    }
    box.querySelector('.t-cat').textContent = line;
  };
  box.addEventListener('input', catLine);
  catLine();
  box.querySelector('[data-no]').onclick = () => m.close();
  box.onsubmit = async (e) => {
    e.preventDefault();
    const btn = box.querySelector('.btn-primary'); btn.disabled = true;
    try {
      const { tournament } = await post('/api/tournaments', {
        name: box.name.value, description: box.description.value, format, rounds: Number(box.rounds.value),
        minutes: Number(box.minutes.value), increment: Number(box.increment.value), duration: Number(box.duration.value),
        startsAt: new Date(box.start.value).getTime(), rated: box.rated.checked, pool: box.pool.value, announce: box.announce.checked,
      });
      m.close();
      toast('Tournament created.', 'good');
      navigate(`/tournament/${tournament.id}`);
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
  };
}
