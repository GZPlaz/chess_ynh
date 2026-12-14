import { get, patch } from '../api.js';
import { html, el, icon, avatar, nameTag, timeAgo, tcLabel, toast, POOL_NAMES, poolLabel } from '../dom.js';
import { store, navigate, isStaff } from '../app.js';
import { openReport } from '../report.js';

const ROLE_LABELS = { mod: 'Moderator', admin: 'Admin', owner: 'Owner' };

// One row of a game table, from the point of view of game.viewerColor.
export function gameRow(g) {
  const you = g.viewerColor;
  const opp = you === 'w' ? g.black : g.white;
  const winner = g.result === '1-0' ? 'w' : g.result === '0-1' ? 'b' : null;
  const res = !winner ? ['d', '½'] : winner === you ? ['w', '1'] : ['l', '0'];
  const mine = you === 'w' ? g.white : g.black;
  const diff = mine?.ratingDiff;
  return html`<tr class="click" data-id="${g.id}">
    <td style="width:34px"><span class="res res-${res[0]}" title="${g.result}">${res[1]}</span></td>
    <td>${opp.bot ? html`<span class="who">${avatar(opp.username, 24, { color: '#5b7f9a' })} ${opp.username}</span>`
      : html`<span class="who">${avatar(opp.username, 24, null, opp.look)} ${nameTag(opp.username, opp.look)}</span>`}
      <span class="faint small num">${opp.rating ?? ''}</span></td>
    <td class="small muted">${icon(g.category === 'computer' ? 'computer' : g.category, 15)} ${tcLabel(g.initialMs, g.incrementMs)}${g.rated ? (g.pool ? html` <span class="pool-chip pool-${g.pool}" title="${poolLabel(g)}">${g.dynamic ? icon('dynamic', 11) : ''}${g.pool === 'season' ? 'S' : 'A'}</span>` : '') : html` <span class="faint">· casual</span>`}</td>
    <td class="small muted num">${g.moves} ${g.moves === 1 ? 'move' : 'moves'}</td>
    <td class="small num">${diff != null ? html`<span class="pdiff ${diff >= 0 ? 'up' : 'down'}">${diff >= 0 ? '+' : ''}${diff}</span>` : ''}</td>
    <td class="r small faint">${timeAgo(g.endedAt || g.createdAt)}</td>
  </tr>`;
}

