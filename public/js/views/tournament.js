// One tournament: standings, your status, and the games being played.
// While you have joined and this page is open you get paired automatically.

import { get, post } from '../api.js';
import { html, el, icon, avatar, nameTag, tcLabel, toast, modal, CATEGORY_NAMES, POOL_NAMES } from '../dom.js';
import { store, navigate } from '../app.js';
import { when, countdown } from './tournaments.js';

export default async function tournament(root, { id }) {
  const page = el('<div class="page tournament"><div class="empty-state small">Loading…</div></div>');
  root.append(page);
  let d = null;
  let offset = 0; // server clock minus ours
  let destroyed = false;
  let busy = false;
  let shownRound = null; // Swiss: which round's pairings are on screen
  const half = (n) => (n >= 2 ? `${Math.floor(n / 2)}${n % 2 ? '½' : ''}` : n === 1 ? '½' : '0');
  const fmtScore = (n) => (d?.tournament.format === 'swiss' ? half(n) : String(n));

  async function load() {
    try {
      d = await get(`/api/tournaments/${encodeURIComponent(id)}`);
      offset = d.now - Date.now();
    } catch (e) {
      if (!d) page.innerHTML = String(html`<div class="page-narrow empty-state"><h1>Tournament not found</h1><p>${e.message}</p><a class="btn" href="/tournaments">All tournaments</a></div>`);
      return;
    }
    if (!destroyed) render();
  }

  async function ready() {
    if (d?.me?.joined && ['upcoming', 'running'].includes(d.tournament.status)) {
      try { await post(`/api/tournaments/${id}/ready`); } catch { /* next time */ }
    }
  }

  const now = () => Date.now() + offset;

  function statusLine(t) {
    if (t.status === 'cancelled') return html`<span class="t-badge t-off">Cancelled</span>`;
    if (t.status === 'finished') return html`<span class="t-badge t-off">Finished</span> <span class="muted small">${when(t.endsAt)}</span>`;
    if (t.status === 'running' && t.format === 'swiss') {
      return html`<span class="t-badge t-live"><span class="live-dot"></span> Round</span> <span class="t-clock num">${t.round}/${t.rounds}</span>
        ${d.nextRoundAt ? html`<span class="muted small">next in <span class="num" data-clock="${d.nextRoundAt}">${countdown(d.nextRoundAt - now())}</span></span>`
          : html`<span class="muted small">${d.roundPending} ${d.roundPending === 1 ? 'game' : 'games'} left</span>`}`;
    }
    if (t.status === 'running') return html`<span class="t-badge t-live"><span class="live-dot"></span> Live</span> <span class="t-clock num" data-clock="${t.endsAt}">${countdown(t.endsAt - now())}</span> <span class="muted small">left</span>`;
    return html`<span class="t-badge">Starts in</span> <span class="t-clock num" data-clock="${t.startsAt}">${countdown(t.startsAt - now())}</span> <span class="muted small">${when(t.startsAt)}</span>`;
  }

  function mePanel(t) {
    if (!store.me) return html`<div class="card t-me"><p>Log in to join this tournament.</p><a class="btn btn-primary" href="/login">Log in</a></div>`;
    const open = t.status === 'upcoming' || t.status === 'running';
    const me = d.me;
    if (!open) return '';
    if (!me?.joined) {
      return html`<div class="card t-me"><p class="muted">${t.status === 'running' ? 'Jump in: you can join any time before the end.' : 'Join now and stay on this page. Pairing starts the moment the clock does.'}</p>
        <button class="btn btn-primary btn-block" data-join>${icon('trophy')} Join tournament</button></div>`;
    }
    let msg;
    if (t.format === 'swiss') {
      const p = me.pairing;
      if (me.gameId) msg = html`<b>Round ${t.round}: you are playing.</b> <a href="/game/${me.gameId}">Go to your game →</a>`;
      else if (t.status === 'upcoming') msg = html`<b>You are in.</b> Round 1 starts at the start time; you will be taken to your game.`;
      else if (p?.bye) msg = html`<b>Bye this round.</b> You get a free point. Round ${t.round + 1} starts when the others finish.`;
      else if (p?.result) msg = html`<b>Round ${t.round} done.</b> Waiting for the other games, then the next round starts by itself.`;
      else msg = html`You join from the next round.`;
    } else if (me.gameId) msg = html`<b>You are playing.</b> <a href="/game/${me.gameId}">Back to your game →</a>`;
    else if (t.status === 'upcoming') msg = html`<b>You are in.</b> Keep this page open; your first game starts automatically.`;
    else msg = html`<span class="t-spinner"></span> <b>Looking for your next opponent…</b> Keep this page open.`;
    return html`<div class="card t-me joined">
      <div class="t-me-msg">${msg}</div>
      <div class="row between" style="margin-top:12px">
        <span class="small muted">Your score: <b class="num">${fmtScore(me.score)}</b>${me.onStreak ? html` <span title="On a streak: double points">🔥</span>` : ''}</span>
        <button class="btn btn-sm btn-ghost" data-withdraw>Withdraw</button>
      </div></div>`;
  }

  function sheet(s) {
    const swiss = d.tournament.format === 'swiss';
    const label = (c) => (c === 'B' ? 'B' : swiss ? { 2: '1', 1: '½', 0: '0' }[c] : c);
    return html`<span class="t-sheet">${[...s].slice(-14).map((c) => html`<span class="pt pt-${c}" ${c === 'B' ? 'title="Bye"' : ''}>${label(c)}</span>`)}</span>`;
  }

  function pairingsCard(t) {
    if (t.format !== 'swiss' || !d.pairings || !Object.keys(d.pairings).length) return '';
    const rounds = Object.keys(d.pairings).map(Number);
    const r = shownRound && rounds.includes(shownRound) ? shownRound : rounds[rounds.length - 1];
    const res = (x) => ({ '1-0': '1 – 0', '0-1': '0 – 1', '1/2-1/2': '½ – ½' }[x] ?? '');
    return html`<div class="card card-flush t-pairings">
      <div class="card-head"><h3>Pairings</h3>
        <div class="seg seg-sm">${rounds.map((n) => html`<button data-round="${n}" class="${n === r ? 'on' : ''}">R${n}</button>`)}</div></div>
      <table class="table"><tbody>${d.pairings[r].map((p) => p.bye ? html`<tr><td>${nameTag(p.white.username, p.white.look)}</td><td class="c faint small" colspan="2">bye · free point</td></tr>`
        : html`<tr class="${p.gameId ? 'click' : ''}" data-game="${p.gameId ?? ''}">
          <td>${p.white ? nameTag(p.white.username, p.white.look, { link: false }) : '?'}</td>
          <td class="c num t-res">${p.result ? res(p.result) : html`<span class="live-dot"></span>`}</td>
          <td class="r">${p.black ? nameTag(p.black.username, p.black.look, { link: false }) : '?'}</td></tr>`)}</tbody></table>
    </div>`;
  }

  function render() {
    const t = d.tournament;
    const top = d.standings.slice(0, 3);
    page.innerHTML = String(html`
      <div class="t-head">
        <div class="grow">
          <div class="small muted"><a href="/tournaments">Tournaments</a> /</div>
          <h1>${t.name}</h1>
          <div class="muted"><span class="fmt fmt-${t.format}">${t.format === 'swiss' ? 'Swiss' : 'Arena'}</span> ${icon(t.category, 15)} ${tcLabel(t.initialMs, t.incrementMs)} ${CATEGORY_NAMES[t.category]} · ${t.rated ? `Rated, ${POOL_NAMES[t.pool].toLowerCase()}` : 'Casual'} · ${t.format === 'swiss' ? `${t.rounds} rounds` : `${Math.round((t.endsAt - t.startsAt) / 60000)} minutes`} · ${t.players} ${t.players === 1 ? 'player' : 'players'}${t.createdBy ? html` · by ${t.createdBy}` : ''}</div>
          ${t.description ? html`<p class="t-desc">${t.description}</p>` : ''}
        </div>
        <div class="t-status">${statusLine(t)}</div>
      </div>
      ${t.status === 'finished' && top.length ? html`<div class="podium">${[top[1], top[0], top[2]].map((p, i) => p ? html`
        <div class="pod pod-${[2, 1, 3][i]}">${avatar(p.username, [2, 1, 3][i] === 1 ? 64 : 48, null, p.look)}
          <div>${nameTag(p.username, p.look)}</div><div class="num pod-score">${fmtScore(p.score)} ${t.format === 'swiss' ? '' : 'pts'}</div><div class="pod-step">${[2, 1, 3][i]}</div></div>` : html`<div></div>`)}
      </div>` : ''}
      <div class="t-cols">
        <div class="card card-flush">
          <table class="table t-table"><thead><tr><th style="width:44px">#</th><th>Player</th><th class="hide-sm">Games</th>${t.format === 'swiss' ? html`<th class="r hide-sm" title="Buchholz: the sum of your opponents' scores">Tie-break</th>` : ''}<th class="r">Score</th></tr></thead>
          <tbody>${d.standings.length ? d.standings.map((p) => html`<tr class="${p.username === store.me?.username ? 'me' : ''} ${p.withdrawn ? 'withdrawn' : ''}">
            <td class="num faint">${p.rank}</td>
            <td><span class="who">${avatar(p.username, 26, null, p.look)} ${nameTag(p.username, p.look)}</span>
              <span class="faint small num">${p.rating}</span>${p.playing ? html` <span class="small t-playing" title="Playing now">●</span>` : ''}${p.withdrawn ? html` <span class="small faint">(left)</span>` : ''}</td>
            <td class="hide-sm">${sheet(p.sheet)}</td>
            ${t.format === 'swiss' ? html`<td class="r num faint hide-sm">${half(p.buchholz)}</td>` : ''}
            <td class="r num t-score">${p.onStreak ? html`<span title="On a streak">🔥</span> ` : ''}<b>${fmtScore(p.score)}</b></td>
          </tr>`) : html`<tr><td colspan="4" class="faint" style="padding:18px">Nobody has joined yet.</td></tr>`}</tbody></table>
        </div>
        <div class="stack">
          ${mePanel(t)}
          ${d.canManage && (t.status === 'upcoming' || t.status === 'running') ? html`<div class="card t-admin">
            <h3>${icon('shield', 16)} Manage</h3>
            <div class="row row-wrap">
              ${t.status === 'upcoming' ? html`<button class="btn" data-start>Start now</button>` : ''}
              <button class="btn btn-danger" data-cancel>Cancel tournament</button>
            </div></div>` : ''}
          ${pairingsCard(t)}
          ${d.games.length && t.format !== 'swiss' ? html`<div class="card"><h3>Games now</h3>${d.games.map((g) => html`<a class="t-game" href="/game/${g.id}">
            ${nameTag(g.white.username, g.white.look, { link: false })} <span class="faint">vs</span> ${nameTag(g.black.username, g.black.look, { link: false })}
            <span class="faint small num">· ${Math.ceil(g.moves / 2)}</span></a>`)}</div>` : ''}
        </div>
      </div>`);
    page.querySelectorAll('[data-round]').forEach((b) => { b.onclick = () => { shownRound = Number(b.dataset.round); render(); }; });
    page.querySelectorAll('tr[data-game]').forEach((tr) => { if (tr.dataset.game) tr.onclick = () => navigate(`/game/${tr.dataset.game}`); });
    page.querySelector('[data-join]')?.addEventListener('click', () => act('join', 'You are in. Keep this page open.'));
    page.querySelector('[data-withdraw]')?.addEventListener('click', () => act('withdraw', 'You left the tournament. Your points stay.'));
    page.querySelector('[data-start]')?.addEventListener('click', () => act('start', 'Started.'));
    page.querySelector('[data-cancel]')?.addEventListener('click', () => {
      const box = el(html`<div><h2>Cancel this tournament?</h2><p>Pairing stops at once and the results will not count. Games already being played carry on as normal games.</p>
        <div class="row" style="justify-content:flex-end;margin-top:14px"><button class="btn btn-ghost" data-no>Keep it</button><button class="btn btn-danger" data-yes>Cancel tournament</button></div></div>`);
      const m = modal(box);
      box.querySelector('[data-no]').onclick = () => m.close();
      box.querySelector('[data-yes]').onclick = () => { m.close(); act('cancel', 'Tournament cancelled.'); };
    });
  }

  async function act(what, ok) {
    if (busy) return;
    busy = true;
    try { await post(`/api/tournaments/${id}/${what}`); toast(ok, 'good'); await load(); } catch (e) { toast(e.message, 'error'); }
    busy = false;
  }

  // second-by-second clocks without reloading everything
  const tick = setInterval(() => {
    page.querySelectorAll('[data-clock]').forEach((c) => { c.textContent = countdown(Number(c.dataset.clock) - now()); });
    if (d && d.tournament.status === 'upcoming' && d.tournament.startsAt - now() < -1500) load();
  }, 1000);
  const poll = setInterval(load, 3000);
  const ping = setInterval(ready, 15000);
  await load();
  ready();
  document.title = `${d?.tournament?.name ?? 'Tournament'} · Rookery`;
  return () => { destroyed = true; clearInterval(tick); clearInterval(poll); clearInterval(ping); document.title = 'Rookery'; };
}
