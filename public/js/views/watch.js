import { get } from '../api.js';
import { html, el, icon, tcLabel } from '../dom.js';
import { Chess } from '/shared/chess.js';
import { Board } from '../board.js';

export default function watch(root) {
  const page = el(html`<div class="page">
    <div class="page-title"><h1>Watch</h1><span class="muted">Games being played right now. Click one to follow it live.</span></div>
    <div class="live-grid"></div>
  </div>`);
  root.append(page);
  const grid = page.querySelector('.live-grid');
  const boards = new Map(); // id -> {board, card}

  async function load() {
    let games;
    try { ({ games } = await get('/api/games/live')); } catch { return; }
    const seen = new Set();
    for (const g of games) {
      seen.add(g.id);
      let entry = boards.get(g.id);
      if (!entry) {
        const card = el(html`<a class="live-card" href="/game/${g.id}">
          <div class="lp top"></div><div class="b"></div><div class="lp bottom"></div></a>`);
        grid.append(card);
        const board = new Board(card.querySelector('.b'), { viewOnly: true, coordinates: false });
        entry = { board, card };
        boards.set(g.id, entry);
      }
      const chess = new Chess(g.fen);
      const lm = g.lastMove ? [g.lastMove.slice(0, 2), g.lastMove.slice(2, 4)] : null;
      entry.board.setPosition(chess.pieces(), { lastMove: lm, check: chess.checkSquare() });
      entry.card.querySelector('.top').innerHTML = String(html`<span>${g.black.username} <span class="faint num">${g.black.rating}</span></span><span>${icon(g.category, 14)}</span>`);
      entry.card.querySelector('.bottom').innerHTML = String(html`<span>${g.white.username} <span class="faint num">${g.white.rating}</span></span><span class="faint">${tcLabel(g.initialMs, g.incrementMs)}</span>`);
    }
    for (const [id, e] of boards) {
      if (!seen.has(id)) { e.board.destroy(); e.card.remove(); boards.delete(id); }
    }
    if (!games.length && !grid.querySelector('.empty-state')) {
      grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1">No games in progress right now. <a href="/play">Start one</a>.</div>';
    } else if (games.length) grid.querySelector('.empty-state')?.remove();
  }
  load();
  const timer = setInterval(load, 3000);
  return () => { clearInterval(timer); for (const e of boards.values()) e.board.destroy(); };
}