export default async function profile(root, { name }) {
  let p;
  try { p = await get(`/api/users/${encodeURIComponent(name)}`); } catch (e) {
    root.append(el(html`<div class="page page-narrow empty-state"><h1>No such player</h1><p>${e.message}</p></div>`));
    return;
  }
  const mine = store.me?.username === p.username;
  let cat = p.ratings.season.games ? 'season' : 'alltime';
  let filter = 'all';
  let before = null;
  const s = p.stats;
  const pct = (n) => (s.total ? (n / s.total) * 100 : 0);

  const page = el(html`<div class="page">
    <div class="profile-head pbanner pbanner-${p.look?.banner || 'plain'}">
      ${avatar(p.username, 76, null, p.look)}
      <div class="grow">
        <h1>${nameTag(p.username, p.look, { link: false, tag: false })}${ROLE_LABELS[p.role] ? html` <span class="staff-tag staff-tag-lg tag-${p.role}">${ROLE_LABELS[p.role]}</span>` : ''}</h1>
        <div class="muted small"><span class="level-chip" title="${p.gamesPlayed} games finished">Level ${p.level}</span> · Joined ${new Date(p.createdAt).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}
          ${p.online ? html` · <span style="color:var(--green)">online</span>` : ''}
          ${p.playingNow ? html` · <a href="/game/${p.playingNow}">playing now, watch</a>` : ''}</div>
        <div class="bio" style="margin-top:8px"></div>
      </div>
    </div>
    ${p.banned ? html`<div class="notice notice-bad">This account has been closed for breaking the rules. Its games were cancelled and opponents got their rating back.</div>` : ''}
    <div class="cols">
      <div class="stack">
        <div class="ratings ratings-2">${['alltime', 'season'].map((c) => html`
          <button class="rcard" data-cat="${c}" style="text-align:left;cursor:pointer">
            <div class="label">${icon(c, 14)} ${POOL_NAMES[c]}${c === 'season' && p.season ? html` <span class="faint" style="text-transform:none;letter-spacing:0">· ${p.season.name}</span>` : ''}</div>
            <div class="rnum num">${p.ratings[c].rating}${p.ratings[c].games < 10 ? html`<span class="faint" title="Provisional">?</span>` : ''}</div>
            <div class="rmeta num">${p.ratings[c].games} ${p.ratings[c].games === 1 ? 'game' : 'games'} · best ${p.ratings[c].peak}</div>
          </button>`)}
        </div>
        ${p.pastSeasons?.length ? html`<div class="card past-seasons">
          <h3 style="margin:0 0 8px">Past seasons</h3>
          ${p.pastSeasons.map((x) => html`<a class="row between rowlink" href="/leaderboard?p=season&s=${x.id}">
            <span class="row">${icon('season', 15)} ${x.name}</span>
            <span class="num"><b>${x.rating}</b> <span class="faint small">· ${x.games} ${x.games === 1 ? 'game' : 'games'} · best ${x.peak}</span></span></a>`)}
        </div>` : ''}
        <div class="card">
          <div class="card-head"><h3 class="chart-title"></h3></div>
          <div class="chart-box"></div>
        </div>
        <div class="card card-flush">
          <div class="card-head">
            <h2>Games</h2>
            <div class="seg"><button data-f="all">All</button><button data-f="live">People</button><button data-f="computer">Computer</button></div>
          </div>
          <table class="table games" style="margin-top:10px"><tbody></tbody></table>
          <div class="more" style="padding:12px;text-align:center" hidden><button class="btn btn-sm">Load more</button></div>
        </div>
      </div>
      <div class="stack">
        <div class="card">
          <h3>Record against people</h3>
          <div class="wdl">
            <span style="width:${pct(s.wins)}%;background:var(--green)"></span>
            <span style="width:${pct(s.draws)}%;background:#8a8273"></span>
            <span style="width:${pct(s.losses)}%;background:var(--red)"></span>
          </div>
          <div class="row between small num">
            <span><b>${s.wins}</b> won</span><span><b>${s.draws}</b> drawn</span><span><b>${s.losses}</b> lost</span>
          </div>
          <hr>
          <div class="row between small"><span class="muted">${icon('computer', 15)} Games against bots</span><span class="num">${p.botStats.wins} won of ${p.botStats.total}</span></div>
        </div>
        ${mine ? html`<a class="btn btn-block" href="/customize">${icon('star', 16)} Customise profile</a><a class="btn btn-block" href="/settings">${icon('gear')} Settings</a>` : ''}
        ${isStaff(store.me) && !mine ? html`<a class="btn btn-block" href="/mod?user=${encodeURIComponent(p.username)}">${icon('shield')} Open in moderation</a>` : ''}
        ${store.me && !mine && !p.banned ? html`<button class="btn btn-ghost btn-block btn-report" data-report>${icon('report', 16)} Report ${p.username}</button>` : ''}
      </div>
    </div>
  </div>`);
  root.append(page);
  page.querySelector('[data-report]')?.addEventListener('click', () => openReport(p.username));

  // bio
  const bioEl = page.querySelector('.bio');
  function renderBio() {
    bioEl.innerHTML = String(html`${p.bio ? html`<span>${p.bio}</span>` : mine ? html`<span class="faint">No bio yet.</span>` : ''}
      ${mine ? html` <button class="btn btn-ghost btn-sm" data-edit>Edit</button>` : ''}`);
    bioEl.querySelector('[data-edit]')?.addEventListener('click', () => {
      bioEl.innerHTML = String(html`<form class="row"><input class="input" maxlength="300" value="${p.bio}" placeholder="A line about you and your chess"><button class="btn btn-sm btn-primary">Save</button></form>`);
      const f = bioEl.querySelector('form');
      f.querySelector('input').focus();
      f.onsubmit = async (e) => {
        e.preventDefault();
        const bio = f.querySelector('input').value.trim();
        try { await patch('/api/me', { bio }); p.bio = bio; renderBio(); } catch (err) { toast(err.message, 'error'); }
      };
    });
  }
  renderBio();

  // chart
  function renderChart() {
    page.querySelectorAll('[data-cat]').forEach((b) => b.style.borderColor = b.dataset.cat === cat ? 'var(--accent)' : '');
    page.querySelector('.chart-title').textContent = cat === 'season' && p.season ? `Seasonal rating, ${p.season.name}` : 'All-time rating over time';
    // The seasonal history starts with the point the season began from.
    const pts = cat === 'season' ? p.history.season : [{ rating: 1200, at: p.createdAt }, ...p.history.alltime];
    page.querySelector('.chart-box').innerHTML = pts.length < 2
      ? `<div class="empty-state small">No ${cat === 'season' ? 'seasonal' : 'all-time'} games yet.</div>`
      : ratingChart(pts);
  }
  page.querySelectorAll('[data-cat]').forEach((b) => { b.onclick = () => { cat = b.dataset.cat; renderChart(); }; });
  renderChart();

  // games
  const tbody = page.querySelector('.games tbody');
  const more = page.querySelector('.more');
  async function loadGames(reset) {
    if (reset) { before = null; tbody.innerHTML = ''; }
    page.querySelectorAll('[data-f]').forEach((b) => b.classList.toggle('on', b.dataset.f === filter));
    const q = new URLSearchParams({ limit: '20' });
    if (filter !== 'all') q.set('type', filter);
    if (before) q.set('before', before);
    try {
      const r = await get(`/api/users/${encodeURIComponent(p.username)}/games?${q}`);
      if (reset && !r.games.length) tbody.innerHTML = '<tr><td class="faint">No games here yet.</td></tr>';
      tbody.insertAdjacentHTML('beforeend', r.games.map((g) => String(gameRow(g))).join(''));
      if (r.games.length) before = r.games[r.games.length - 1].createdAt;
      more.hidden = !r.more;
    } catch (e) { toast(e.message, 'error'); }
  }
  page.querySelectorAll('[data-f]').forEach((b) => { b.onclick = () => { filter = b.dataset.f; loadGames(true); }; });
  more.querySelector('button').onclick = () => loadGames(false);
  tbody.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-id]');
    if (tr && !e.target.closest('a')) navigate(`/game/${tr.dataset.id}`);
  });
  loadGames(true);
  document.title = `${p.username} · Rookery`;
  return () => { document.title = 'Rookery'; };
}

