// Tournament list, and the form admins use to create one.

import { get, post } from '../api.js';
import { html, el, icon, tcLabel, toast, modal, CATEGORY_NAMES } from '../dom.js';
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
      <div><h1>Tournaments</h1><span class="muted">Arena events: play as many games as you can before the clock runs out.</span></div>
      ${canCreate() ? html`<button class="btn btn-primary" data-new>${icon('plus')} New tournament</button>` : ''}
    </div>
    <div class="t-lists"><div class="empty-state small">Loading…</div></div>
    <div class="card t-rules">
      <h3>${icon('trophy', 17)} How an arena works</h3>
      <ul class="small muted">
        <li>Join, keep the tournament page open, and you are paired as soon as someone is free, closest score first.</li>
        <li>A win is worth 2 points and a draw 1. Win two in a row and you are on a streak 🔥: every win or draw after that counts double until you stop winning.</li>
        <li>When a game ends you come back here for the next one. Leave any time with Withdraw; your points stay.</li>
        <li>Games that started before the end still count when they finish.</li>
      </ul>
    </div>
  </div>`);
  root.append(page);
  page.querySelector('[data-new]')?.addEventListener('click', () => openCreate());
  const lists = page.querySelector('.t-lists');

  const row = (t) => html`<a class="t-row card" href="/tournament/${t.id}">
    <span class="t-icon">${icon(t.category, 22)}</span>
    <span class="grow"><b>${t.name}</b>
      <span class="small muted">${tcLabel(t.initialMs, t.incrementMs)} ${CATEGORY_NAMES[t.category]} · ${t.rated ? 'rated' : 'casual'} · ${Math.round((t.endsAt - t.startsAt) / 60000)} min · ${t.players} ${t.players === 1 ? 'player' : 'players'}</span></span>
    <span class="t-when small">${t.status === 'running' ? html`<span class="live-dot"></span> ends in ${countdown(t.endsAt - Date.now())}`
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
    <label class="field"><span>Name</span><input class="input" name="name" maxlength="60" required placeholder="e.g. Sunday Blitz Arena"></label>
    <label class="field"><span>Description <span class="faint">(optional)</span></span><textarea class="input" name="description" rows="2" maxlength="600" placeholder="Prizes, rules, anything players should know"></textarea></label>
    <div class="row row-wrap t-grid">
      <label class="field"><span>Clock (minutes)</span><input class="input num" name="minutes" type="number" min="0.5" max="60" step="0.5" value="3" required></label>
      <label class="field"><span>Increment (seconds)</span><input class="input num" name="increment" type="number" min="0" max="30" step="1" value="2" required></label>
      <label class="field"><span>Length (minutes)</span><input class="input num" name="duration" type="number" min="10" max="360" step="5" value="45" required></label>
    </div>
    <div class="row row-wrap t-grid">
      <label class="field grow"><span>Starts</span><input class="input" name="start" type="datetime-local" value="${local}" required></label>
      <label class="check"><input type="checkbox" name="rated" checked> Rated</label>
    </div>
    <label class="check"><input type="checkbox" name="announce" checked> Send a notification to everyone</label>
    <p class="small faint t-cat"></p>
    <div class="row" style="justify-content:flex-end;margin-top:10px"><button type="button" class="btn btn-ghost" data-no>Cancel</button><button class="btn btn-primary">Create</button></div>
  </form>`);
  const m = modal(box, { className: 'modal-wide' });
  const catLine = () => {
    const min = Number(box.minutes.value), inc = Number(box.increment.value);
    const est = min * 60 + 40 * inc;
    const cat = est < 180 ? 'Bullet' : est < 480 ? 'Blitz' : 'Rapid';
    box.querySelector('.t-cat').textContent = `Counts as ${cat}${box.rated.checked ? ', for players’ ' + cat + ' ratings' : ', casual (no rating change)'}.`;
  };
  box.addEventListener('input', catLine);
  catLine();
  box.querySelector('[data-no]').onclick = () => m.close();
  box.onsubmit = async (e) => {
    e.preventDefault();
    const btn = box.querySelector('.btn-primary'); btn.disabled = true;
    try {
      const { tournament } = await post('/api/tournaments', {
        name: box.name.value, description: box.description.value,
        minutes: Number(box.minutes.value), increment: Number(box.increment.value), duration: Number(box.duration.value),
        startsAt: new Date(box.start.value).getTime(), rated: box.rated.checked, announce: box.announce.checked,
      });
      m.close();
      toast('Tournament created.', 'good');
      navigate(`/tournament/${tournament.id}`);
    } catch (err) { toast(err.message, 'error'); btn.disabled = false; }
  };
}
