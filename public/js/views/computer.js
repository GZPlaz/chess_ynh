import { html, el, avatar, icon, POOL_NAMES, POOL_HELP } from '../dom.js';
import { BOTS } from '/shared/bots.js';
import { navigate, store } from '../app.js';
import { newBotGame, loadBotGame, botPool } from './botgame.js';
import { getBot } from '/shared/bots.js';

const CLOCKS = [[0, 0, 'No clock'], [180000, 2000, '3 + 2'], [300000, 0, '5 + 0'], [600000, 0, '10 + 0'], [900000, 10000, '15 + 10']];

export default function computer(root) {
  let selected = localStorage.getItem('rk.lastBot') || 'felix';
  if (!getBot(selected)) selected = 'felix';
  let color = 'random';
  let clock = 0;

  const ongoing = loadBotGame();
  const ongoingBot = ongoing && !ongoing.over && ongoing.moves.length ? getBot(ongoing.botId) : null;

  const page = el(html`<div class="page">
    <div class="page-title"><h1>Play the computer</h1><span class="muted">No account needed. Logged in, your games against the bots are rated.</span></div>
    ${ongoingBot ? html`<div class="seeking" style="margin-bottom:18px">${avatar(ongoingBot.name, 34, ongoingBot)}
      <div class="grow"><b>Unfinished game against ${ongoingBot.name}</b><div class="small muted">${Math.ceil(ongoing.moves.length / 2)} moves in</div></div>
      <a class="btn btn-primary btn-sm" href="/computer/game">Continue</a></div>` : ''}
    <div class="cols">
      <div class="bots">${BOTS.map((b) => html`
        <button class="bot" data-bot="${b.id}">
          ${avatar(b.name, 48, b)}
          <div><div class="bname">${b.name}</div><div class="brating num">about ${b.rating}</div><div class="bbio">${b.bio}</div></div>
        </button>`)}
      </div>
      <div class="card bot-setup">
        <div class="setup-head"></div>
        <hr>
        <div class="field"><span>Play as</span>
          <div class="seg" data-group="color"><button data-v="w">White</button><button data-v="random">Random</button><button data-v="b">Black</button></div>
        </div>
        <div class="field"><span>Clock</span>
          <div class="chips" data-group="clock">${CLOCKS.map((c, i) => html`<button data-v="${i}">${c[2]}</button>`)}</div>
        </div>
        ${store.me ? html`<div class="field"><span>Rated games count for</span>
          <div class="seg" data-group="pool">${['season', 'alltime'].map((p) => html`<button data-v="${p}" title="${POOL_HELP[p]}">${icon(p, 14)} ${POOL_NAMES[p]}</button>`)}</div>
        </div>` : ''}
        <button class="btn btn-primary btn-big btn-block" data-start>Play</button>
      </div>
    </div>
  </div>`);
  root.append(page);

  function render() {
    page.querySelectorAll('[data-bot]').forEach((b) => b.classList.toggle('on', b.dataset.bot === selected));
    const b = getBot(selected);
    page.querySelector('.setup-head').innerHTML = String(html`<div class="row">${avatar(b.name, 56, b)}
      <div><h2 style="margin:0">${b.name}</h2><div class="faint num">about ${b.rating}</div></div></div>
      <p class="muted small" style="margin:12px 0 0">“${b.hello}”</p>`);
    page.querySelectorAll('[data-group=color] button').forEach((x) => x.classList.toggle('on', x.dataset.v === color));
    page.querySelectorAll('[data-group=clock] button').forEach((x) => x.classList.toggle('on', +x.dataset.v === clock));
    page.querySelectorAll('[data-group=pool] button').forEach((x) => x.classList.toggle('on', x.dataset.v === botPool()));
  }
  render();

  page.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bot]');
    if (b) { selected = b.dataset.bot; render(); }
    const c = e.target.closest('[data-group=color] button');
    if (c) { color = c.dataset.v; render(); }
    const k = e.target.closest('[data-group=clock] button');
    if (k) { clock = +k.dataset.v; render(); }
    const p = e.target.closest('[data-group=pool] button');
    if (p) { localStorage.setItem('rk.botPool', p.dataset.v); render(); }
    if (e.target.closest('[data-start]')) {
      localStorage.setItem('rk.lastBot', selected);
      const [im, inc] = CLOCKS[clock];
      newBotGame(selected, color, im, inc);
      navigate('/computer/game');
    }
  });
}