// Plain SVG line chart: ratings over game number.
function ratingChart(pts) {
  const W = 640, H = 190, L = 40, R = 10, T = 12, B = 22;
  const vals = pts.map((p) => p.rating);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = Math.max(20, (hi - lo) * 0.15);
  lo = Math.floor((lo - pad) / 10) * 10; hi = Math.ceil((hi + pad) / 10) * 10;
  const x = (i) => L + (i / (pts.length - 1)) * (W - L - R);
  const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const step = niceStep((hi - lo) / 4);
  let grid = '';
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) {
    grid += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text class="axis" x="${L - 6}" y="${y(v) + 3.5}" text-anchor="end">${v}</text>`;
  }
  const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.rating).toFixed(1)}`).join('');
  const area = `${line}L${x(pts.length - 1)},${H - B}L${x(0)},${H - B}Z`;
  const last = pts[pts.length - 1];
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${grid}
    <path class="area" d="${area}"/><path class="line" d="${line}"/>
    <circle class="dot" cx="${x(pts.length - 1)}" cy="${y(last.rating)}" r="3.5"/>
    <text class="axis" x="${L}" y="${H - 6}">first game</text><text class="axis" x="${W - R}" y="${H - 6}" text-anchor="end">${pts.length - 1} rated games</text>
  </svg>`;
}

function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p;
}
