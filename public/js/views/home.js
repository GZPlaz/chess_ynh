import { get } from '../api.js';
import { html, el, icon, avatar, tcLabel, toast, CATEGORY_NAMES, POOL_NAMES } from '../dom.js';
import { Chess } from '/shared/chess.js';
import { BOTS } from '/shared/bots.js';
import { Board } from '../board.js';
import { store, navigate } from '../app.js';
import { gameRow } from './profile.js';
import { newBotGame } from './botgame.js';

// Morphy vs the Duke of Brunswick and Count Isouard, Paris 1858.
const OPERA = 'e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5 Nxb5 cxb5 Bxb5+ Nbd7 O-O-O Rd8 Rxd7 Rxd7 Rd1 Qe6 Bxd7+ Nxd7 Qb8+ Nxb8 Rd8#'.split(' ');

export const QUICK = [
  ['1+0', 'bullet'], ['2+1', 'bullet'], ['3+0', 'blitz'],
  ['3+2', 'blitz'], ['5+0', 'blitz'], ['5+3', 'blitz'],
  ['10+0', 'rapid'], ['10+5', 'rapid'], ['15+10', 'rapid'],
];

export default async function home(root) {
  return store.me ? dashboard(root) : landing(root);
}

function landing(root) {
  const page = el(html`<div class="page">
    <section class="hero">
      <div>
        <h1>A good game of chess,<br><em>whenever you want one.</em></h1>
        <p class="lede">Play people at your level for rating, practise against eight computer opponents with
        very different personalities, then go back through your games to see where they turned.</p>
        <div class="cta">
          <a class="btn btn-primary btn-big" href="/signup">Create a free account</a>
          <a class="btn btn-big" href="/computer">${icon('computer')} Play a bot now</a>
        </div>
        <div class="stats"></div>
      </div>
      <figure class="showcase" style="margin:0">
        <div class="show-board"></div>
        <figcaption>Morphy against the Duke of Brunswick and Count Isouard, Paris, 1858.</figcaption>
      </figure>
    </section>
    <section class="features">
      <div><h3>${icon('blitz')} Rated games</h3><p>Bullet, blitz and rapid, each with its own Elo rating. Quick pairing finds someone close to your strength, or send a friend a challenge link.</p></div>
      <div><h3>${icon('computer')} Bots with character</h3><p>From Bram, who just learned how the knight moves, to The Archivist, who has read every book. No account needed.</p></div>
      <div><h3>${icon('search')} Review your games</h3><p>The built-in engine marks your inaccuracies, mistakes and blunders, gives each side an accuracy score and shows the better move.</p></div>
    </section>
  </div>`);
  root.append(page);

  get('/api/stats').then((s) => {
    page.querySelector('.stats').innerHTML = String(html`
      <span><b class="num">${s.players}</b> players</span>
      <span><b class="num">${s.played}</b> games finished</span>
      <span><b class="num">${s.playing}</b> being played right now</span>`);
  }).catch(() => {});

  const board = new Board(page.querySelector('.show-board'), { viewOnly: true, coordinates: false });
  const chess = new Chess();
  board.setPosition(chess.pieces(), { animate: false });
  let i = 0;
  const timer = setInterval(() => {
    if (i >= OPERA.length) {
      if (i > OPERA.length + 3) { chess.load(new Chess().fen()); i = 0; board.setPosition(chess.pieces(), { animate: false }); }
      else i++;
      return;
    }
    const info = chess.move(OPERA[i++]);
    board.setPosition(chess.pieces(), { lastMove: [info.from, info.to], check: chess.checkSquare() });
  }, 1300);
  return () => { clearInterval(timer); board.destroy(); };
}

async function dashboard(root) {
  const me = store.me;
  const page = el(html`<div class="page">
    <div class="page-title"><h1>Hello, ${me.username}.</h1><span class="muted">What are we playing?</span></div>
    <div class="cols">
      <div class="stack">
        <div class="card">
          <div class="card-head"><h2>Quick pairing</h2><a class="small" href="/play">More options →</a></div>
          <div class="quick">${QUICK.map(([tc, cat]) => html`<button data-tc="${tc}"><span class="tc">${tc.replace('+', ' + ')}</span><span class="cat">${CATEGORY_NAMES[cat]}</span></button>`)}</div>
        </div>
        <div class="card">
          <div class="card-head"><h2>Play the computer</h2><a class="small" href="/computer">All bots →</a></div>
          <div class="bots">${[BOTS[2], BOTS[4], BOTS[6]].map((b) => html`
            <button class="bot" data-bot="${b.id}">${avatar(b.name, 44, b)}<div><div class="bname">${b.name}</div><div class="brating num">${b.rating}</div></div></button>`)}</div>
        </div>
        <div class="card card-flush">
          <div class="card-head"><h2>Recent games</h2><a class="small" href="/u/${me.username}">Profile →</a></div>
          <div class="recent" style="margin-top:10px"><div class="empty-state small">Loading…</div></div>
        </div>
      </div>
      <div class="stack">
        <div class="card">
          <div class="card-head"><h3>Your ratings</h3></div>
          ${['alltime', 'season'].map((c) => html`
            <div class="row between" style="padding:6px 0">
              <span class="row">${icon(c)} ${POOL_NAMES[c]}</span>
              <span><b class="num">${me.ratings[c].rating}</b><span class="faint small num"> · ${me.ratings[c].games} ${me.ratings[c].games === 1 ? 'game' : 'games'}</span></span>
            </div>`)}
          ${me.season ? html`<p class="faint small" style="margin:6px 0 0">${me.season.name} ends ${new Date(me.season.endsAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}.</p>` : ''}
        </div>
        <div class="card card-flush">
          <div class="card-head"><h3>Being played now</h3><a class="small" href="/watch">Watch →</a></div>
          <ul class="list live" style="margin-top:8px"><li class="empty">Loading…</li></ul>
        </div>
      </div>
    </div>
  </div>`);
  root.append(page);

  page.querySelector('.quick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tc]');
    if (b) navigate(`/play?tc=${encodeURIComponent(b.dataset.tc)}`);
  });
  page.querySelectorAll('[data-bot]').forEach((b) => {
    b.onclick = () => { newBotGame(b.dataset.bot, 'random'); navigate('/computer/game'); };
  });

  get(`/api/users/${encodeURIComponent(me.username)}/games?limit=8`).then(({ games }) => {
    const box = page.querySelector('.recent');
    if (!games.length) { box.innerHTML = '<div class="empty-state small">No games yet. Your finished games will show up here.</div>'; return; }
    box.innerHTML = String(html`<table class="table"><tbody>${games.map((g) => gameRow(g))}</tbody></table>`);
    box.querySelectorAll('tr[data-id]').forEach((tr) => { tr.onclick = (e) => { if (!e.target.closest('a')) navigate(`/game/${tr.dataset.id}`); }; });
  }).catch((e) => toast(e.message, 'error'));

  get('/api/games/live').then(({ games }) => {
    const ul = page.querySelector('.live');
    if (!games.length) { ul.innerHTML = '<li class="empty">Nobody is playing at the moment.</li>'; return; }
    ul.innerHTML = String(html`${games.slice(0, 6).map((g) => html`<li><a class="rowlink" href="/game/${g.id}">
      ${icon(g.category, 16)}<span class="grow">${g.white.username} <span class="faint num">${g.white.rating}</span>
      <span class="faint">vs</span> ${g.black.username} <span class="faint num">${g.black.rating}</span></span>
      <span class="faint small">${tcLabel(g.initialMs, g.incrementMs)}</span></a></li>`)}`);
  }).catch(() => {});

}
